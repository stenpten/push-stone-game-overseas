import {
  clearSessionCookie, createToken, hashPasswordAsync, HttpError, publicUser, requestToken, safeEqualText,
  SESSION_MAX_AGE_MS, sessionCookie, tokenHash, validateCredentials, validateUsername, verifyPasswordAsync,
} from '../_shared/auth.js';
import {
  ADMIN_LOGIN_BODY_LIMIT_BYTES, ADMIN_SESSION_MAX_AGE_MS, adminTokenHash, createAdminToken,
  publicAdminUsers, requestAdminToken, validateAdminCredentials,
} from '../_shared/admin.js';
import { publicAdminRoomDetail, publicAdminRooms } from '../_shared/adminRooms.js';
import { issueRoomVoiceToken } from '../_shared/agoraToken.js';
import {
  applyActionOnce, createRoom, ensureRooms, gameStateNeedsCommit, hasExpiredIdleRooms, joinGame, listRooms,
  purgeExpiredIdleRooms, refreshOnlineRooms, refreshPresence, runDueTimeouts, toClientState, voiceMemberRole,
} from '../_shared/roomManager.js';
import { createBlankState } from '../_shared/seed.js';
import {
  clearPlayerSessions, clearUserSessions, createAdminSession, createSession, dataStore, deleteAdminLoginAttempt, deleteAdminSession, deleteSession,
  mutateState, NO_COMMIT, readAdminLoginAttempt, readAdminSession, readLatestState, readSession,
  writeAdminAuditLog, writeAdminLoginAttempt,
} from '../_shared/storage.js';

const MAX_USERS = 30;
const INITIAL_BALANCE = 1000;
const ADMIN_LOGIN_MAX_FAILURES = 5;
const ADMIN_LOGIN_WINDOW_MS = 15 * 60 * 1000;

export async function onRequest({ request, store, env }) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: allowHeaders() });
  const path = normalizePath(new URL(request.url).pathname);
  try {
    if (request.method === 'GET' && path === '/health') return json({ ok: true, storage: 'cloudflare-d1' });
    if (request.method === 'POST' && path === '/admin/login') return await adminLogin(request, store, env);
    if (request.method === 'GET' && path === '/admin/users') return await adminUsers(request, store);
    if (request.method === 'POST' && path === '/admin/invite-code') return await adminUpdateInviteCode(request, store);
    if (request.method === 'POST' && path === '/admin/reset') return await adminReset(request, store);
    if (request.method === 'GET' && path === '/admin/rooms') return await adminRooms(request, store);
    if ((request.method === 'DELETE' || request.method === 'POST') && path.startsWith('/admin/rooms/') && (request.method === 'DELETE' || path.endsWith('/delete'))) {
      return await adminDeleteRoom(request, path, store);
    }
    if (request.method === 'GET' && path.startsWith('/admin/rooms/')) return await adminRoomDetail(request, path, store);
    if ((request.method === 'DELETE' || request.method === 'POST') && path.startsWith('/admin/users/') && (request.method === 'DELETE' || path.endsWith('/delete'))) {
      return await adminDeleteUser(request, path, store);
    }
    if (request.method === 'POST' && path.startsWith('/admin/users/') && path.endsWith('/password')) {
      return await adminResetUserPassword(request, path, store);
    }
    if (request.method === 'POST' && path === '/admin/logout') return await adminLogout(request, store);
    if (request.method === 'POST' && path === '/auth/login') return await login(request, store);
    if (request.method === 'POST' && path === '/auth/register') return await register(request, store);
    if (request.method === 'GET' && path === '/auth/me') return await me(request, store);
    if (request.method === 'PATCH' && path === '/auth/profile') return await updateProfile(request, store);
    if (request.method === 'POST' && path === '/auth/logout') return await logout(request, store);
    if (request.method === 'POST' && path === '/voice/token') return await voiceToken(request, store, env);
    if (request.method === 'GET' && path === '/rooms') return await roomList(request, store);
    if (request.method === 'POST' && path === '/rooms') return await roomCreate(request, store);
    if (request.method === 'GET' && path === '/game/state') return await gameState(request, store);
    if (request.method === 'POST' && path === '/game/join') return await gameJoin(request, store);
    if (request.method === 'POST' && path === '/game/action') return await gameAction(request, store);
    return json({ error: '接口不存在' }, 404);
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    const message = status >= 500 ? '云端服务暂时不可用' : (error?.message || '请求失败');
    if (status >= 500) console.error(error);
    return json({ error: message }, status);
  }
}

