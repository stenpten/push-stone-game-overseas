import {
  clearSessionCookie, createToken, hashPasswordAsync, HttpError, publicUser, requestToken, safeEqualText,
  SESSION_MAX_AGE_MS, sessionCookie, tokenHash, validateCredentials, validateUsername, verifyPasswordAsync,
} from '../_shared/auth.js';
import {
  ADMIN_LOGIN_BODY_LIMIT_BYTES, ADMIN_SESSION_MAX_AGE_MS, adminTokenHash, createAdminToken,
  publicAdminUsers, requestAdminToken, validateAdminCredentials,
} from '../_shared/admin.js';
import { issueRoomVoiceToken } from '../_shared/agoraToken.js';
import { createRoom, ROOM_IDLE_DELETE_MS } from '../_shared/roomManager.js';
import { isOnline } from '../_shared/modes/niuniu/engine.js';
import { createBlankState } from '../_shared/seed.js';
import { allocate, all, ensureMigratedFromKv, first, meta, reserveRoom, run, setMeta, sql } from '../d1Repo.js';
import { bodyJSON, adminRoomIdFromPath, adminUserIdFromPath, json, requestRoomId, validRoomId } from './http.js';

function roomRequest(env, roomId, op, user, body) {
  const stub = env.ROOMS.get(env.ROOMS.idFromName(roomId), { locationHint: 'apac' });
  const headers = new Headers({ 'X-Room-Id': roomId });
  if (user) {
    headers.set('X-User-Id', String(user.id));
    headers.set('X-User-Name', encodeURIComponent(user.username ?? ''));
  }
  if (op === 'ws') headers.set('Upgrade', 'websocket');
  return stub.fetch(new Request('https://room.internal/' + op, {
    method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
  }));
}

async function checked(response) {
  const result = await response.json();
  if (!response.ok) throw new HttpError(response.status, result.error);
  return result;
}

async function notifyRooms(env, op, user) {
  const rooms = await all(env.DB, "SELECT room_id FROM room_index WHERE status='open'");
  await Promise.all(rooms.map(async row => checked(await roomRequest(env, row.room_id, op, user))));
}

export async function cleanupRooms(env, now) {
  const stale = await all(env.DB, 'SELECT room_id FROM room_index WHERE last_online_at<=?', now - ROOM_IDLE_DELETE_MS);
  if (!stale.length) return;
  await Promise.all(stale.map(async row => checked(await roomRequest(env, row.room_id, 'cleanup', null, { now }))));
}

async function roomList(env, userId) {
  let rows = await all(env.DB, "SELECT summary_json,last_online_at FROM room_index WHERE status='open' ORDER BY created_at DESC");
  const now = Date.now();
  if (rows.some(row => row.last_online_at <= now - ROOM_IDLE_DELETE_MS)) {
    await cleanupRooms(env, now);
    rows = await all(env.DB, "SELECT summary_json FROM room_index WHERE status='open' ORDER BY created_at DESC");
  }
  return rows.map(row => {
    const { lobby, admin, members } = JSON.parse(row.summary_json);
    return userId === undefined
      ? { ...admin, onlineCount: members.filter(m => isOnline(m, now)).length }
      : { ...lobby, joined: members.some(m => m.userId === userId) };
  });
}

async function create(env, user, input) {
  const db = env.DB;
  if (await first(db, "SELECT 1 FROM room_index WHERE owner_id=? AND status='open'", user.id)) {
    throw new HttpError(409, '你已经有一个开放房间');
  }
  const root = createBlankState();
  [root.nextRoomId, root.nextGameId] = await allocate(db, 'next_room_id', 'next_game_id');
  const game = createRoom(root, user, input?.name, Date.now(), { gameType: input?.gameType, config: input?.config });
  game.roomVersion = 1;
  if (!(await reserveRoom(db, game)).meta.changes) throw new HttpError(409, '你已经有一个开放房间');
  const response = await roomRequest(env, game.roomId, 'create', user, { game });
  if (!response.ok) await run(db, 'DELETE FROM room_index WHERE room_id=?', game.roomId);
  return response;
}

async function signIn(request, db, registering) {
  const { username, password, inviteCode } = validateCredentials(await bodyJSON(request), registering);
  let user;
  if (registering) {
    if (!safeEqualText(inviteCode, await meta(db, 'invite_code'))) throw new HttpError(403, '初始码无效');
    const hash = await hashPasswordAsync(password);
    const [id] = await allocate(db, 'next_user_id');
    user = await first(db, `INSERT OR IGNORE INTO users(id,username,password_hash,password_plain,balance,created_at)
      SELECT ?,?,?,?,1000,? WHERE (SELECT count(*) FROM users)<30 RETURNING id,username,balance,password_hash`,
      id, username, hash, password, new Date().toISOString());
    if (!user) {
      if (await first(db, 'SELECT 1 FROM users WHERE username=?', username)) throw new HttpError(409, '账号名称已存在');
      throw new HttpError(400, '账号人数已达上限（30 人）');
    }
  } else {
    user = await first(db, 'SELECT * FROM users WHERE username=?', username);
    if (!user || !await verifyPasswordAsync(password, user.password_hash)) throw new HttpError(401, '账号名称或密码错误');
    if (!user.password_plain) await run(db, 'UPDATE users SET password_plain=? WHERE id=? AND password_hash=?', password, user.id, user.password_hash);
  }
  const token = createToken();
  const now = Date.now();
  // Password may have been reset while verification was in progress.
  const saved = await run(db, 'INSERT INTO sessions SELECT ?,id,?,? FROM users WHERE id=? AND password_hash=?',
    tokenHash(token), now + SESSION_MAX_AGE_MS, now, user.id, user.password_hash);
  if (!saved.meta.changes) throw new HttpError(401, '请重新登录');
  return json({ token, user: publicUser(user) }, registering ? 201 : 200, { 'Set-Cookie': sessionCookie(token) });
}

