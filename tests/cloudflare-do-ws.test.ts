import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { it, type TestContext } from 'node:test';
import Database from 'better-sqlite3';
import worker, { RoomDurableObject, scheduled } from '../cloudflare-deploy/src/index.js';
import { createBlankState } from '../cloudflare-deploy/src/_shared/seed.js';
import { tokenHash, hashPasswordAsync } from '../cloudflare-deploy/src/_shared/auth.js';
import { createRoom, joinGame, applyAction, pruneRoundHistory, ROOM_IDLE_DELETE_MS } from '../cloudflare-deploy/src/_shared/roomManager.js';
import { schema, ensureMigratedFromKv, archiveLedger } from '../cloudflare-deploy/src/d1Repo.js';

class Storage {
  data = new Map<string, any>();
  alarm: number | null = null;
  async get(key: string) { return structuredClone(this.data.get(key)); }
  async put(key: string, value: unknown) { this.data.set(key, structuredClone(value)); }
  async list({ prefix }: {prefix:string}) { return new Map([...this.data].filter(([k]) => k.startsWith(prefix))); }
  async delete(key: string) { this.data.delete(key); }
  async deleteAll() { this.data.clear(); }
  async setAlarm(t: number) { this.alarm = t; }
  async deleteAlarm() { this.alarm = null; }
}

class Socket {
  readyState = 1;
  frames: any[] = [];
  data: any;
  send(text: string) { this.frames.push(JSON.parse(text)); }
  serializeAttachment(data: any) { this.data = structuredClone(data); }
  deserializeAttachment() { return structuredClone(this.data); }
  close() { this.readyState = 3; }
  get last() { return this.frames.at(-1); }
}