async function adminLogin(request, storeOverride, env) {
  const input = await bodyJSON(request, ADMIN_LOGIN_BODY_LIMIT_BYTES);
  const store = dataStore(storeOverride);
  const now = Date.now();
  const identifierHash = adminLoginIdentifierHash(request);
  const previous = await readAdminLoginAttempt(store, identifierHash);
  const inWindow = previous && Number.isSafeInteger(previous.windowStartedAt) && now - previous.windowStartedAt < ADMIN_LOGIN_WINDOW_MS;
  const failures = inWindow && Number.isSafeInteger(previous.failures) ? previous.failures : 0;
  if (failures >= ADMIN_LOGIN_MAX_FAILURES) throw new HttpError(429, '尝试次数过多，请稍后再试');
  if (!await validateAdminCredentials(input, env)) {
    await writeAdminLoginAttempt(store, identifierHash, {
      failures: failures + 1,
      windowStartedAt: inWindow ? previous.windowStartedAt : now,
      updatedAt: now,
    });
    throw new HttpError(401, '管理员认证失败');
  }
  if (previous) await deleteAdminLoginAttempt(store, identifierHash);
  const token = createAdminToken();
  const expiresAt = now + ADMIN_SESSION_MAX_AGE_MS;
  await createAdminSession(store, adminTokenHash(token), expiresAt);
  return json({ token, expiresAt });
}

async function adminUsers(request, storeOverride) {
  const { store } = await authenticateAdmin(request, storeOverride);
  const { state } = await readLatestState(store);
  const users = publicAdminUsers(state.users);
  return json({ users, total: users.length, inviteCode: effectiveInviteCode(state) });
}

async function adminRooms(request, storeOverride) {
  const { store } = await authenticateAdmin(request, storeOverride);
  const current = await readLatestState(store, { readOnly: true });
  const { state, version } = await prepareRoomList(store, current);
  const rooms = publicAdminRooms(state);
  await writeAdminAuditLog(store, {
    action: 'rooms_list_viewed',
    createdAt: Date.now(),
    metadata: { roomCount: rooms.length, stateVersion: version },
  });
  return json({ rooms, total: rooms.length, stateVersion: version, syncedAt: Date.now() });
}

async function adminRoomDetail(request, path, storeOverride) {
  const { store } = await authenticateAdmin(request, storeOverride);
  const roomId = adminRoomIdFromPath(path);
  const { state, version } = await readLatestState(store);
  const room = publicAdminRoomDetail(state, roomId);
  if (!room) throw new HttpError(404, '房间不存在');
  const viewedAt = Date.now();
  if (new URL(request.url).searchParams.get('audit') !== '0') {
    await writeAdminAuditLog(store, {
      action: 'room_debug_viewed',
      roomId,
      createdAt: viewedAt,
      metadata: { gameType: room.gameType, round: room.round, phase: room.phase, stateVersion: version },
    });
  }
  return json({ room, stateVersion: version, syncedAt: viewedAt });
}

async function adminResetUserPassword(request, path, storeOverride) {
  const { store } = await authenticateAdmin(request, storeOverride);
  const userId = adminUserIdFromPath(path);
  const input = await bodyJSON(request);
  const password = input?.password;
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new HttpError(400, '密码长度需为 8 到 128 位');
  }
  const passwordHash = await hashPasswordAsync(password);
  const { result: user } = await mutateState((state) => {
    const target = state.users.find((candidate) => String(candidate.id) === userId);
    if (!target) throw new HttpError(404, '用户不存在');
    target.password_hash = passwordHash;
    target.password_plain = password;
    return target;
  }, store);
  await writeAdminAuditLog(store, {
    action: 'user_password_reset',
    createdAt: Date.now(),
    metadata: { userId: user.id },
  });
  return json({ ok: true, user: publicAdminUsers([user])[0] });
}

