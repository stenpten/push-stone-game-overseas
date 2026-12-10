import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hashPassword, tokenHash, verifyPassword } from '../cloud-deploy-release-v32-admin/cloud-functions/_shared/auth.js';
import { applyAction, createRoom, joinGame } from '../cloud-deploy-release-v32-admin/cloud-functions/_shared/roomManager.js';
import { createBlankState } from '../cloud-deploy-release-v32-admin/cloud-functions/_shared/seed.js';
import { dataStore, mutateState, readLatestState } from '../cloud-deploy-release-v32-admin/cloud-functions/_shared/storage.js';
import { onRequest } from '../cloud-deploy-release-v32-admin/cloud-functions/api/[[default]].js';

type Stored = Record<string, any>;
const clone = structuredClone;
const latest = 'state/latest.json';

class MockStore {
  values: Stored;
  calls = { get: 0, list: 0, setJSON: 0, delete: 0 };
  gets: string[] = [];
  beforeGet?: (key: string) => void;
  beforeSet?: (key: string, value: any, options?: any, store?: MockStore) => void;
  trace?: (operation: string) => Promise<void>;

  constructor(values: Stored = {}) {
    this.values = clone(values);
  }

  async get(key: string) {
    this.calls.get += 1;
    this.gets.push(key);
    await this.trace?.(`get ${key}`);
    this.beforeGet?.(key);
    return this.values[key] === undefined ? null : clone(this.values[key]);
  }

  async list({ prefix = '' } = {}) {
    this.calls.list += 1;
    return { blobs: Object.keys(this.values).filter((key) => key.startsWith(prefix)).map((key) => ({ key, etag: key })), directories: [] };
  }

  async setJSON(key: string, value: any, options?: { onlyIfNew?: boolean }) {
    this.calls.setJSON += 1;
    await this.trace?.(`set ${key}`);
    this.beforeSet?.(key, value, options, this);
    if (options?.onlyIfNew && this.values[key] !== undefined) throw Object.assign(new Error('Precondition failed'), { code: 'PRECONDITION_FAILED' });
    this.values[key] = clone(value);
  }

  async delete(key: string) {
    this.calls.delete += 1;
    delete this.values[key];
  }
}

const key = (version: number) => `state/${String(version).padStart(12, '0')}.json`;
const state = (version: number) => ({ version, users: [], rooms: {}, ledger: [], processedRequests: {} });
const sessionKey = (token: string) => `sessions/${tokenHash(token)}.json`;

function traceBlobRounds(store: MockStore) {
  const rounds: string[][] = [];
  let pending: Promise<void> | undefined;
  store.trace = operation => {
    if (!pending) {
      rounds.push([]);
      pending = new Promise(resolve => setImmediate(() => { pending = undefined; resolve(); }));
    }
    rounds.at(-1)!.push(operation);
    return pending;
  };
  return rounds;
}

function roomFixture(gameType = 'niuniu', now = Date.now()) {
  const root = createBlankState();
  const owner = { id: 1, username: '房主', balance: 1000 };
  const guest = { id: 2, username: '玩家', balance: 1000 };
  root.users.push(owner, guest);
  const room = createRoom(root, owner, '性能回归房', now, { gameType });
  return { root, room, owner, guest };
}

function fixtureStore(root: Stored, now = Date.now()) {
  return new MockStore({
    [latest]: { key: key(1), version: 1 }, [key(1)]: root,
    [sessionKey('valid')]: { userId: 1, expiresAt: now + 60_000 },
  });
}

function request(store: MockStore, path: string, token = 'valid', body?: object) {
  return onRequest({ store, request: new Request(`https://worker.test/api${path}`, {
    method: body ? 'POST' : 'GET', headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: body ? JSON.stringify(body) : undefined,
  }) });
}

