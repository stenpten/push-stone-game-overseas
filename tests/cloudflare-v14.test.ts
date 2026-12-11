import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { it, type TestContext } from 'node:test';
import { inflateSync } from 'node:zlib';
import Database from 'better-sqlite3';
import worker, { scheduled } from '../cloudflare-deploy/src/index.js';
import { createD1Store } from '../cloudflare-deploy/src/d1Store.js';
import { adminTokenHash } from '../cloudflare-deploy/src/_shared/admin.js';
import { buildRtcTokenWithUid } from '../cloudflare-deploy/src/_shared/agoraToken.js';
import { tokenHash } from '../cloudflare-deploy/src/_shared/auth.js';
import {
  createRoom, hasExpiredIdleRooms, joinGame, purgeExpiredIdleRooms, refreshPresence, ROOM_IDLE_DELETE_MS,
} from '../cloudflare-deploy/src/_shared/roomManager.js';
import { createBlankState } from '../cloudflare-deploy/src/_shared/seed.js';
import { mutateState, readLatestState } from '../cloudflare-deploy/src/_shared/storage.js';

const now = 1796950000000;
const threeModes = ['push_stone', 'zhajinhua', 'niuniu'];
const stateKey = 'state/000000000001.json';
const users = Array.from({ length: 4 }, (_, n) => ({ id: n + 1, username: '玩家' + (n + 1), balance: 1000 }));
const playerToken = (id: number) => 'fixture-session-' + id;
const adminToken = randomBytes(32).toString('base64url');

async function fixture(t: TestContext, initial = createBlankState(), options: { pointer?: boolean } = {}) {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(readFileSync(new URL('../cloudflare-deploy/schema.sql', import.meta.url), 'utf8'));
  let writes = 0;
  const DB = { prepare(sql: string) {
    const statement = sqlite.prepare(sql);
    return { bind(...params: unknown[]) {
      return {
        async first() { return statement.get(...params) ?? null; },
        async all() { return { results: statement.all(...params) }; },
        async run() { writes++; return { meta: statement.run(...params) }; },
      };
    } };
  } };
  const store = createD1Store(DB);
  await store.setJSON(stateKey, initial);
  if (options.pointer !== false) await store.setJSON('state/latest.json', { key: stateKey, version: 1 });
  for (const user of initial.users) {
    await store.setJSON(`sessions/${tokenHash(playerToken(user.id))}.json`, { userId: user.id, expiresAt: now + 2_000_000 });
  }
  await store.setJSON(`admin-sessions/${adminTokenHash(adminToken)}.json`, { role: 'admin', expiresAt: now + 2_000_000 });
  const env = { DB, AGORA_APP_ID: 'a'.repeat(32), AGORA_APP_CERTIFICATE: randomBytes(16).toString('hex') };
  return {
    env, store, writes: () => writes,
    call(path: string, input?: object, authToken?: string, environment = env) {
      return worker.fetch(new Request('https://worker.test/api' + path, {
        method: input ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', ...(authToken ? { Authorization: 'Bearer ' + authToken } : {}) },
        body: input && JSON.stringify(input),
      }), environment, {});
    },
  };
}

function inflate(token: string) {
  assert.match(token, /^007[A-Za-z0-9+/]+=*$/);
  return inflateSync(Buffer.from(token.slice(3), 'base64'));
}

function parseRtc(token: string) {
  const bytes = inflate(token);
  let offset = 0;
  function u16() { const value = bytes.readUInt16LE(offset); offset += 2; return value; }
  function u32() { const value = bytes.readUInt32LE(offset); offset += 4; return value; }
  function field() { const size = u16(); const value = bytes.subarray(offset, offset + size); offset += size; return value; }
  assert.equal(field().length, 32);
  const appId = field().toString();
  const issueTs = u32();
  const tokenExpire = u32();
  u32(); // Salt.
  assert.equal(u16(), 1, 'one service');
  assert.equal(u16(), 1, 'RTC service');
  const privileges = Array.from({ length: u16() }, () => [u16(), u32()]);
  const channel = field().toString();
  const uid = Number(field().toString());
  assert.equal(offset, bytes.length);
  return { appId, issueTs, tokenExpire, privileges, channel, uid };
}