async function adminUpdateInviteCode(request, storeOverride) {
  const { store } = await authenticateAdmin(request, storeOverride);
  const input = await bodyJSON(request);
  if (typeof input?.inviteCode !== 'string') throw new HttpError(400, '邀请码无效');
  const inviteCode = input.inviteCode.trim();
  if (inviteCode.length < 1 || inviteCode.length > 64 || /[\u0000-\u001F\u007F]/.test(inviteCode)) {
    throw new HttpError(400, '邀请码需为 1 至 64 个字符且不含换行或控制字符');
  }
  await mutateState((state) => { state.inviteCode = inviteCode; }, store);
  await writeAdminAuditLog(store, {
    action: 'invite_code_updated',
    createdAt: Date.now(),
    metadata: { length: inviteCode.length },
  });
  return json({ ok: true, inviteCode });
}

async function adminDeleteRoom(request, path, storeOverride) {
  const { store } = await authenticateAdmin(request, storeOverride);
  const roomId = adminRoomIdFromPath(path);
  const { result: room } = await mutateState((state) => {
    const target = state.rooms?.[roomId];
    if (!target) throw new HttpError(404, '房间不存在');
    const snapshot = {
      gameType: target.gameType ?? 'push_stone',
      name: String(target.name ?? roomId),
      phase: String(target.phase ?? 'waiting'),
    };
    delete state.rooms[roomId];
    if (state.game?.roomId === roomId) state.game = null;
    return snapshot;
  }, store);
  await writeAdminAuditLog(store, {
    action: 'room_deleted',
    roomId,
    createdAt: Date.now(),
    metadata: { gameType: room.gameType, name: room.name, phase: room.phase },
  });
  return json({ ok: true, roomId });
}

async function adminDeleteUser(request, path, storeOverride) {
  const { store } = await authenticateAdmin(request, storeOverride);
  const userId = adminUserIdFromPath(path);
  const now = Date.now();
  const { result: deleted } = await mutateState((state) => {
    const index = state.users.findIndex((candidate) => String(candidate.id) === userId);
    if (index < 0) throw new HttpError(404, '用户不存在');
    const [user] = state.users.splice(index, 1);
    removeUserFromRooms(state, user.id, now);
    return { userId: String(user.id), username: user.username };
  }, store);
  await clearUserSessions(store, deleted.userId);
  await writeAdminAuditLog(store, {
    action: 'user_deleted',
    createdAt: now,
    metadata: { userId: deleted.userId, username: deleted.username },
  });
  return json({ ok: true, ...deleted });
}

/** Whether the deleted user actually has a reference in this room. */
function roomReferencesUser(room, key, numericId) {
  if (room.players?.[key] || room.players?.[numericId]) return true;
  if (String(room.ownerId) === key || String(room.bankerId) === key) return true;
  if (Array.isArray(room.waitingFor) && room.waitingFor.some((value) => String(value) === key)) return true;
  if (Array.isArray(room.bankerCandidates) && room.bankerCandidates.some((value) => String(value) === key)) return true;
  const round = room.lastRound;
  if (round?.seats?.[key] || round?.seats?.[numericId]) return true;
  if (Array.isArray(round?.bankerCandidates) && round.bankerCandidates.some((value) => String(value) === key)) return true;
  return false;
}