describe('云端 Blob 状态指针恢复与复用', () => {
  it('latest 指针有效时沿不可变版本向前读取且不调用 list', async () => {
    const store = new MockStore({
      'state/latest.json': { key: key(2), version: 2 },
      [key(2)]: state(2),
      [key(3)]: state(3),
    });
    const current = await readLatestState(store as any);
    assert.equal(current.version, 3);
    assert.equal(store.calls.list, 0);
    assert.deepEqual(store.values['state/latest.json'], { key: key(3), version: 3, commitId: undefined });
  });

  it('latest 缺失时仅恢复路径扫描最高版本并重建指针', async () => {
    const store = new MockStore({ [key(1)]: state(1), [key(4)]: state(4), 'sessions/ignored.json': {} });
    const current = await readLatestState(store as any);
    assert.equal(current.version, 4);
    assert.equal(store.calls.list, 1);
    assert.deepEqual(store.values['state/latest.json'], { key: key(4), version: 4, commitId: undefined });
  });

  it('只读路径能跨越多个待修复版本，且无需写回指针', async () => {
    const store = fixtureStore(state(1));
    for (let version = 2; version <= 12; version++) store.values[key(version)] = state(version);
    const current = await readLatestState(store, { readOnly: true });
    assert.equal(current.version, 12);
    assert.equal(store.calls.list, 1);
    assert.equal(store.calls.setJSON, 0);
  });

  it('mutateState 复用 initialCurrent，不额外读取 latest 或 list', async () => {
    const initial = { key: key(7), version: 7, state: state(7) };
    const store = new MockStore({ [key(7)]: state(7), 'state/latest.json': { key: key(7), version: 7 } });
    const result = await mutateState((next: any) => { next.changed = true; }, store as any, initial);
    assert.equal(result.version, 8);
    assert.equal(result.state.changed, true);
    assert.equal(store.calls.list, 0);
    // one latest read is only for monotonic pointer publication, not initial-state discovery
    assert.equal(store.values[key(8)].changed, true);
  });

  it('发布旧版本指针前发现新版本时不会覆盖新版本', async () => {
    const store = new MockStore({
      'state/latest.json': { key: key(4), version: 4 },
      [key(4)]: state(4),
    });
    let injected = false;
    store.beforeSet = (target, _value, options, targetStore) => {
      if (!injected && target === key(5) && options?.onlyIfNew) {
        injected = true;
        targetStore!.values[key(6)] = { ...state(6), commitId: 'newer-writer' };
      }
    };
    const result = await mutateState((next: any) => { next.changed = true; }, store as any);
    assert.equal(result.version, 5);
    assert.equal(store.values['state/latest.json'].version, 6);
    assert.equal(store.values['state/latest.json'].key, key(6));
  });

  it('不可变快照按 store 隔离，后续版本仍会探测，返回值改动不会污染缓存', async () => {
    const initial = { ...state(1), users: [{ username: '原始用户' }] };
    const store = fixtureStore(initial);
    const rounds = traceBlobRounds(store);
    const first = await readLatestState(store);
    assert.deepEqual(rounds.splice(0), [[`get ${latest}`], [`get ${key(1)}`, `get ${key(2)}`]]);
    first.state.users[0].username = '被调用方修改';

    const second = await readLatestState(store);
    assert.equal(second.state.users[0].username, '原始用户');
    assert.deepEqual(rounds.splice(0), [[`get ${latest}`], [`get ${key(2)}`]]);
    const readonly = await readLatestState(store, { readOnly: true });
    assert.ok(Object.isFrozen(readonly.state.users[0]));
    assert.throws(() => { readonly.state.users[0].username = '篡改快照'; }, TypeError);
    assert.equal(store.gets.filter(target => target === key(1)).length, 1);
    const other = fixtureStore({ ...initial, users: [{ username: '其他 store' }] });
    assert.equal((await readLatestState(other)).state.users[0].username, '其他 store');

    store.values[key(2)] = { ...initial, commitId: 'external-writer' };
    assert.equal((await readLatestState(store)).state.commitId, 'external-writer');
    assert.equal(store.values[latest].version, 2);
  });

  it('两次并发提交均保留，指针 commitId 与胜出的版本一致', async () => {
    const store = fixtureStore({ ...state(1), count: 0 });
    const initial = await readLatestState(store);
    const results = await Promise.all([
      mutateState(next => { next.count += 1; }, store, initial),
      mutateState(next => { next.count += 1; }, store, initial),
    ]);
    assert.deepEqual(results.map(result => result.version).sort(), [2, 3]);
    const saved = await readLatestState(store);
    assert.equal(saved.state.count, 2);
    assert.equal(store.values[latest].commitId, saved.state.commitId);
  });

  it('指针发布失败后仍确认已写入的 commit，读取可恢复且不会再次执行变更', async t => {
    const store = fixtureStore({ ...state(1), count: 0 });
    const initial = await readLatestState(store);
    t.mock.method(console, 'error', () => {});
    store.beforeSet = target => { if (target === latest) throw new Error('pointer write failed'); };
    const result = await mutateState(next => { next.count += 1; }, store, initial);
    assert.equal(result.state.count, 1);
    assert.equal(result.state.commitId, store.values[key(2)].commitId);
    assert.equal(store.values[key(3)], undefined);
    store.beforeSet = undefined;
    assert.equal((await readLatestState(store)).version, 2);
    assert.equal(store.values[latest].commitId, result.state.commitId);
  });
});