it('Agora AccessToken2 与官方 agora-token@2.0.3 的两组完整二进制输出逐字节一致', async () => {
  // Generated with the official AccessToken2 and ServiceRtc classes, using a fixed clock and salt.
  const vectors = [
    { channelName: 'xk-room-2', uid: 42, role: 'publisher', expected: '007eJxTYGA/tONetdcJ0TNthfu+296dUTFp6qE1hf52Eo8NPDMzMo8qMCQSAB/cpbMVZBgYNtZbsjIyMDKwMDAygPhMYJIZTLKASU6Gimzdovz8XF0jJgYTIwCPziUO' },
    { channelName: 'xk-room-99', uid: 17, role: 'subscriber', expected: '007eJxTYHg1YcsbaTsGuV8nXWsmuU3YVPHzwFyTTt4Pbuvq/nWZ8VxTYEgkAD64S2cryDAwbKy3ZGVkgEAQn4uhIlu3KD8/V9fSkonB0BwAV8YksQ==' },
  ];
  for (const { expected, ...input } of vectors) {
    const token = await buildRtcTokenWithUid({
      ...input, appId: 'a'.repeat(32), appCertificate: 'b'.repeat(32),
      issueTs: now / 1000, salt: 87654321, privilegeExpireSeconds: 7200, tokenExpireSeconds: 7200,
    });
    assert.deepEqual(inflate(token), inflate(expected));
    assert.deepEqual(Buffer.from(token.slice(3), 'base64'), Buffer.from(expected.slice(3), 'base64'));
    assert.equal(token, expected);
  }
});

it('Cloudflare 语音只给当前房间成员签发，绑定 UID、频道、角色与两小时有效期', async t => {
  t.mock.method(Date, 'now', () => now);
  const state = createBlankState();
  state.users = users;
  const push = createRoom(state, users[0], undefined, now);
  const niuniu = createRoom(state, users[1], undefined, now, { gameType: 'niuniu' });
  const zhajinhua = createRoom(state, users[2], undefined, now, { gameType: 'zhajinhua' });
  joinGame(state, users[0], now, niuniu.roomId, 'spectator');
  joinGame(state, users[0], now, zhajinhua.roomId);
  const { call, env, store, writes } = await fixture(t, state);
  const request = (id: string, viewer?: number, bindings = env) =>
    call('/voice/token', { roomId: id }, viewer === undefined ? undefined : playerToken(viewer), bindings);
  const before = writes();
  assert.equal((await request(push.roomId)).status, 401);
  assert.equal((await request(push.roomId, 4)).status, 403);
  assert.equal((await request('missing-room', 1)).status, 404);
  for (const bindings of [{ ...env, AGORA_APP_CERTIFICATE: '' }, { ...env, AGORA_APP_ID: '' }]) {
    const response = await request(push.roomId, 1, bindings);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: '房内语音服务尚未配置' });
  }
  const tokens = [];
  for (const [room, canSpeak] of [[push, true], [niuniu, false], [zhajinhua, true]] as const) {
    const response = await request(room.roomId, 1);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Cache-Control') ?? '', /no-store/);
    const { token, ...metadata } = await response.json();
    tokens.push(token);
    assert.deepEqual(metadata, {
      appId: env.AGORA_APP_ID, channel: 'xk-' + room.roomId, uid: 1,
      role: canSpeak ? 'publisher' : 'subscriber', canSpeak, expiresAt: now + 7_200_000,
    });
    assert.deepEqual(parseRtc(token), {
      appId: metadata.appId, channel: metadata.channel, uid: 1, issueTs: now / 1000, tokenExpire: 7200,
      privileges: (canSpeak ? [1, 2, 3, 4] : [1]).map(id => [id, 7200]),
    });
  }
  assert.equal(new Set(tokens).size, 3);
  assert.equal(writes(), before);
  await mutateState(next => {
    next.rooms[zhajinhua.roomId].players[1].left = true;
    next.rooms[niuniu.roomId].phase = 'dissolved';
  }, store);
  assert.equal((await request(zhajinhua.roomId, 1)).status, 403);
  assert.equal((await request(niuniu.roomId, 1)).status, 404);
});