async function adminLogin(request, env) {
  const db = env.DB;
  const input = await bodyJSON(request, ADMIN_LOGIN_BODY_LIMIT_BYTES);
  const address = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for')?.split(',')[0] || 'unknown';
  const key = adminTokenHash('login:' + address);
  const now = Date.now();
  const start = now - 900000;
  if (await first(db, 'SELECT 1 FROM admin_login_attempts WHERE identifier_hash=? AND failures>=5 AND window_started_at>?', key, start)) {
    throw new HttpError(429, '尝试次数过多，请稍后再试');
  }
  if (!await validateAdminCredentials(input, env)) {
    await run(db, `INSERT INTO admin_login_attempts VALUES(?,1,?,?) ON CONFLICT(identifier_hash) DO UPDATE SET
      failures=CASE WHEN window_started_at>? THEN failures+1 ELSE 1 END,
      window_started_at=CASE WHEN window_started_at>? THEN window_started_at ELSE excluded.window_started_at END,
      updated_at=excluded.updated_at`, key, now, now, start, start);
    throw new HttpError(401, '管理员认证失败');
  }
  const token = createAdminToken();
  const expiresAt = now + ADMIN_SESSION_MAX_AGE_MS;
  await db.batch([
    sql(db, 'DELETE FROM admin_login_attempts WHERE identifier_hash=?', key),
    sql(db, 'INSERT INTO admin_sessions VALUES(?,?,?)', adminTokenHash(token), expiresAt, now),
  ]);
  return json({ token, expiresAt });
}

function audit(db, action, metadata = {}, roomId = null) {
  return sql(db, 'INSERT INTO admin_audit VALUES(?,?,?,?,?)', crypto.randomUUID(), Date.now(), action, roomId, JSON.stringify(metadata));
}

function validateInvite(value) {
  const code = typeof value === 'string' && value.trim();
  if (!code || code.length > 64 || /[\u0000-\u001F\u007F]/.test(code)) throw new HttpError(400, '邀请码无效');
  return code;
}

async function admin(request, path, env) {
  const db = env.DB;
  const { method } = request;
  const post = method === 'POST';
  if (post && path === '/admin/login') return adminLogin(request, env);
  const token = requestAdminToken(request);
  const hash = token && adminTokenHash(token);
  if (post && path === '/admin/logout') {
    if (hash) await run(db, 'DELETE FROM admin_sessions WHERE token_hash=?', hash);
    return json({ ok: true });
  }
  if (!hash || !await first(db, 'SELECT 1 FROM admin_sessions WHERE token_hash=? AND expires_at>?', hash, Date.now())) {
    throw new HttpError(401, '管理员会话无效');
  }
  if (method === 'GET' && path === '/admin/users') {
    const rows = await all(db, 'SELECT id,username,password_plain,created_at FROM users ORDER BY id');
    const users = publicAdminUsers(rows).map(u => ({ ...u, password_plain: u.password }));
    return json({ users, total: users.length, inviteCode: await meta(db, 'invite_code') });
  }
  if (post && path === '/admin/invite-code') {
    const inviteCode = validateInvite((await bodyJSON(request))?.inviteCode);
    await db.batch([setMeta(db, 'invite_code', inviteCode), audit(db, 'invite_code_updated', { length: inviteCode.length })]);
    return json({ ok: true, inviteCode });
  }
  if (post && path === '/admin/reset') {
    const input = await bodyJSON(request, 65536, true);
    const inviteCode = validateInvite(input?.inviteCode || env.INVITE_CODE || '520saima');
    await notifyRooms(env, 'delete');
    await db.batch([
      ...['sessions', 'admin_sessions', 'admin_login_attempts', 'users', 'room_index', 'settlement_ledger'].map(t => sql(db, 'DELETE FROM ' + t)),
      setMeta(db, 'invite_code', inviteCode), audit(db, 'data_reset'),
    ]);
    return json({ ok: true, inviteCode, usersCount: 0, roomsCount: 0 });
  }
  if (method === 'GET' && path === '/admin/rooms') {
    const rooms = await roomList(env);
    return json({ rooms, total: rooms.length, stateVersion: Math.max(0, ...rooms.map(r => r.updatedAt)), syncedAt: Date.now() });
  }
  if (path.startsWith('/admin/rooms/') && ['GET', 'DELETE', 'POST'].includes(method)) {
    const id = adminRoomIdFromPath(path);
    if (!await first(db, 'SELECT 1 FROM room_index WHERE room_id=?', id)) throw new HttpError(404, '房间不存在');
    if (method === 'GET') {
      const detail = await checked(await roomRequest(env, id, 'detail'));
      if (new URL(request.url).searchParams.get('audit') !== '0') await audit(db, 'room_debug_viewed', { stateVersion: detail.stateVersion }, id).run();
      return json(detail);
    }
    await checked(await roomRequest(env, id, 'delete'));
    await audit(db, 'room_deleted', {}, id).run();
    return json({ ok: true, roomId: id });
  }
  if (path.startsWith('/admin/users/') && (post || method === 'DELETE')) {
    const userId = adminUserIdFromPath(path);
    const user = await first(db, 'SELECT id,username,created_at FROM users WHERE id=?', userId);
    if (!user) throw new HttpError(404, '用户不存在');
    const revoke = sql(db, 'DELETE FROM sessions WHERE user_id=?', user.id);
    if (path.endsWith('/password')) {
      if (!post) throw new HttpError(405, '请求方法无效');
      const password = (await bodyJSON(request))?.password;
      if (typeof password !== 'string' || password.length < 8 || password.length > 128) throw new HttpError(400, '密码长度需为 8 到 128 位');
      await db.batch([
        sql(db, 'UPDATE users SET password_hash=?, password_plain=? WHERE id=?', await hashPasswordAsync(password), password, user.id),
        revoke, audit(db, 'user_password_reset', { userId }),
      ]);
      await notifyRooms(env, 'revoke', user);
      return json({ ok: true, user: publicAdminUsers([{ ...user, password_plain: password }])[0] });
    }
    await db.batch([sql(db, 'DELETE FROM users WHERE id=?', user.id), revoke, audit(db, 'user_deleted', { userId })]);
    await notifyRooms(env, 'remove', user);
    return json({ ok: true, userId, username: user.username });
  }
  throw new HttpError(404, '接口不存在');
}