/** Mark the member offline and drop their pending state without breaking ledgers or admin projections. */
function removeUserFromRooms(state, userId, now) {
  const key = String(userId);
  const numericId = Number(userId);
  const rooms = Object.values(state.rooms ?? {}).filter((room) => room && typeof room === 'object');
  if (state.game && typeof state.game === 'object' && !rooms.includes(state.game)) rooms.push(state.game);
  for (const room of rooms) {
    // Never touch unrelated rooms — in particular other in-progress niuniu rooms and their timers.
    if (!roomReferencesUser(room, key, numericId)) continue;
    const member = room.players?.[key] ?? room.players?.[numericId];
    const snapshotName = member?.username;
    delete room.ready?.[key];
    delete room.ready?.[numericId];
    if (Array.isArray(room.waitingFor)) room.waitingFor = room.waitingFor.filter((value) => String(value) !== key);
    if (Array.isArray(room.bankerCandidates)) room.bankerCandidates = room.bankerCandidates.filter((value) => String(value) !== key);
    for (const bet of room.bets ?? []) {
      if (String(bet.userId) === key && snapshotName) bet.username = snapshotName;
    }

    const round = room.gameType === 'zhajinhua' ? room.lastRound : null;
    const seat = round?.seats?.[key] ?? round?.seats?.[numericId];
    if (seat) {
      // An in-flight blind hand must not keep the deleted player as the actor.
      if (seat.status === 'active') seat.status = 'folded';
      if (Array.isArray(round.pending)) round.pending = round.pending.filter((id) => String(id) !== key);
      if (String(round.turnPlayerId) === key) room.phaseDeadline = now;
    } else if (room.gameType === 'niuniu') {
      // Only accelerate the timer when the deleted player still holds a seat in the live hand.
      const niuniuRound = room.lastRound;
      const niuniuSeat = niuniuRound?.seats?.[key] ?? niuniuRound?.seats?.[numericId];
      if (niuniuSeat && room.phaseDeadline !== undefined) room.phaseDeadline = Math.min(room.phaseDeadline, now);
    }

    const remaining = Object.values(room.players ?? {}).filter((candidate) =>
      String(candidate.userId) !== key && !candidate.left && candidate.role !== 'spectator');
    remaining.sort((left, right) => Number(left.userId) - Number(right.userId));
    const successor = remaining[0];
    if (String(room.ownerId) === key) room.ownerId = successor ? successor.userId : null;
    // Keep the banker snapshot while a betting round still holds unsettled bets.
    const hasUnsettledBets = Array.isArray(room.bets) && room.bets.some((bet) => !bet.settled);
    if (String(room.bankerId) === key && !hasUnsettledBets) room.bankerId = successor ? successor.userId : null;
    if (room.selectors && typeof room.selectors === 'object') {
      for (const [position, selector] of Object.entries(room.selectors)) {
        if (String(selector) === key) delete room.selectors[position];
      }
    }
    if (member) {
      Object.assign(member, { left: true, connected: false, online: false, lastSeen: now, pendingSeat: false });
    }
  }
}

async function adminReset(request, storeOverride) {
  const { store } = await authenticateAdmin(request, storeOverride);
  const input = await bodyJSON(request, 64 * 1024, true);
  const nextInviteCode = input?.inviteCode?.trim() || process.env.INVITE_CODE?.trim() || '520saima';
  await mutateState((state) => {
    Object.keys(state).forEach((key) => delete state[key]);
    Object.assign(state, createBlankState(nextInviteCode));
  }, store);
  await clearPlayerSessions(store);
  await writeAdminAuditLog(store, {
    action: 'data_reset',
    createdAt: Date.now(),
    metadata: { inviteCode: nextInviteCode },
  });
  return json({ ok: true, inviteCode: nextInviteCode, usersCount: 0, roomsCount: 0 });
}

async function adminLogout(request, storeOverride) {
  const token = requestAdminToken(request);
  if (token) await deleteAdminSession(dataStore(storeOverride), adminTokenHash(token));
  return json({ ok: true });
}

function adminLoginIdentifierHash(request) {
  const forwardedFor = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  const address = forwardedFor || request.headers.get('cf-connecting-ip') || request.headers.get('x-real-ip') || 'unknown';
  return adminTokenHash(`login:${address}`);
}

async function authenticateAdmin(request, storeOverride) {
  const token = requestAdminToken(request);
  if (!token) throw new HttpError(401, '管理员会话无效');
  const store = dataStore(storeOverride);
  const hash = adminTokenHash(token);
  const session = await readAdminSession(store, hash);
  if (session?.role !== 'admin' || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= Date.now()) {
    if (session) await deleteAdminSession(store, hash);
    throw new HttpError(401, '管理员会话无效');
  }
  return { store, token, session };
}

