import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createDatabase } from '../src/db.js';
import { createApp } from '../src/server.js';
import { createSession } from '../src/auth.js';
import { RoomManager } from '../src/game/roomManager.js';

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