function fixture(t: TestContext) {
  let now = 1800000000000;
  t.mock.method(Date, 'now', () => now);
  const database = new Database(':memory:');
  t.after(() => database.close());
  let writes = 0;
  const DB = {
    prepare(query: string) {
      return { bind(...params: any[]) {
        const execute = () => {
          const statement = database.prepare(query);
          if (!statement.readonly) writes++;
          if (statement.reader) return { results: statement.all(...params) };
          return { meta: statement.run(...params) };
        };
        return { execute, async run() { return execute(); }, async all() { return execute(); },
          async first() { return execute().results?.[0] ?? null; } };
      } };
    },
    async batch(items: any[]) {
      try { return database.transaction(() => items.map(item => item.execute()))(); }
      catch (e) { throw new Error(String(e)); }
    },
  };
  const NativeResponse = globalThis.Response;
  Object.assign(globalThis, {
    WebSocketPair: class { 0 = {}; 1 = new Socket(); },
    Response: class extends NativeResponse {
      constructor(body: any, init: any) {
        super(body, init?.status === 101 ? {status: 200} : init);
        if (init?.status === 101) Object.defineProperty(this, 'status', {value: 101});
      }
    },
  });
  t.after(() => { globalThis.Response = NativeResponse; Reflect.deleteProperty(globalThis, 'WebSocketPair'); });
  const contexts = new Map<string, any>();
  const pending: Promise<void>[] = [];
  const env = {
    DB, INVITE_CODE: 'fixture', ADMIN_USERNAME: 'admin', ADMIN_PASSWORD_HASH: '',
    AGORA_APP_ID: randomBytes(16).toString('hex'), AGORA_APP_CERTIFICATE: randomBytes(16).toString('hex'),
    ROOMS: {
      idFromName: (id: string) => id,
      get(id: string, options: any) {
        assert.equal(options.locationHint, 'apac');
        if (!contexts.has(id)) {
          const sockets: Socket[] = [];
          const ctx = {
            storage: new Storage(), sockets, acceptWebSocket: (ws: Socket) => sockets.push(ws),
            getWebSockets: () => sockets.filter(ws => ws.readyState === 1),
            waitUntil: (task: Promise<void>) => pending.push(task),
          };
          contexts.set(id, { ctx, object: new RoomDurableObject(ctx, env) });
        }
        return contexts.get(id).object;
      },
    },
  };
  const tokens = Array.from({ length: 12 }, () => randomBytes(32).toString('base64url'));
  const users = tokens.slice(1).map((_, i) => ({ id: i + 1, username: '用户' + (i + 1), password_hash: randomUUID(),
    password_plain: randomUUID(), balance: 981 + i, created_at: new Date(now - 5000).toISOString() }));
  const row = (query: string, ...args: any[]) => database.prepare(query).get(...args) as any;
  function seed(pointer = true, setup?: (root:any) => void) {
    database.exec('CREATE TABLE kv_store(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL)');
    const put = (key: string, data: any) => database.prepare('INSERT INTO kv_store VALUES(?,?,?)').run(key, JSON.stringify(data), now);
    const root = { ...createBlankState('oldInvite'), users, nextUserId: 21, nextGameId: 31, nextRoomId: 41 };
    setup?.(root);
    put('state/000000000001.json', createBlankState());
    const key = 'state/000000000005.json';
    put(key, root);
    if (pointer) put('state/latest.json', { version: 5, key });
    tokens.forEach((token, idx) => put((idx ? 'sessions/' : 'admin-sessions/') + tokenHash(token) + '.json',
      { userId: idx, role: idx ? 'player' : 'admin', expiresAt: now + 9000000, createdAt: now - 123 }));
    put('sessions/expired.json', { userId: 1, expiresAt: now });
    return root;
  }
  async function call(path: string, id = 1, body?: any, status = 200, method = body ? 'POST' : 'GET', headers?: any) {
    const res = await worker.fetch(new Request('https://example.test/api' + path, {
      method, headers: headers ?? { Authorization: 'Bearer ' + tokens[id] }, body: body && JSON.stringify(body),
    }), env, {});
    const data = res.status === 101 ? {} : await res.json() as any;
    assert.equal(res.status, status, path + ' ' + (data.error ?? res.status));
    return data;
  }
  const flush = async () => { while (pending.length) await Promise.all(pending.splice(0)); };
  async function create(mode: string, count = 2, config?: any) {
    const { room } = await call('/rooms', 1, { gameType: mode, config }, 201);
    const id = room.id;
    for (let i = 2; i <= count; i++) await call('/game/join', i, { roomId: id });
    return table(id);
  }
  function table(id: string) {
    const entry = contexts.get(id);
    const storage: Storage = entry.ctx.storage;
    return {
      id, storage, get game() { return storage.data.get('room'); },
      get object() { return entry.object; },
      async socket(i: number, cookie = false): Promise<Socket> {
        await call('/game/ws?roomId=' + id + (cookie ? '' : '&token=' + tokens[i]), i, undefined, 101, 'GET',
          { Upgrade: 'websocket', ...(cookie ? { cookie: 'push_stone_session=' + tokens[i] } : {}) });
        return entry.ctx.sockets.at(-1);
      },
      async wake() { await flush(); entry.object = new RoomDurableObject(entry.ctx, env); },
      async alarm() {
        assert.ok(storage.alarm);
        now = Math.max(storage.alarm!, now);
        await entry.object.alarm();
        await flush();
      },
      act(i: number, type: string, payload = {}, status = 200, requestId = randomUUID()) {
        return call('/game/action', i, { roomId: id, type, requestId, payload }, status);
      },
      async send(ws: Socket, actionType: string, payload = {}, requestId = randomUUID()) {
        await entry.object.webSocketMessage(ws, JSON.stringify({ type: 'action', requestId, actionType, payload }));
        return ws.frames.findLast(f => f.requestId === requestId);
      },
    };
  }
  return { DB, env, users, tokens, call, database, seed, row, flush, create, table, writes: () => writes,
    advance(ms: number) { now += ms; } };
}