async function login(request, storeOverride) {
  const credentials = validateCredentials(await bodyJSON(request));
  const store = dataStore(storeOverride);
  const current = await readLatestState(store);
  const user = current.state.users.find((candidate) => candidate.username.toLocaleLowerCase() === credentials.username.toLocaleLowerCase());
  if (!user || !await verifyPasswordAsync(credentials.password, user.password_hash)) throw new HttpError(401, '账号名称或密码错误');
  if (!user.password_plain) {
    await mutateState(async (state) => {
      const target = state.users.find((candidate) => candidate.id === user.id);
      if (!target || (target.password_hash !== user.password_hash && !await verifyPasswordAsync(credentials.password, target.password_hash))) {
        throw new HttpError(401, '账号名称或密码错误');
      }
      if (target.password_plain) return NO_COMMIT;
      target.password_plain = credentials.password;
    }, store, current);
  }
  const token = createToken();
  await createSession(store, tokenHash(token), user.id, Date.now() + SESSION_MAX_AGE_MS);
  return json({ token, user: publicUser(user) }, 200, { 'Set-Cookie': sessionCookie(token) });
}

async function register(request, storeOverride) {
  const credentials = validateCredentials(await bodyJSON(request), true);
  const store = dataStore(storeOverride);
  const passwordHash = await hashPasswordAsync(credentials.password);
  const { result: user } = await mutateState((state) => {
    const expectedInviteCode = effectiveInviteCode(state);
    if (!safeEqualText(credentials.inviteCode, expectedInviteCode)) throw new HttpError(403, '初始码无效');
    if (state.users.length >= MAX_USERS) throw new HttpError(400, `账号人数已达上限（${MAX_USERS} 人）`);
    if (state.users.some((candidate) => candidate.username.toLocaleLowerCase() === credentials.username.toLocaleLowerCase())) {
      throw new HttpError(409, '账号名称已存在');
    }
    const created = {
      id: state.nextUserId,
      username: credentials.username,
      password_hash: passwordHash,
      password_plain: credentials.password,
      balance: INITIAL_BALANCE,
      created_at: new Date().toISOString(),
    };
    state.nextUserId += 1;
    state.users.push(created);
    return created;
  }, store);
  const token = createToken();
  await createSession(store, tokenHash(token), user.id, Date.now() + SESSION_MAX_AGE_MS);
  return json({ token, user: publicUser(user) }, 201, { 'Set-Cookie': sessionCookie(token) });
}

async function me(request, storeOverride) {
  const { user } = await authenticate(request, storeOverride);
  return json({ user: publicUser(user) });
}

async function updateProfile(request, storeOverride) {
  const input = await bodyJSON(request);
  const username = validateUsername(input?.name ?? input?.username);
  const { store, user, current } = await authenticate(request, storeOverride);
  const { result: updated } = await mutateState((state) => {
    if (state.users.some((candidate) => candidate.id !== user.id && candidate.username.toLocaleLowerCase() === username.toLocaleLowerCase())) {
      throw new HttpError(409, '账号名称已存在');
    }
    const current = requiredUser(state, user.id);
    current.username = username;
    for (const room of Object.values(state.rooms ?? {})) {
      if (room.players?.[user.id]) room.players[user.id].username = username;
      for (const bet of room.bets ?? []) if (bet.userId === user.id) bet.username = username;
    }
    return current;
  }, store, current);
  return json({ user: publicUser(updated) });
}

async function logout(request, storeOverride) {
  const token = requestToken(request);
  if (token) await deleteSession(dataStore(storeOverride), tokenHash(token));
  return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() });
}

async function roomList(request, storeOverride) {
  const { store, user, current } = await authenticate(request, storeOverride);
  const { state } = await prepareRoomList(store, current);
  return json({ rooms: listRooms(state, user.id) });
}

async function prepareRoomList(store, current) {
  const now = Date.now();
  const expired = hasExpiredIdleRooms(current.state, now);
  const updated = await mutateState((next, previous) => {
    const deleted = expired || current.version !== previous.version ? purgeExpiredIdleRooms(next, now) : [];
    const prior = next.schemaVersion;
    const historyPruned = ensureRooms(next);
    const presence = refreshOnlineRooms(next, now);
    return deleted.length || prior !== next.schemaVersion || historyPruned || presence ? deleted : NO_COMMIT;
  }, store, current);
  if (updated.result !== NO_COMMIT && updated.result.length) console.info('已清理空置房间', updated.result);
  return updated;
}