describe('云端轮询与鉴权的 Blob 开销', () => {
  it('三种玩法无变化轮询零写盘、零全量克隆，即使 latest 滞后一版', async t => {
    const start = Date.now();
    t.mock.method(Date, 'now', () => start + 24_000);
    for (const type of ['push_stone', 'niuniu', 'zhajinhua']) {
      const { root, room } = roomFixture(type, start);
      const store = fixtureStore(root, start);
      const rounds = traceBlobRounds(store);
      const cloneSpy = t.mock.method(globalThis, 'structuredClone', clone);
      const path = `/game/state?roomId=${room.roomId}`;
      const first = await request(store, path);
      assert.equal(first.status, 200);
      assert.equal((await first.json()).state.players[0].online, true);
      assert.deepEqual(rounds.splice(0), [
        [`get ${sessionKey('valid')}`, `get ${latest}`], [`get ${key(1)}`, `get ${key(2)}`],
      ]);
      const warm = await request(store, path);
      assert.equal(warm.status, 200);
      assert.deepEqual(rounds.splice(0), [[`get ${sessionKey('valid')}`, `get ${latest}`], [`get ${key(2)}`]]);

      store.values[key(2)] = { ...root, commitId: 'other-writer' };
      assert.equal((await request(store, path)).status, 200);
      assert.equal(cloneSpy.mock.callCount(), 0, type);
      cloneSpy.mock.restore();
      assert.equal(store.calls.setJSON, 0, type);
      assert.equal(store.values[latest].version, 1);
    }
  });

  it('旧版单房快照也能直接生成玩家视图', async t => {
    const { root, room } = roomFixture('push_stone');
    root.game = { ...room, roomId: undefined, config: undefined, gameType: undefined, maxPlayers: undefined };
    root.schemaVersion = 1;
    root.rooms = {};
    delete root.game.players[1].role;
    const store = fixtureStore(root);
    const cloneSpy = t.mock.method(globalThis, 'structuredClone', clone);
    const response = await request(store, '/game/state');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).state.players[0].role, 'banker');
    assert.equal(cloneSpy.mock.callCount(), 0);
    assert.equal(store.calls.setJSON, 0);
  });

  it('轮询继续落盘心跳、45 秒离线和候补入座', async t => {
    const start = Date.now();
    let now = start + 24_999;
    t.mock.method(Date, 'now', () => now);
    const { root, room, guest } = roomFixture('niuniu', start);
    joinGame(root, guest, start, room.roomId, 'spectator');
    const store = fixtureStore(root, start);
    const path = `/game/state?roomId=${room.roomId}`;
    assert.equal((await request(store, path)).status, 200);
    assert.equal(store.calls.setJSON, 0);

    now = start + 29_000;
    assert.equal((await request(store, path)).status, 200);
    assert.equal(store.values[key(2)].rooms[room.roomId].players[1].lastSeen, now);

    now = start + 44_999;
    const before = await (await request(store, path)).json();
    assert.equal(before.state.players[1].online, true);
    assert.equal(store.calls.setJSON, 2);
    now += 1;
    const after = await (await request(store, path)).json();
    assert.equal(after.state.players[1].online, false);
    assert.equal(store.values[key(3)].rooms[room.roomId].players[2].connected, false);

    await mutateState(next => { next.rooms[room.roomId].players[2].pendingSeat = true; }, store);
    const seated = await (await request(store, path)).json();
    assert.equal(seated.state.players[1].role, 'player');
    assert.equal(store.values[key(5)].rooms[room.roomId].players[2].pendingSeat, undefined);
  });

  it('轮询按 15 秒牛牛、30 秒炸金花的精确截止时间推进', async t => {
    const start = Date.now();
    let now = start;
    t.mock.method(Date, 'now', () => now);
    for (const [type, duration, phase] of [['niuniu', 15_000, 'player_bet'], ['zhajinhua', 30_000, 'settled']] as const) {
      const { root, room, owner, guest } = roomFixture(type, start);
      joinGame(root, guest, start, room.roomId);
      applyAction(root, owner, { type: 'PLAYER_READY' }, start, room.roomId);
      applyAction(root, guest, { type: 'PLAYER_READY' }, start, room.roomId);
      const store = fixtureStore(root, start);
      const path = `/game/state?roomId=${room.roomId}`;
      now = start + duration - 1;
      assert.equal((await (await request(store, path)).json()).state.remainingMs, 1);
      // Zhajinhua may save a heartbeat here, but must not progress the hand early.
      const version = store.values[latest].version;
      now += 1;
      assert.equal((await (await request(store, path)).json()).state.phase, phase);
      assert.equal(store.values[latest].version, version + 1);
    }
  });

  it('成功动作最多六个串行 Blob 阶段，并保留提交校验和指针修复', async () => {
    const { root, room } = roomFixture('push_stone');
    const store = fixtureStore(root);
    const rounds = traceBlobRounds(store);
    const result = await request(store, '/game/action', 'valid', { roomId: room.roomId, type: 'START_GAME', requestId: 'start' });
    assert.equal(result.status, 200);
    assert.deepEqual(rounds, [
      [`get ${sessionKey('valid')}`, `get ${latest}`],
      [`get ${key(1)}`, `get ${key(2)}`],
      [`set ${key(2)}`],
      [`get ${key(2)}`, `get ${latest}`],
      [`set ${latest}`],
      [`get ${key(3)}`],
    ]);
    assert.equal(store.values[latest].commitId, store.values[key(2)].commitId);
  });

  it('并行鉴权仍拒绝缺失、过期、异常或用户已删除的会话', async t => {
    const now = Date.now();
    const { root } = roomFixture();
    const store = fixtureStore(root);
    const rounds = traceBlobRounds(store);
    const response = await request(store, '/auth/me');
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).user, { id: '1', name: '房主', beans: 1000 });
    assert.deepEqual(rounds[0], [`get ${sessionKey('valid')}`, `get ${latest}`]);
    store.values[sessionKey('expired')] = { userId: 1, expiresAt: now };
    store.values[sessionKey('malformed')] = { userId: 1 };
    store.values[sessionKey('removed-user')] = { userId: 999, expiresAt: now + 60_000 };
    for (const token of ['', 'unknown', 'expired', 'malformed', 'removed-user']) {
      assert.equal((await request(store, '/auth/me', token)).status, 401, token);
    }
    assert.equal(store.calls.delete, 2);
    assert.equal(store.calls.setJSON, 0);

    const failing = fixtureStore(root);
    failing.beforeGet = target => { if (target === latest) throw new Error('state read failed'); };
    assert.equal((await request(failing, '/auth/me', 'unknown')).status, 401);
    const empty = new MockStore();
    assert.equal((await request(empty, '/auth/me', 'unknown')).status, 401);
    assert.equal(empty.calls.setJSON, 0);

    t.mock.method(console, 'error', () => {});
    t.mock.method(store, 'delete', async () => { throw new Error('session cleanup failed'); });
    store.values[sessionKey('expired')] = { userId: 1, expiresAt: now };
    assert.equal((await request(store, '/auth/me', 'expired')).status, 401);
  });

  it('异步登录兼容原有密码哈希，仅在缺失旧明文记录时提交状态', async () => {
    const password = 'sample-room-password';
    const { root, owner } = roomFixture();
    const hash = hashPassword(password);
    assert.equal(verifyPassword(password, hash), true);
    Object.assign(owner, { password_hash: hash, password_plain: password });
    const store = fixtureStore(root);
    const credentials = { username: owner.username, password };
    assert.equal((await request(store, '/auth/login', '', credentials)).status, 200);
    assert.equal(store.calls.setJSON, 1);
    assert.equal(store.values[latest].version, 1);
    assert.equal((await request(store, '/auth/login', '', { ...credentials, password: 'incorrect' })).status, 401);

    const legacy = fixtureStore(root);
    delete legacy.values[key(1)].users[0].password_plain;
    assert.equal((await request(legacy, '/auth/login', '', credentials)).status, 200);
    assert.equal(legacy.values[key(2)].users[0].password_plain, password);
  });
});