it('D1 空库懒初始化、注册登录及并发建房，常规大厅读取零写入', async t => {
  const f = fixture(t);
  assert.equal(schema.trim(), readFileSync('cloudflare-deploy/schema.sql', 'utf8').trim());
  const password = randomUUID();
  const input = { username: 'User1', password, inviteCode: 'fixture' };
  f.tokens[1] = (await f.call('/auth/register', 1, input, 201)).token;
  assert.equal((await f.call('/auth/login', 1, { ...input, username: 'user1' })).user.id, '1');
  const responses = await Promise.all([1, 2].map(() => worker.fetch(new Request('https://example.test/api/rooms',
    { method: 'POST', headers: { authorization: 'Bearer ' + f.tokens[1] }, body: '{}' }), f.env, {})));
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
  await f.flush();
  const before = f.writes();
  for (let i = 0; i < 5; i++) {
    const { rooms } = await f.call('/rooms');
    assert.equal(rooms.length, 1);
    assert.equal(rooms[0].joined, true);
  }
  assert.equal(f.writes(), before);
  assert.equal(f.row('SELECT password_plain FROM users').password_plain, password);
});

for (const pointer of [true, false]) it('无损迁移并从旧快照恢复牌桌，latest ' + (pointer ? '存在' : '缺失'), async t => {
  const f = fixture(t);
  const root = f.seed(pointer, root => {
    const g = createRoom(root, f.users[0], '原有房间', Date.now());
    joinGame(root, f.users[1], Date.now(), g.roomId);
    for (const [id, type, payload] of [[1, 'START_GAME'], [1, 'SET_LIMIT', { limit: 99 }], [2, 'PLACE_BET', { gate: 'exit', amount: 20 }]] as const) {
      applyAction(root, f.users[id - 1], { type, payload }, Date.now(), g.roomId);
    }
  });
  const count = f.row('SELECT count(*) n FROM kv_store').n;
  await Promise.all([ensureMigratedFromKv(f.DB, f.env), ensureMigratedFromKv({...f.DB}, f.env)]);
  assert.deepEqual(f.database.prepare('SELECT * FROM users ORDER BY id').all(), f.users);
  assert.equal(f.row('SELECT count(*) n FROM sessions').n, f.users.length);
  assert.equal(f.row('SELECT count(*) n FROM kv_store').n, count);
  const meta = Object.fromEntries(f.database.prepare('SELECT * FROM app_meta').all().map((r:any) => [r.key, r.value]));
  assert.deepEqual(meta, { invite_code: root.inviteCode, next_user_id: '21', next_room_id: '42', next_game_id: '32', migrated_from_kv_v1: '1' });
  const admin = await f.call('/admin/users', 0);
  assert.equal(admin.users[0].password_plain, f.users[0]!.password_plain);
  assert.equal(admin.users[0].password, f.users[0]!.password_plain);
  assert.equal((await f.call('/rooms')).rooms[0].id, 'room-41');
  const result = await f.call('/game/state?roomId=room-41', 2);
  assert.equal(result.state.accepted, 20);
  const table = f.table('room-41');
  assert.doesNotMatch(JSON.stringify(table.game), /password|token_hash|ledger/);
  assert.equal(f.row('SELECT amount FROM settlement_ledger').amount, -20);
  await f.call('/admin/rooms/room-41', 0, undefined, 200, 'DELETE');
  await f.call('/game/state?roomId=room-41', 2, undefined, 404);
  assert.equal(table.storage.data.size, 0);
});