async function voiceToken(request, storeOverride, env) {
  const { user, current } = await authenticate(request, storeOverride);
  const appId = env?.AGORA_APP_ID;
  const appCertificate = env?.AGORA_APP_CERTIFICATE;
  if (!appId || !appCertificate) return json({ error: '房内语音服务尚未配置' }, 503);
  const input = await bodyJSON(request);
  const roomId = validRoomId(input?.roomId);
  const memberRole = voiceMemberRole(current.state, roomId, user.id);
  return json(await issueRoomVoiceToken({ appId, appCertificate, roomId, userId: user.id, memberRole }));
}

async function roomCreate(request, storeOverride) {
  const input = await bodyJSON(request);
  const { store, user, current } = await authenticate(request, storeOverride);
  const now = Date.now();
  const { state, result: room } = await mutateState((next) => createRoom(next, requiredUser(next, user.id), input?.name, now, { gameType: input?.gameType, config: input?.config }), store, current);
  return json({ room: listRooms(state, user.id).find((candidate) => candidate.id === room.roomId), state: toClientState(state, user.id, now, room.roomId) }, 201);
}

async function gameState(request, storeOverride) {
  const { store, user, current } = await authenticate(request, storeOverride);
  const now = Date.now();
  const roomId = requestRoomId(request);
  if (!gameStateNeedsCommit(current.state, user.id, now, roomId)) {
    return json({ state: toClientState(current.state, user.id, now, roomId) });
  }
  const { state } = await mutateState((next) => {
    if (!gameStateNeedsCommit(next, user.id, now, roomId)) return NO_COMMIT;
    const presence = refreshPresence(next, user.id, now, roomId, { polling: true });
    const advanced = runDueTimeouts(next, now, roomId);
    return presence || advanced ? undefined : NO_COMMIT;
  }, store, current);
  return json({ state: toClientState(state, user.id, now, roomId) });
}

async function gameJoin(request, storeOverride) {
  const input = await bodyJSON(request);
  const { store, user, current } = await authenticate(request, storeOverride);
  const now = Date.now();
  const roomId = validRoomId(input?.roomId ?? requestRoomId(request));
  const { state } = await mutateState((next) => {
    if (next.rooms?.[roomId]?.balanceMode === 'ledger-zero') refreshPresence(next, user.id, now, roomId);
    runDueTimeouts(next, now, roomId);
    const currentUser = requiredUser(next, user.id);
    joinGame(next, currentUser, now, roomId, input?.role);
    if (next.rooms[roomId].balanceMode === 'ledger-zero') runDueTimeouts(next, now, roomId);
  }, store, current);
  return json({ role: state.rooms[roomId].players[user.id].role, state: toClientState(state, user.id, now, roomId) });
}

async function gameAction(request, storeOverride) {
  const action = await bodyJSON(request);
  const { store, user, current } = await authenticate(request, storeOverride);
  const now = Date.now();
  const roomId = validRoomId(action?.roomId ?? requestRoomId(request));
  const dissolving = action?.type === 'DISSOLVE_ROOM';
  const { state, result } = await mutateState((next) => {
    const ledgerRoom = next.rooms?.[roomId]?.balanceMode === 'ledger-zero';
    const presence = !dissolving && ledgerRoom && refreshPresence(next, user.id, now, roomId);
    const advanced = runDueTimeouts(next, now, roomId);
    if (!dissolving && !ledgerRoom) refreshPresence(next, user.id, now, roomId);
    const currentUser = requiredUser(next, user.id);
    try {
      const applied = applyActionOnce(next, currentUser, action, now, roomId);
      if (!applied && !advanced && !presence) return NO_COMMIT;
    } catch (error) {
      // Keep a deadline transition even when it invalidates the incoming action.
      if (ledgerRoom && (advanced || presence) && error?.status >= 400 && error.status < 500) return error;
      throw error;
    }
  }, store, current);
  if (result instanceof Error) throw result;
  return json({ ok: true, ...(action.type !== 'LEAVE_ROOM' ? { state: toClientState(state, user.id, now, roomId) } : {}) });
}