it('Cloudflare Cron 满 30 分钟才清理，未到期和遗失指针时保持零写盘', async t => {
  const state = createBlankState();
  state.users = users;
  const rooms = threeModes.map((gameType, n) => createRoom(state, users[n], undefined, now, { gameType }));
  for (const [index, room] of rooms.entries()) {
    assert.equal(room.lastOnlineAt, room.createdAt);
    if (index < 2) room.players[room.ownerId].connected = false;
  }
  rooms[0].phase = 'settled';
  rooms[1].phase = 'betting_turn';
  joinGame(state, users[3], now + ROOM_IDLE_DELETE_MS - 1000, rooms[2].roomId, 'spectator');
  rooms[2].players[rooms[2].ownerId].connected = false;
  rooms[2].lastOnlineAt = now; // Even an old room survives while its spectator is online.
  state.game = rooms[0];
  const { env, store, writes } = await fixture(t, state, { pointer: false });
  const before = writes();
  await scheduled({ scheduledTime: now + ROOM_IDLE_DELETE_MS - 1000 }, env, {});
  assert.equal(writes(), before);
  assert.equal(await store.get('state/latest.json'), null);
  await worker.scheduled({ scheduledTime: now + ROOM_IDLE_DELETE_MS }, env, {});
  assert.ok(writes() > before);
  const updated = (await readLatestState(store, { readOnly: true })).state;
  assert.deepEqual(Object.keys(updated.rooms), [rooms[2].roomId]);
  assert.equal(updated.game, null);
});

it('Cloudflare 两个列表都惰性清理，兼容旧成员时间并为在线房刷新时间', async t => {
  const due = now + ROOM_IDLE_DELETE_MS;
  t.mock.method(Date, 'now', () => due);
  for (const [path, token] of [['/rooms', playerToken(1)], ['/admin/rooms', adminToken]]) {
    const state = createBlankState();
    state.users = users;
    const expired = createRoom(state, users[0], undefined, now, { gameType: 'niuniu' });
    delete expired.lastOnlineAt;
    expired.phase = 'grab_banker';
    const empty = createRoom(state, users[1], undefined, now);
    empty.players = {};
    delete empty.lastOnlineAt;
    const stillOnline = createRoom(state, users[2], undefined, now - ROOM_IDLE_DELETE_MS);
    refreshPresence(state, users[2].id, due - 15_000, stillOnline.roomId);
    const { call, store } = await fixture(t, state);
    assert.equal(hasExpiredIdleRooms(state, due - 1000), false);
    assert.equal(hasExpiredIdleRooms(state, due), true);
    assert.equal(state.rooms[expired.roomId], expired, 'preflight is read-only');
    const response = await call(path, undefined, token);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).rooms.map(room => room.id ?? room.roomId), [stillOnline.roomId]);
    const updated = (await readLatestState(store, { readOnly: true })).state;
    assert.deepEqual(Object.keys(updated.rooms), [stillOnline.roomId]);
    assert.equal(updated.rooms[stillOnline.roomId].lastOnlineAt, due);
    assert.equal((await call(`/game/state?roomId=${expired.roomId}`, undefined, playerToken(1))).status, 404);
    assert.deepEqual(purgeExpiredIdleRooms(updated, due), []);
  }
});

it('Cloudflare 注册校验确认密码并允许恰好 30 人', async t => {
  const { call } = await fixture(t);
  const register = (id: number, confirmPassword?: unknown) => call('/auth/register', {
    name: '注册玩家' + id, password: 'fixture-password', confirmPassword, inviteCode: '520saima',
  });
  const mismatch = await register(1, 'different-password');
  assert.equal(mismatch.status, 400);
  assert.deepEqual(await mismatch.json(), { error: '两次输入的密码不一致' });
  for (let id = 1; id <= 30; id++) {
    const created = await register(id, id === 1 ? undefined : 'fixture-password');
    assert.equal(created.status, 201);
  }
  const denied = await register(31, 'fixture-password');
  assert.equal(denied.status, 400);
  assert.deepEqual(await denied.json(), { error: '账号人数已达上限（30 人）' });
});