it('十人 WS 并发准备、抢庄、休眠恢复、独立视图、幂等及错误纠偏', async t => {
  const f = fixture(t);
  f.seed();
  const table = await f.create('niuniu', 10);
  const sockets = await Promise.all(Array.from({length:10}, (_,i) => table.socket(i + 1, i === 0)));
  sockets.forEach((ws, i) => {
    assert.equal(ws.frames[0].type, 'state');
    assert.equal(ws.frames[0].state.selfId, String(i + 1));
  });
  await table.wake();
  const ready = await Promise.all(sockets.map(ws => table.send(ws, 'PLAYER_READY')));
  assert.equal(new Set(ready.map(r => r.roomVersion)).size, 10);
  assert.ok(ready.every(r => r.ok && r.type === 'ack' && r.serverNow === Date.now()));
  assert.equal(table.game.phase, 'grab_banker');
  const bad = await table.send(sockets[0]!, 'NN_GRAB_BANKER', { multiplier: 9 });
  assert.equal(bad.status, 400);
  assert.equal(bad.ok, false);
  assert.equal(bad.state.phase, 'grab_banker');
  const grabs = await Promise.all(sockets.map(ws => table.send(ws, 'NN_GRAB_BANKER', { multiplier: 1 })));
  assert.ok(grabs.every(r => r.ok));
  const retry = await table.send(sockets[9]!, 'NN_GRAB_BANKER', { multiplier: 1 }, grabs[9].requestId);
  assert.equal(retry.roomVersion, grabs[9].roomVersion);
  assert.equal((await table.send(sockets[0]!, 'PLAYER_READY')).status, 409);
  await table.object.webSocketMessage(sockets[0], JSON.stringify({ type: 'ping', clientTs: 71 }));
  assert.deepEqual(sockets[0]!.last, { type: 'pong', clientTs: 71, serverNow: Date.now() });
  await table.alarm();
  assert.equal(table.game.phase, 'show_cards');
  sockets.forEach((ws, i) => {
    assert.equal(ws.readyState, 1);
    assert.equal(ws.last.type, 'state');
    assert.equal(ws.last.phaseDeadline, table.storage.alarm);
    ws.last.state.seats.forEach((s:any) => assert.ok(s.cards.every((card:any) =>
      s.playerId === String(i + 1) ? card.rank && card.id : card.hidden && !card.id && !card.rank)));
  });
  await table.alarm();
  assert.equal(table.game.phase, 'settled');
  assert.equal(f.row('SELECT count(*) n FROM settlement_ledger').n, 10);
});

it('牛牛局中删庄家保留冻结倍数，结算整数零和，旧会话和连接即时失效', async t => {
  const f = fixture(t);
  f.seed();
  const table = await f.create('niuniu', 3);
  const ws = await table.socket(1);
  for (const i of [1,2,3]) await table.act(i, 'PLAYER_READY');
  for (const i of [1,2,3]) await table.act(i, 'NN_GRAB_BANKER', { multiplier: i === 1 ? 4 : 0 });
  await f.call('/admin/users/1/delete', 0, {});
  assert.equal(ws.readyState, 3);
  assert.equal(table.game.lastRound.bankerId, 1);
  assert.equal(table.game.bankerId, 1);
  assert.equal(table.game.lastRound.bankerMultiplier, 4);
  await table.alarm();
  await table.alarm();
  assert.equal(table.game.phase, 'settled');
  assert.ok(table.game.lastRound.results.every((r:any) => Number.isSafeInteger(r.net)));
  assert.equal(table.game.lastRound.results.reduce((sum:number,r:any) => sum + r.net, 0), 0);
  await f.call('/auth/me', 1, undefined, 401);
  const old = await table.socket(2);
  const password = randomUUID();
  await f.call('/admin/users/2/password', 0, { password });
  assert.equal(old.readyState, 3);
  await f.call('/auth/me', 2, undefined, 401);
  assert.equal(f.row('SELECT count(*) n FROM sessions WHERE user_id=2').n, 0);
  f.tokens[2] = (await f.call('/auth/login', 2, { username: '用户2', password })).token;
  await f.call('/auth/profile', 2, { name: '新昵称' }, 200, 'PATCH');
  assert.equal(table.game.players[2].username, '新昵称');
  assert.equal((await f.call('/voice/token', 2, { roomId: table.id })).role, 'publisher');
  await f.flush();
});

it('炸金花 WS 看牌不泄露，超时自动弃牌，最后一个连接关闭后空置清理', async t => {
  const f = fixture(t);
  f.seed();
  const table = await f.create('zhajinhua');
  const a = await table.socket(1), b = await table.socket(2), c = await table.socket(2);
  await table.send(a, 'PLAYER_READY');
  await table.send(b, 'PLAYER_READY');
  await table.send(a, 'ZJH_LOOK');
  assert.equal(a.last.state.seats[0].cards.length, 3);
  assert.deepEqual(b.last.state.seats[0].cards, { hidden: true });
  assert.deepEqual(c.last.state.seats[0].cards, { hidden: true });
  await table.object.webSocketClose(c);
  assert.ok(table.game.players[2].connected);
  await table.alarm();
  assert.equal(table.game.phase, 'settled');
  await table.object.webSocketError(b);
  assert.equal(a.last.state.players[1].online, false);
  await table.object.webSocketClose(a);
  assert.equal(table.storage.alarm, Date.now() + ROOM_IDLE_DELETE_MS);
  await table.wake();
  await table.alarm();
  assert.equal(table.storage.data.size, 0);
  assert.equal(f.row('SELECT count(*) n FROM room_index').n, 0);
  assert.equal(f.row('SELECT count(*) n FROM settlement_ledger').n, 2);
});

