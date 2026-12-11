import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';
import { createDatabase } from '../src/db.js';
import { createApp } from '../src/server.js';
import { createSession } from '../src/auth.js';
import { ROOM_IDLE_DELETE_MS, RoomManager } from '../src/game/roomManager.js';

const resources: Array<() => void> = [];
afterEach(() => {
  delete process.env.INVITE_CODE;
  delete process.env.MAX_ACCOUNTS;
  for (const close of resources.splice(0)) close();
});

async function start() {
  process.env.INVITE_CODE = 'FRIENDS-ONLY';
  const db = createDatabase(':memory:');
  const service = createApp({ db });
  await new Promise<void>((resolve) => service.httpServer.listen(0, '127.0.0.1', resolve));
  const address = service.httpServer.address();
  if (!address || typeof address === 'string') throw new Error('服务监听失败');
  resources.push(() => { service.close(); service.httpServer.close(); });
  return { base: `http://127.0.0.1:${address.port}`, db };
}

describe('认证 HTTP API', () => {
  it('注册校验初始码、返回 HttpOnly Cookie 且不暴露密码', async () => {
    const { base, db } = await start();
    const denied = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '张三', password: 'abcdefgh', inviteCode: 'WRONG' }) });
    assert.equal(denied.status, 403);
    const response = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '张三', password: 'abcdefgh', inviteCode: 'FRIENDS-ONLY' }) });
    assert.equal(response.status, 201);
    assert.match(response.headers.get('set-cookie') ?? '', /push_stone_session=/);
    assert.match(response.headers.get('set-cookie') ?? '', /HttpOnly/);
    const body = await response.json() as { user: { name: string } };
    assert.equal(body.user.name, '张三');
    assert.equal(JSON.stringify(body).includes('abcdefgh'), false);
    const stored = db.prepare('SELECT password_hash FROM users').get() as { password_hash: string };
    assert.equal(stored.password_hash.includes('abcdefgh'), false);
  });

  it('最多账号限制在事务内执行', async () => {
    process.env.MAX_ACCOUNTS = '1';
    const { base } = await start();
    const register = (name: string) => fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, password: 'abcdefgh', inviteCode: 'FRIENDS-ONLY' }) });
    assert.equal((await register('张三')).status, 201);
    const second = await register('李四');
    assert.equal(second.status, 400);
    assert.deepEqual(await second.json(), { error: '账号人数已达上限（1 人）' });
  });

  it('校验可选确认密码并允许恰好注册 30 人', async () => {
    const { base } = await start();
    const register = (id: number, confirmPassword?: unknown) => fetch(`${base}/api/auth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: `注册玩家${id}`, password: 'abcdefgh', confirmPassword, inviteCode: 'FRIENDS-ONLY' }),
    });
    for (const value of ['abcdefgi', null]) {
      const mismatch = await register(1, value);
      assert.equal(mismatch.status, 400);
      assert.deepEqual(await mismatch.json(), { error: '两次输入的密码不一致' });
    }
    for (let id = 1; id <= 30; id++) {
      const created = await register(id, id === 1 ? undefined : 'abcdefgh');
      assert.equal(created.status, 201, await created.text());
    }
    const denied = await register(31, 'abcdefgh');
    assert.equal(denied.status, 400);
    assert.deepEqual(await denied.json(), { error: '账号人数已达上限（30 人）' });
  });

  it('登录用户可修改唯一账号名称', async () => {
    const { base } = await start();
    const registered = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '张三', password: 'abcdefgh', inviteCode: 'FRIENDS-ONLY' }) });
    const cookie = registered.headers.get('set-cookie')!.split(';')[0]!;
    const renamed = await fetch(`${base}/api/auth/profile`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: '张三新名' }) });
    assert.equal(renamed.status, 200);
    assert.deepEqual(await renamed.json(), { user: { id: '1', name: '张三新名', beans: 1000 } });
    assert.deepEqual(await (await fetch(`${base}/api/auth/me`, { headers: { cookie } })).json(), { user: { id: '1', name: '张三新名', beans: 1000 } });
  });

  it('登录、当前用户和注销完整可用', async () => {
    const { base } = await start();
    await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '张三', password: 'abcdefgh', inviteCode: 'FRIENDS-ONLY' }) });
    const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '张三', password: 'abcdefgh' }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const me = await fetch(`${base}/api/auth/me`, { headers: { cookie } });
    assert.deepEqual(await me.json(), { user: { id: '1', name: '张三', beans: 1000 } });
    const logout = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie } });
    assert.equal(logout.status, 204);
    assert.equal((await fetch(`${base}/api/auth/me`, { headers: { cookie } })).status, 401);
  });
});

describe('本地多房间 HTTP API', () => {
  it('空置满 30 分钟时清理，在线旁观者保留房间，重启后旧牌桌仍返回 404', async t => {
    const { base, db } = await start();
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    for (const id of [1, 2, 3]) db.prepare("INSERT INTO users(id,username,password_hash,balance) VALUES (?,?,'unused',1000)").run(id, '空置测试' + id);
    const tokens = [1, 2, 3].map(id => createSession(db, id));
    const call = (id: number, path: string, body?: object) => fetch(base + '/api' + path, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokens[id - 1] },
    });
    const { room: expired } = await (await call(1, '/rooms', { gameType: 'push_stone' })).json();
    const { room: online } = await (await call(2, '/rooms', { gameType: 'niuniu' })).json();
    const created = db.prepare('SELECT last_online_at FROM rooms WHERE slug=?').get(expired.id);
    assert.deepEqual(created, { last_online_at: now });
    now += ROOM_IDLE_DELETE_MS - 1000;
    assert.equal((await (await call(1, '/rooms')).json()).rooms.length, 2);
    assert.equal((await call(3, '/game/join', { roomId: online.id, role: 'spectator' })).status, 200);
    db.prepare('UPDATE rooms SET last_online_at=NULL WHERE slug=?').run(expired.id); // Legacy SQLite row.
    now += 1000;
    const list = await (await call(1, '/rooms')).json();
    assert.deepEqual(list.rooms.map((room: { id: string }) => room.id), [online.id]);
    assert.equal((await call(1, '/game/state?roomId=' + expired.id)).status, 404);
    const restored = new RoomManager(db);
    assert.throws(() => restored.engine(expired.id), { status: 404 });
    assert.deepEqual(restored.purgeExpiredIdleRooms(now), []);
  });

  it('本地语音兼容接口在缺凭证时返回 503，有凭证时区分角色及未入房用户', async t => {
    const { base, db } = await start();
    const env = { app: process.env.AGORA_APP_ID, cert: process.env.AGORA_APP_CERTIFICATE };
    t.after(() => {
      if (env.app === undefined) delete process.env.AGORA_APP_ID;
      else process.env.AGORA_APP_ID = env.app;
      if (env.cert === undefined) delete process.env.AGORA_APP_CERTIFICATE;
      else process.env.AGORA_APP_CERTIFICATE = env.cert;
    });
    delete process.env.AGORA_APP_CERTIFICATE;
    for (const id of [1, 2, 3]) db.prepare("INSERT INTO users(id,username,password_hash,balance) VALUES (?,?,'unused',1000)").run(id, '语音测试' + id);
    const tokens = [1, 2, 3].map(id => createSession(db, id));
    const call = (id: number, path: string, body: object) => fetch(base + '/api' + path, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(id ? { Authorization: 'Bearer ' + tokens[id - 1] } : {}) },
    });
    const { room } = await (await call(1, '/rooms', { gameType: 'zhajinhua' })).json();
    const issue = (id: number) => call(id, '/voice/token', { roomId: room.id });
    assert.equal((await issue(0)).status, 401);
    const unavailable = await issue(1);
    assert.equal(unavailable.status, 503);
    assert.deepEqual(await unavailable.json(), { error: '房内语音服务尚未配置' });
    process.env.AGORA_APP_ID = 'a'.repeat(32);
    process.env.AGORA_APP_CERTIFICATE = randomBytes(16).toString('hex');
    assert.equal((await issue(2)).status, 403);
    assert.equal((await call(2, '/game/join', { roomId: room.id, role: 'spectator' })).status, 200);
    for (const [id, canSpeak] of [[1, true], [2, false]] as const) {
      const response = await issue(id);
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.canSpeak, canSpeak);
      assert.equal(result.uid, id);
      assert.equal(result.channel, 'xk-' + room.id);
      assert.match(result.token, /^007/);
    }
  });

  it('隔离玩法、房内余额与幂等记录，并从 SQLite 恢复配置', async () => {
    const { base, db } = await start();
    const players = Array.from({ length: 12 }, (_, index) => {
      const username = `测试玩家${index + 1}`;
      const id = Number(db.prepare('INSERT INTO users(username,password_hash,balance) VALUES (?,?,?)')
        .run(username, 'unused', 1000).lastInsertRowid);
      return { id, username, balance: 1000, token: createSession(db, id) };
    });
    const call = async (index: number, path: string, input?: object, status = 200) => {
      const response = await fetch(`${base}/api${path}`, {
        method: input ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${players[index]!.token}`, 'Content-Type': 'application/json' },
        body: input ? JSON.stringify(input) : undefined,
      });
      const data = await response.json();
      assert.equal(response.status, status, JSON.stringify(data));
      return data;
    };

    const push = await call(0, '/rooms', { name: '推大十房间' }, 201);
    const zjh = await call(1, '/rooms', { name: '炸金花房间', gameType: 'zhajinhua', config: { maxRounds: 5 } }, 201);
    const nn = await call(2, '/rooms', { name: '抢庄牛牛房间', gameType: 'niuniu', config: { betMultipliers: [1, 2, 4, 8] } }, 201);
    await call(3, '/rooms', { gameType: 'niuniu', config: { maxGrabMultiplier: 5 } }, 400);
    await call(3, `/game/state?roomId=${push.room.id}`, undefined, 403);
    assert.deepEqual(zjh.room.config, {
      baseScore: 2, maxSingleBet: null, maxRounds: 5, enableDiLong: false, special235BeatsLeopard: true, bonusAmount: 10,
    });
    assert.deepEqual(nn.room.config.betMultipliers, [1, 2, 4, 8]);
    assert.equal(nn.state.players[0].beans, 0);
    assert.equal(push.room.maxPlayers, 20);

    const action = (index: number, roomId: string, type: string, requestId: string, payload?: object, status = 200) =>
      call(index, '/game/action', { roomId, type, requestId, payload }, status);
    const pushId = push.room.id;
    const joined = await call(3, '/game/join', { roomId: pushId, role: 'player' });
    assert.equal(joined.state.players.find((member: { isSelf: boolean }) => member.isSelf).beans, 10000);
    await action(0, pushId, 'START_GAME', 'start');
    await action(0, pushId, 'SET_LIMIT', 'limit', { limit: 10000 });
    await Promise.all([
      action(3, pushId, 'PLACE_BET', 'same-bet', { gate: 'heaven', amount: 1000 }),
      action(3, pushId, 'PLACE_BET', 'same-bet', { gate: 'heaven', amount: 1000 }),
    ]);
    assert.equal((await call(3, `/game/state?roomId=${pushId}`)).state.accepted, 1000);
    assert.equal((db.prepare('SELECT balance FROM users WHERE id=?').get(players[3]!.id) as { balance: number }).balance, 1000);

    await action(2, nn.room.id, 'START_GAME', 'start', undefined, 409);
    for (let index = 3; index < 12; index += 1) await call(index, '/game/join', { roomId: nn.room.id, role: 'player' });
    assert.equal((await call(0, '/game/join', { roomId: nn.room.id, role: 'player' })).role, 'spectator');
    const restored = new RoomManager(db);
    const restoredNn = restored.list(players[2]!.id).find(room => room.id === nn.room.id)!;
    assert.equal(restoredNn.playerCount, 10);
    assert.equal(restoredNn.spectatorCount, 1);
    assert.deepEqual(restoredNn.config, nn.room.config);
    assert.equal(restored.engine(pushId).snapshot().totalBet, 1000);

    const closed = await action(2, nn.room.id, 'DISSOLVE_ROOM', 'dissolve');
    assert.equal(closed.state.phase, 'dissolved');
    assert.equal(closed.state.participantStats.length, 10);
    assert.equal((await action(2, nn.room.id, 'DISSOLVE_ROOM', 'dissolve')).state.phase, 'dissolved');
    assert.ok(!(await call(0, '/rooms')).rooms.some((room: { id: string }) => room.id === nn.room.id));
  });
});