it('默认 store 合并首次凭证获取、热请求复用，失效后只重建一次再重试', async t => {
  const originalCredential = process.env.PAGES_BLOB_DEPLOY_CREDENTIAL;
  process.env.PAGES_BLOB_DEPLOY_CREDENTIAL = 'fixture-deploy-credential';
  t.after(() => {
    if (originalCredential === undefined) delete process.env.PAGES_BLOB_DEPLOY_CREDENTIAL;
    else process.env.PAGES_BLOB_DEPLOY_CREDENTIAL = originalCredential;
  });
  let stsCalls = 0;
  let rejectCredentials = false;
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(String(input));
    if (url.hostname === 'blob-sts.edgeone.site') {
      stsCalls += 1;
      return Response.json({
        tmpSecretId: 'fixture-id', tmpSecretKey: 'fixture-secret', sessionToken: `credential-${stsCalls}`,
        expiredTime: Math.floor(Date.now() / 1000) + 3600, appId: 'fixture', zoneId: 'zone', resourcePrefix: 'fixture/zone/*',
      });
    }
    assert.equal(url.hostname, 'fixture-zone.blob-nocache.edgeone.site');
    if (rejectCredentials && stsCalls === 1) return new Response('<Code>ExpiredToken</Code>', { status: 403 });
    return Response.json({ ok: true });
  });
  const shared = dataStore();
  assert.equal(dataStore(), shared);
  const injected = new MockStore();
  assert.equal(dataStore(injected), injected);
  await Promise.all([shared.get('first'), shared.get('second')]);
  assert.equal(stsCalls, 1);
  await shared.get('warm');
  assert.equal(stsCalls, 1);
  rejectCredentials = true;
  await Promise.all([shared.get('expired-first'), shared.get('expired-second')]);
  assert.equal(stsCalls, 2);
  assert.equal(dataStore(), shared);
});