it('推大十切牌人掉线、过期动作、唯一下注者离场后自动拆牌结算，Cron 兜底', async t => {
  const f = fixture(t);
  f.seed();
  const table = await f.create('push_stone');
  const ws = await table.socket(2);
  await table.act(1, 'START_GAME');
  await table.act(1, 'SET_LIMIT', { limit: 1000 });
  await table.act(2, 'PLACE_BET', { gate: 'heaven', amount: 100 });
  await table.act(1, 'CLOSE_BETTING');
  await table.act(2, 'CLAIM_CUT');
  assert.equal(table.storage.alarm, Date.now() + 15000);
  const expectedRank = table.game.deck[table.game.deck[0].rank - 1].rank;
  await table.object.webSocketClose(ws);
  f.advance(15000);
  const stale = await table.act(2, 'EXECUTE_CUT', { cutIndex: 1 }, 400);
  assert.equal(stale.state.phase, 'dealing');
  assert.equal(table.game.cutRank, expectedRank);
  await table.alarm();
  assert.equal(table.storage.alarm, Date.now() + 30000);
  await table.act(2, 'LEAVE_ROOM');
  await table.alarm();
  assert.equal(table.game.phase, 'settled');
  assert.ok(table.game.bets.every((b:any) => b.settled));
  const state = (await f.call('/game/state?roomId=' + table.id)).state;
  assert.equal(state.players[1].left, true);
  assert.equal(state.participantStats.reduce((s:number,r:any) => s + r.net, 0), 0);
  await f.flush();
  f.advance(ROOM_IDLE_DELETE_MS + 1);
  await scheduled({ scheduledTime: Date.now() }, f.env, {});
  assert.equal(table.storage.data.size, 0);
  assert.equal((await f.call('/rooms')).rooms.length, 0);
});

it('1000 局炸金花热状态有界，动作裁剪后编号递增，归档无重复', async t => {
  const f = fixture(t);
  f.seed();
  const table = await f.create('zhajinhua', 2, { maxSingleBet: 7 });
  const a = await table.socket(1), b = await table.socket(2);
  let baseline = 0;
  for (let round = 1; round <= 1000; round++) {
    await table.send(a, 'PLAYER_READY');
    await table.send(b, 'PLAYER_READY');
    if (round === 1) {
      await table.send(a, 'ZJH_LOOK');
      assert.equal((await table.send(a, 'ZJH_RAISE', { amount: 7 })).status, 400);
      await table.send(a, 'ZJH_RAISE', { amount: 6 });
      for (let i = 0; i < 24; i++) await table.send(i % 2 ? a : b, 'ZJH_CALL');
      assert.deepEqual(a.last.state.actions.map((x:any) => x.actionId), Array.from({length:20}, (_, i) => i + 7));
    }
    const actor = table.game.lastRound.turnPlayerId === 1 ? a : b;
    assert.equal((await table.send(actor, 'ZJH_FOLD')).state.phase, 'settled');
    if (round === 100) baseline = JSON.stringify(table.game).length;
    a.frames.length = b.frames.length = 0;
    await f.flush();
  }
  assert.equal(table.game.completedRounds, 1000);
  assert.equal(Object.keys(table.game.processedRequests).length, 200);
  assert.equal(table.storage.data.size, 1);
  assert.ok(JSON.stringify(table.game).length < baseline + 500);
  assert.equal(f.row('SELECT count(*) n FROM settlement_ledger').n, 2000);
  const entry = { key: 'retry', roomId: table.id, gameId: 1, userId: 1, round: 1001, gameType: 'zhajinhua',
    type: 'zhajinhua_settlement', amount: 2, detail: {}, createdAt: new Date().toISOString() };
  await archiveLedger(f.DB, [entry]);
  await archiveLedger(f.DB, [entry]);
  assert.equal(f.row('SELECT count(*) n FROM settlement_ledger').n, 2001);
  const legacy = { rooms: { [table.id]: table.game }, ledger: Array.from({length:1000}, (_, round) =>
    ({ ...entry, detail: { round: round + 1 } })) };
  assert.ok(pruneRoundHistory(legacy));
  assert.equal(legacy.ledger.length, 100);
});