async function authenticate(request, storeOverride) {
  const token = requestToken(request);
  if (!token) throw new HttpError(401, '请先登录');
  const store = dataStore(storeOverride);
  const hash = tokenHash(token);
  const [session, snapshot] = await Promise.all([
    readValidSession(store, hash),
    // A failed speculative read must not mask an invalid session's 401.
    readLatestState(store, { readOnly: true }).then((current) => ({ current }), (error) => ({ error })),
  ]);
  if ('error' in snapshot) throw snapshot.error;
  const { current } = snapshot;
  const user = current.state.users.find((candidate) => candidate.id === session.userId);
  if (!user) throw new HttpError(401, '登录已失效，请重新登录');
  return { store, current, user };
}

async function readValidSession(store, hash) {
  const session = await readSession(store, hash);
  if (session && Number.isInteger(session.userId) && Number.isSafeInteger(session.expiresAt) && session.expiresAt > Date.now()) return session;
  if (session) {
    try {
      await deleteSession(store, hash);
    } catch (error) {
      console.error('Unable to delete invalid Blob session', error);
    }
  }
  throw new HttpError(401, '登录已失效，请重新登录');
}

function requiredUser(state, userId) {
  const user = state.users.find((candidate) => candidate.id === userId);
  if (!user) throw new HttpError(401, '用户不存在');
  return user;
}

async function bodyJSON(request, limitBytes = 64 * 1024, optional = false) {
  const contentLengthHeader = request.headers.get('content-length');
  const contentLength = contentLengthHeader === null ? 0 : Number(contentLengthHeader);
  if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > limitBytes) throw new HttpError(413, '请求体过大');
  let text;
  try {
    text = await request.text();
  } catch {
    throw new HttpError(400, '请求体必须是 JSON');
  }
  if (Buffer.byteLength(text, 'utf8') > limitBytes) throw new HttpError(413, '请求体过大');
  if (optional && text.trim() === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, '请求体必须是 JSON');
  }
}

function requestRoomId(request) {
  return validRoomId(new URL(request.url).searchParams.get('roomId') || 'friends-table');
}

function adminRoomIdFromPath(path) {
  const prefix = '/admin/rooms/';
  let encoded = path.slice(prefix.length);
  if (encoded.endsWith('/delete')) encoded = encoded.slice(0, -'/delete'.length);
  if (!encoded || encoded.includes('/')) throw new HttpError(400, '房间 ID 无效');
  let roomId;
  try {
    roomId = decodeURIComponent(encoded);
  } catch {
    throw new HttpError(400, '房间 ID 无效');
  }
  return validRoomId(roomId);
}

function adminUserIdFromPath(path) {
  const prefix = '/admin/users/';
  const suffix = path.endsWith('/delete') ? '/delete' : path.endsWith('/password') ? '/password' : '';
  const encoded = suffix ? path.slice(prefix.length, path.length - suffix.length) : path.slice(prefix.length);
  if (!encoded || encoded.includes('/')) throw new HttpError(400, '用户 ID 无效');
  let userId;
  try {
    userId = decodeURIComponent(encoded);
  } catch {
    throw new HttpError(400, '用户 ID 无效');
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(userId)) throw new HttpError(400, '用户 ID 无效');
  return userId;
}

function validRoomId(value) {
  if (typeof value !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(value)) throw new HttpError(400, '房间 ID 无效');
  return value;
}

function normalizePath(pathname) {
  const stripped = pathname === '/api' ? '/' : pathname.startsWith('/api/') ? pathname.slice(4) : pathname;
  const normalized = stripped || '/';
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
}

function allowHeaders() {
  return {
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  };
}

function effectiveInviteCode(state) {
  if (typeof state?.inviteCode === 'string' && state.inviteCode.trim()) return state.inviteCode.trim();
  return process.env.INVITE_CODE?.trim() || '520saima';
}

function json(value, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...allowHeaders(), ...extraHeaders },
  });
}