export async function handleD1(request, path, env) {
  const db = env.DB;
  await ensureMigratedFromKv(db, env);
  const { method } = request;
  const post = method === 'POST';
  const url = new URL(request.url);
  if (method === 'GET' && path === '/health') return json({ ok: true, storage: 'cloudflare-d1' });
  if (path.startsWith('/admin/')) return admin(request, path, env);
  if (post && ['/auth/login', '/auth/register'].includes(path)) return signIn(request, db, path === '/auth/register');
  const websocket = method === 'GET' && path === '/game/ws';
  const token = requestToken(request) || (websocket && url.searchParams.get('token'));
  if (post && path === '/auth/logout') {
    if (token) await run(db, 'DELETE FROM sessions WHERE token_hash=?', tokenHash(token));
    return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() });
  }
  const user = token && await first(db, `SELECT u.id,u.username,u.balance FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE token_hash=? AND expires_at>?`, tokenHash(token), Date.now());
  if (!user) throw new HttpError(401, '登录已失效，请重新登录');
  if (method === 'GET' && path === '/auth/me') return json({ user: publicUser(user) });
  if (method === 'PATCH' && path === '/auth/profile') {
    const input = await bodyJSON(request);
    const username = validateUsername(input?.name ?? input?.username);
    const result = await run(db, 'UPDATE OR IGNORE users SET username=? WHERE id=?', username, user.id);
    if (!result.meta.changes) throw new HttpError(409, '账号名称已存在');
    user.username = username;
    await notifyRooms(env, 'rename', user);
    return json({ user: publicUser(user) });
  }
  if (method === 'GET' && path === '/rooms') return json({ rooms: await roomList(env, user.id) });
  if (post && path === '/rooms') return create(env, user, await bodyJSON(request));
  if (websocket) {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') throw new HttpError(426, '需要 WebSocket Upgrade');
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) throw new HttpError(403, '来源无效');
    return roomRequest(env, requestRoomId(request), 'ws', user);
  }
  if (method === 'GET' && path === '/game/state') return roomRequest(env, requestRoomId(request), 'state', user);
  if (post && ['/game/join', '/game/action'].includes(path)) {
    const input = await bodyJSON(request);
    const id = validRoomId(input?.roomId ?? requestRoomId(request));
    return roomRequest(env, id, path.slice(6), user, { ...input, balance: user.balance });
  }
  if (post && path === '/voice/token') {
    const { AGORA_APP_ID: appId, AGORA_APP_CERTIFICATE: appCertificate } = env;
    if (!appId || !appCertificate) throw new HttpError(503, '房内语音服务尚未配置');
    const roomId = validRoomId((await bodyJSON(request))?.roomId);
    const { role } = await checked(await roomRequest(env, roomId, 'role', user));
    return json(await issueRoomVoiceToken({ appId, appCertificate, roomId, userId: user.id, memberRole: role, expiresIn: 1800 }));
  }
  throw new HttpError(404, '接口不存在');
}