it('管理员登录、房间列表及详情遵守 45 秒在线口径，重置不复活旧数据', async t => {
  const f = fixture(t);
  f.seed();
  const password = randomUUID();
  f.env.ADMIN_PASSWORD_HASH = await hashPasswordAsync(password);
  f.tokens[0] = (await f.call('/admin/login', 0, { username: 'admin', password })).token;
  const table = await f.create('niuniu');
  await f.flush();
  assert.equal((await f.call('/admin/rooms', 0)).rooms[0].onlineCount, 2);
  f.advance(45000);
  assert.equal((await f.call('/admin/rooms', 0)).rooms[0].onlineCount, 0);
  assert.equal((await f.call('/admin/rooms/' + table.id, 0)).room.onlineCount, 0);
  await f.call('/admin/reset', 0, { inviteCode: 'newCode' });
  await ensureMigratedFromKv({...f.DB}, f.env);
  assert.equal(table.storage.data.size, 0);
  assert.equal(f.row('SELECT count(*) n FROM users').n, 0);
  assert.equal(f.row("SELECT value FROM app_meta WHERE key='invite_code'").value, 'newCode');
});

it('归档临时失败不阻塞结算，独立待写记录在重启后安全重试', async t => {
  const f = fixture(t);
  f.seed();
  const table = await f.create('zhajinhua');
  await table.act(1, 'PLAYER_READY');
  await table.act(2, 'PLAYER_READY');
  await f.flush();
  const errors = t.mock.method(console, 'error', () => {});
  const original = f.DB.batch;
  f.DB.batch = async () => { throw new Error('temporary failure'); };
  const result = await table.act(1, 'ZJH_FOLD');
  assert.equal(result.state.phase, 'settled');
  await f.flush();
  assert.equal(errors.mock.callCount(), 1);
  assert.equal(table.storage.alarm, Date.now() + 15000);
  assert.equal(table.storage.data.size, 2);
  assert.equal(f.row('SELECT count(*) n FROM settlement_ledger').n, 0);
  f.DB.batch = original;
  await table.wake();
  await table.alarm();
  assert.equal(table.storage.data.size, 1);
  assert.equal(f.row('SELECT count(*) n FROM settlement_ledger').n, 2);
});

it('庄家离线，首笔下注后自动截止，Alarm 独立推进到结算并保留跨局汇总', async t => {
  const f = fixture(t);
  f.seed();
  const table = await f.create('push_stone');
  const owner = await table.socket(1);
  await table.act(1, 'START_GAME');
  await table.act(1, 'SET_LIMIT', { limit: 100 });
  await table.act(2, 'PLACE_BET', { gate: 'exit', amount: 50 });
  await table.object.webSocketClose(owner);
  assert.equal(table.storage.alarm, Date.now() + 60000);
  for (const phase of ['cut_claim', 'deal_choice', 'gate_selection', 'settled']) {
    await table.alarm();
    assert.equal(table.game.phase, phase);
  }
  const admin = (await f.call('/admin/rooms/' + table.id, 0)).room;
  assert.ok(admin.ledger.zeroSum);
  assert.equal(admin.ledger.transactions[0].type, 'bet_locked');
  const { state } = await table.act(1, 'NEXT_ROUND');
  assert.equal(state.round, 2);
  assert.equal(state.participantStats.find((p:any) => p.userId === '2').totalBet, 50);
  assert.equal(state.participantStats.find((p:any) => p.userId === '1').roundsPlayed, 1);
  await f.flush();
});

it('非成员不得连接，旁观者动作仅收到 403 ack，解散后收到 410，房间间幂等独立', async t => {
  const f = fixture(t);
  f.seed();
  const table = await f.create('niuniu');
  await f.call('/game/ws?roomId=' + table.id, 3, undefined, 403, 'GET', {
    Upgrade: 'websocket', Authorization: 'Bearer ' + f.tokens[3], 'X-User-Id': '1',
  });
  await f.call('/game/join', 3, { roomId: table.id, role: 'spectator' });
  const watch = await table.socket(3);
  const owner = await table.socket(1);
  const count = owner.frames.length;
  const denied = await table.send(watch, 'PLAYER_READY');
  assert.equal(denied.status, 403);
  assert.equal(denied.ok, false);
  assert.equal(owner.frames.length, count);
  const key = randomUUID();
  await table.send(owner, 'PLAYER_READY', {}, key);
  const other = (await f.call('/rooms', 2, { gameType: 'niuniu' }, 201)).room;
  await f.call('/game/join', 1, { roomId: other.id });
  const second = f.table(other.id);
  await second.act(1, 'PLAYER_READY', {}, 200, key);
  assert.equal(second.game.ready[1], true);
  assert.equal(table.game.ready[1], true);
  await table.send(owner, 'DISSOLVE_ROOM');
  assert.equal(watch.last.state.dissolved, true);
  assert.equal((await table.send(watch, 'PLAYER_READY')).status, 410);
  assert.equal(watch.readyState, 1);
  await f.flush();
  assert.equal((await f.call('/rooms')).rooms.length, 1);
  await f.call('/admin/rooms/' + second.id + '/delete', 0, {});
  assert.equal(second.storage.data.size, 0);
});

it('迁移批次中断不发布完成标志，修复故障后从同一份备份重新导入', async t => {
  const f = fixture(t);
  f.seed();
  f.database.exec(schema);
  f.database.exec(`CREATE TRIGGER reject_session BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'unavailable'); END`);
  await assert.rejects(ensureMigratedFromKv(f.DB, f.env), /unavailable/);
  assert.equal(f.row('SELECT count(*) n FROM users').n, 0);
  assert.equal(f.row('SELECT count(*) n FROM app_meta').n, 0);
  f.database.exec('DROP TRIGGER reject_session');
  await ensureMigratedFromKv(f.DB, f.env);
  assert.equal((await f.call('/admin/users', 0)).total, f.users.length);
});

it('旧 store 模式下过期切牌虽返回 400，已推进的阶段仍落盘', async t => {
  const f = fixture(t);
  f.seed(true, root => {
    const room = createRoom(root, f.users[0], '旧牌桌', Date.now());
    joinGame(root, f.users[1], Date.now(), room.roomId);
    for (const [id, type, payload] of [
      [1, 'START_GAME'], [1, 'SET_LIMIT', { limit: 99 }], [2, 'PLACE_BET', { gate: 'exit', amount: 20 }],
      [1, 'CLOSE_BETTING'], [2, 'CLAIM_CUT'],
    ] as const) applyAction(root, f.users[id - 1], { type, payload }, Date.now(), room.roomId);
  });
  f.advance(15000);
  const response = await worker.fetch(new Request('https://example.test/api/game/action', {
    method: 'POST', headers: { Authorization: 'Bearer ' + f.tokens[2] },
    body: JSON.stringify({ type: 'EXECUTE_CUT', roomId: 'room-41', payload: { cutIndex: 1 }, requestId: 'late' }),
  }), { DB: f.DB }, {});
  assert.equal(response.status, 400);
  const pointer = JSON.parse(f.row("SELECT value FROM kv_store WHERE key='state/latest.json'").value);
  const state = JSON.parse(f.row('SELECT value FROM kv_store WHERE key=?', pointer.key).value);
  assert.equal(state.rooms['room-41'].phase, 'deal_choice');
  assert.equal(state.rooms['room-41'].phaseDeadline, Date.now() + 20000);
  assert.deepEqual(state.processedRequests, {});
});
