import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import { io as connectSocket } from '../frontend/node_modules/socket.io-client/build/esm/index.js';
import { createSession } from '../src/auth.js';
import { createDatabase } from '../src/db.js';
import { evaluateHand as evaluateZhajinhua } from '../src/game/modes/zhajinhua/rules.js';
import { evaluateHand as evaluateNiuniu } from '../src/game/modes/niuniu/rules.js';
import { RoomManager } from '../src/game/roomManager.js';
import { createApp } from '../src/server.js';
import { hashPassword, tokenHash } from '../cloudflare-deploy/src/_shared/auth.js';
import { createBlankState } from '../cloudflare-deploy/src/_shared/seed.js';
import { mutateState } from '../cloudflare-deploy/src/_shared/storage.js';

const gameTypes = ['push_stone', 'zhajinhua', 'niuniu'] as const;
type GameType = (typeof gameTypes)[number];
const names = { push_stone: '推大十回归房', zhajinhua: '金花回归房', niuniu: '牛牛回归房' };
const configs = {
  push_stone: {},
  zhajinhua: { baseScore: 3, maxSingleBet: 40, maxRounds: 1, enableDiLong: true, special235BeatsLeopard: false, bonusAmount: 7 },
  niuniu: { baseScore: 5, maxGrabMultiplier: 3, betMultipliers: [1, 2, 4, 8], enableSpecialHands: false },
};
const owner = { push_stone: 1, zhajinhua: 2, niuniu: 3 };
const hidden = { hidden: true };
const userPassword = 'fixture-player-pass';
const adminPassword = 'fixture-admin-pass';
function mockCloudBlob() {
  const current = 'state/000000000001.json';
  const initial = createBlankState();
  const expiresAt = Date.now() + 60 * 60_000;
  const playerHash = hashPassword(userPassword);
  const values = new Map<string, unknown>([['state/latest.json', { key: current, version: 1 }]]);
  for (let id = 1; id <= 21; id++) {
    initial.users.push({ id, username: `玩家${id}`, password_hash: playerHash, password_plain: userPassword, created_at: '2026-01-01', balance: 1000 });
    values.set(`sessions/${tokenHash(`fixture-token-${id}`)}.json`, { userId: id, expiresAt });
  }
  initial.nextUserId = 22;
  values.set(current, initial);
  // Exercise the Worker routes and storage versioning while replacing only the remote Blob operations.
  const store = {
    async get(key: string) { return structuredClone(values.get(key) ?? null); },
    async setJSON(key: string, value: unknown, { onlyIfNew = false } = {}) {
      if (onlyIfNew && values.has(key)) throw Object.assign(new Error('Precondition failed'), { code: 'PRECONDITION_FAILED' });
      values.set(key, structuredClone(value));
    },
    async list({ prefix = '' } = {}) {
      return { blobs: [...values.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })), directories: [] };
    },
    async delete(key: string) { values.delete(key); },
  };
  return { store, values };
}

async function startCloud(t: TestContext) {
  const environment = { ...process.env };
  t.after(() => {
    for (const key of ['ADMIN_USERNAME', 'ADMIN_PASSWORD_HASH', 'INVITE_CODE']) {
      if (environment[key] === undefined) delete process.env[key];
      else process.env[key] = environment[key];
    }
  });
  process.env.ADMIN_USERNAME = 'fixture-admin';
  process.env.ADMIN_PASSWORD_HASH = hashPassword(adminPassword);
  delete process.env.INVITE_CODE;
  const { store, values } = mockCloudBlob();
  const { onRequest } = await import('../cloudflare-deploy/src/api/handler.js');
  return {
    values,
    token: (id: number) => `fixture-token-${id}`,
    request: (path: string, options: RequestInit) => onRequest({ request: new Request(`http://worker.test/api${path}`, options), store }),
    async rigZhajinhua(roomId: string) {
      await mutateState(state => setJoyHands(state.rooms[roomId]), store);
    },
  };
}

async function startLocal(t: TestContext) {
  const db = createDatabase(':memory:');
  const tokens = new Map<number, string>();
  for (let id = 1; id <= 21; id++) {
    db.prepare('INSERT INTO users(id, username, password_hash, balance) VALUES (?, ?, ?, 1000)').run(id, `玩家${id}`, 'fixture-hash');
    tokens.set(id, createSession(db, id));
  }
  const service = createApp({ db });
  await new Promise<void>(resolve => service.httpServer.listen(0, '127.0.0.1', resolve));
  const address = service.httpServer.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  const sockets: ReturnType<typeof connectSocket>[] = [];
  t.after(() => {
    for (const socket of sockets) socket.disconnect();
    service.close();
  });
  return {
    ...service,
    token: (id: number) => tokens.get(id)!,
    request: (path: string, options: RequestInit) => fetch(`${base}/api${path}`, options),
    async rigZhajinhua(roomId: string) {
      setJoyHands(service.rooms.engine(roomId).snapshot());
    },
    watch(id: number, roomId: string) {
      const states: any[] = [];
      const socket = connectSocket(base, { auth: { token: tokens.get(id), roomId }, transports: ['websocket'], forceNew: true, autoConnect: false });
      sockets.push(socket);
      socket.on('game:state', state => states.push(state));
      return new Promise<{ socket: typeof socket; states: typeof states }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Socket.IO did not send initial state for ${roomId}`)), 5000);
        socket.once('game:state', () => { clearTimeout(timer); resolve({ socket, states }); });
        socket.once('connect_error', error => { clearTimeout(timer); reject(error); });
        socket.connect();
      });
    },
  };
}

function setJoyHands(room: any) {
  const round = room.lastRound;
  const hands = [[[6, 'spade'], [6, 'heart'], [6, 'club']], [[1, 'spade'], [9, 'heart'], [12, 'club']]];
  round.order.forEach((id: number, index: number) => {
    const cards = hands[index].map(([rank, suit]) => ({ id: `${suit}-${rank}`, rank, suit }));
    Object.assign(round.seats[id], { cards, hand: evaluateZhajinhua(cards, true) });
  });
}

function client(target: Awaited<ReturnType<typeof startLocal | typeof startCloud>>) {
  async function call(credential: number | string | null, path: string, input?: object, status = 200) {
    const token = typeof credential === 'number' ? target.token(credential) : credential;
    const response = await target.request(path, {
      method: input === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: input === undefined ? undefined : JSON.stringify(input),
    });
    const body = await response.json();
    assert.equal(response.status, status, `${path}: ${JSON.stringify(body)}`);
    return body;
  }

  let sequence = 0;
  return {
    call,
    create: (gameType: GameType) => call(owner[gameType], '/rooms', { gameType, config: configs[gameType], name: names[gameType] }, 201),
    join: (id: number, roomId: string, role = 'player', status = 200) => call(id, '/game/join', { roomId, role }, status),
    state: async (id: number, roomId: string) => (await call(id, `/game/state?roomId=${roomId}`)).state,
    action: async (id: number, roomId: string, type: string, payload?: object, status = 200) =>
      call(id, '/game/action', { roomId, type, requestId: `fixture-action-${++sequence}`, payload }, status),
  };
}

type Client = ReturnType<typeof client>;

function self(state: any) {
  return state.players.find((player: any) => player.isSelf);
}

function hiddenSeats(state: any) {
  assert.equal(state.seats.length, 2);
  for (const seat of state.seats) {
    assert.deepEqual(seat.cards, state.gameType === 'niuniu' && seat.inRound ? Array(5).fill(hidden) : hidden);
    assert.equal(seat.hand ?? seat.handType, undefined);
  }
}

function hiddenPushHands(state: any, count: number) {
  assert.equal(Object.keys(state.gates).length, 3);
  for (const hand of [state.bankerHand, ...Object.values(state.gates).map((gate: any) => gate.hand)]) {
    assert.deepEqual(hand.cards, Array.from({ length: count }, () => hidden));
    assert.equal(hand.head, undefined);
    assert.equal(hand.tail, undefined);
  }
}

async function playPushStone(api: Client, roomId: string, cloud: boolean) {
  const player = 4;
  const spectator = 5;
  const joined = await api.join(player, roomId);
  assert.equal(joined.state.balanceMode, 'room-v2');
  assert.equal(self(joined.state).beans, 10_000);
  assert.equal((await api.join(spectator, roomId, 'spectator')).role, 'spectator');
  hiddenPushHands(await api.state(spectator, roomId), 0);
  await api.action(1, roomId, 'START_GAME');
  await api.action(1, roomId, 'SET_LIMIT', { limit: 20_000 });
  await api.action(player, roomId, 'PLACE_BET', { gate: 'heaven', amount: 10_000 });
  const blocked = await api.action(1, roomId, 'DISSOLVE_ROOM', undefined, 409);
  assert.match(blocked.error, /未结算下注/);
  for (const count of [1, 2]) {
    const refill = (await api.action(player, roomId, 'REFILL_BEANS')).state;
    assert.equal(self(refill).beans, 5000);
    assert.equal(refill.refillCount, count);
    assert.equal(refill.totalPrincipal, 10_000 + 5000 * count);
    await api.action(player, roomId, 'PLACE_BET', { gate: 'heaven', amount: 5000 });
  }
  const refused = await api.action(player, roomId, 'REFILL_BEANS', undefined, cloud ? 409 : 400);
  assert.match(refused.error, /最多/);
  await api.action(1, roomId, 'CLOSE_BETTING');
  hiddenPushHands(await api.state(spectator, roomId), 0);
  await api.action(player, roomId, 'CLAIM_CUT');
  await api.action(player, roomId, 'EXECUTE_CUT', { cutIndex: 1 });
  await api.action(1, roomId, 'DEAL_ROUND', { count: 2 });
  hiddenPushHands(await api.state(spectator, roomId), 2);
  await api.action(1, roomId, 'DEAL_ROUND', { count: 2 });
  hiddenPushHands(await api.state(spectator, roomId), 4);
  const gate = (await api.action(player, roomId, 'CLAIM_GATE_PICK', { gate: 'heaven' })).state.gates.heaven.hand;
  const banker = (await api.state(1, roomId)).bankerHand;
  await api.action(1, roomId, 'ARRANGE_HAND', { seat: 'banker', selectedCardIds: banker.cards.slice(0, 2).map((card: any) => card.id) });
  await api.action(player, roomId, 'ARRANGE_HAND', { seat: 'heaven', selectedCardIds: gate.cards.slice(0, 2).map((card: any) => card.id) });
  const settled = await api.state(spectator, roomId);
  assert.equal(settled.phase, 'settled');
  hiddenPushHands(settled, 4);
  assert.equal(settled.participantStats.reduce((sum: number, entry: any) => sum + entry.net, 0), 0);
}

async function readyLedger(api: Client, game: 'zhajinhua' | 'niuniu', roomId: string) {
  const first = owner[game];
  const joined = await api.join(4, roomId);
  assert.equal(joined.state.balanceMode, 'ledger-zero');
  assert.equal(self(joined.state).beans, 0);
  assert.equal((await api.join(5, roomId, 'spectator')).role, 'spectator');
  const waiting = (await api.action(first, roomId, 'PLAYER_READY', { ready: true })).state;
  assert.equal(waiting.phase, 'waiting');
  assert.ok(waiting.players.every((player: any) => player.beans === 0));
  const started = (await api.action(4, roomId, 'PLAYER_READY', { ready: true })).state;
  assert.equal(started.phase, game === 'zhajinhua' ? 'betting_turn' : 'grab_banker');
  const blocked = await api.action(first, roomId, 'DISSOLVE_ROOM', undefined, 409);
  assert.match(blocked.error, /完成结算后才能解散房间/);
  hiddenSeats(await api.state(5, roomId));
  return started;
}

function strictLedger(state: any, field: 'roundResults' | 'participantStats') {
  const net = state[field].map((entry: any) => entry.net);
  assert.equal(net.length, 2);
  assert.ok(net.some((value: number) => value > 0) && net.some((value: number) => value < 0));
  assert.equal(net.reduce((sum: number, value: number) => sum + value, 0), 0);
}

async function playZhajinhua(api: Client, roomId: string) {
  await api.action(2, roomId, 'ZJH_RAISE', { amount: 5 });
  hiddenSeats(await api.state(5, roomId));
  const looked = (await api.action(4, roomId, 'ZJH_LOOK')).state;
  assert.equal(looked.seats.find((seat: any) => seat.playerId === '4').cards.length, 3);
  assert.deepEqual(looked.seats.find((seat: any) => seat.playerId === '2').cards, hidden);
  assert.equal(looked.currentUnit, 5);
  assert.equal(looked.pot, 11);
  await api.action(4, roomId, 'ZJH_CALL');
  const settled = await api.state(5, roomId);
  assert.equal(settled.phase, 'settled');
  hiddenSeats(settled);
  strictLedger(settled, 'roundResults');
  assert.deepEqual(settled.bonusIds, ['2']);
}

async function grabNiuniu(api: Client, roomId: string) {
  await api.action(3, roomId, 'NN_GRAB_BANKER', { multiplier: 2 });
  const bet = (await api.action(4, roomId, 'NN_GRAB_BANKER', { multiplier: 2 })).state;
  assert.equal(bet.phase, 'player_bet');
  assert.deepEqual(bet.bankerCandidates, ['3', '4']);
  assert.ok(bet.bankerCandidates.includes(bet.bankerId));
  hiddenSeats(bet);
  hiddenSeats(await api.state(3, roomId));
  hiddenSeats(await api.state(5, roomId));
  return Number(bet.bankerId);
}

async function playNiuniu(api: Client, roomId: string, bankerId: number) {
  const playerId = bankerId === 3 ? 4 : 3;
  const show = (await api.action(playerId, roomId, 'NN_BET', { multiplier: 4 })).state;
  assert.equal(show.phase, 'show_cards');
  assert.equal(show.seats.find((seat: any) => seat.playerId === String(playerId)).cards.length, 5);
  await api.action(bankerId, roomId, 'NN_SHOW');
  hiddenSeats(await api.state(5, roomId));
  await api.action(playerId, roomId, 'NN_SHOW');
  const settled = await api.state(5, roomId);
  assert.equal(settled.phase, 'settled');
  hiddenSeats(settled);
  strictLedger(settled, 'roundResults');
}

for (const [platform, start] of [['Cloudflare Worker', startCloud], ['本地 Express / Socket.IO / SQLite', startLocal]] as const) {
  describe(`${platform}三玩法集成`, () => {
    for (const gameType of gameTypes) {
      it(`${gameType} 房主可在大厅解散新房或已离桌的房间，非房主返回 403`, async t => {
        const api = client(await start(t));
        const host = owner[gameType];
        for (const leftTable of [false, true]) {
          const { room: { id: roomId } } = await api.create(gameType);
          if (leftTable) await api.action(host, roomId, 'LEAVE_ROOM');
          const action = { roomId, type: 'DISSOLVE_ROOM', requestId: 'lobby-dissolve' };
          const denied = { error: '只有房主能解散房间' };
          assert.deepEqual(await api.call(4, '/game/action', action, 403), denied);
          await api.join(4, roomId);
          assert.deepEqual(await api.call(4, '/game/action', action, 403), denied);
          const before = (await api.call(host, '/rooms')).rooms;
          assert.equal(before.find((room: { id: string }) => room.id === roomId)?.ownerId, String(host));
          const closed = await api.call(host, '/game/action', action);
          assert.equal(closed.ok, true);
          if (gameType === 'push_stone') assert.equal(closed.state.dissolved, true);
          else assert.equal(closed.state.phase, 'dissolved');
          assert.deepEqual(await api.call(host, '/game/action', action), closed);
          assert.ok(!(await api.call(host, '/rooms')).rooms.some((room: { id: string }) => room.id === roomId));
        }
      });
    }

    it('三房并存，活动隔离，两种零豆玩法全员准备、结算和解散严格零和', { timeout: 15_000 }, async t => {
      const target = await start(t);
      const api = client(target);
      const { room: { id: push } } = await api.create('push_stone');
      const { room: { id: zjh } } = await api.create('zhajinhua');
      const { room: { id: nn } } = await api.create('niuniu');
      assert.deepEqual(new Set((await api.call(1, '/rooms')).rooms.map((room: any) => room.gameType)), new Set(gameTypes));
      await api.call(1, `/game/state?roomId=${zjh}`, undefined, 403);
      const zjhStarted = await readyLedger(api, 'zhajinhua', zjh);
      assert.equal(zjhStarted.pot, 6);
      assert.equal(self(zjhStarted).beans, -3);
      hiddenSeats(zjhStarted);
      await target.rigZhajinhua(zjh);
      const nnStarted = await readyLedger(api, 'niuniu', nn);
      hiddenSeats(nnStarted);
      hiddenSeats(await api.state(3, nn));

      if ('watch' in target) {
        const pushSocket = await target.watch(1, push);
        const zjhSocket = await target.watch(5, zjh);
        const nnSocket = await target.watch(5, nn);
        const counts = [pushSocket.states.length, zjhSocket.states.length];
        const message = new Promise<any>(resolve => nnSocket.socket.once('game:state', resolve));
        const ack = await nnSocket.socket.timeout(3000).emitWithAck('game:action', {
          roomId: nn, type: 'PLAYER_READY', payload: { ready: true },
        });
        assert.equal(ack.ok, false);
        assert.match(ack.message, /旁观者/);
        // One authenticated actor, with the same spectator identity subscribed to both ledger rooms.
        const actor = await target.watch(3, nn);
        const grab = await actor.socket.timeout(3000).emitWithAck('game:action', {
          roomId: nn, type: 'NN_GRAB_BANKER', payload: { multiplier: 2 },
        });
        assert.equal(grab.ok, true);
        const observed = await message;
        assert.equal(observed.roomId, nn);
        hiddenSeats(observed);
        for (const [subscription, expected] of [[pushSocket, push], [zjhSocket, zjh], [nnSocket, nn]] as const) {
          assert.ok(subscription.states.every(state => state.roomId === expected));
        }
        assert.deepEqual([pushSocket.states.length, zjhSocket.states.length], counts);
        const blocked = await actor.socket.timeout(3000).emitWithAck('game:action', {
          roomId: zjh, type: 'ZJH_CALL',
        });
        assert.equal(blocked.ok, false);
      } else {
        await api.action(3, nn, 'NN_GRAB_BANKER', { multiplier: 2 });
      }
      assert.equal((await api.state(2, zjh)).pot, 6);
      assert.equal((await api.state(2, zjh)).turnNumber, 1);
      assert.equal((await api.state(1, push)).phase, 'waiting_start');
      assert.equal((await api.state(1, push)).accepted, 0);
      const bet = (await api.action(4, nn, 'NN_GRAB_BANKER', { multiplier: 2 })).state;
      await playZhajinhua(api, zjh);
      assert.equal(bet.phase, 'player_bet');
      hiddenSeats(bet);
      hiddenSeats(await api.state(3, nn));
      await playNiuniu(api, nn, Number(bet.bankerId));
      for (const [id, roomId] of [[2, zjh], [3, nn]] as const) {
        const closed = (await api.action(id, roomId, 'DISSOLVE_ROOM')).state;
        assert.equal(closed.phase, 'dissolved');
        assert.equal(closed.summary.totalNet, 0);
        strictLedger(closed, 'participantStats');
        hiddenSeats(await api.state(5, roomId));
      }
      assert.deepEqual((await api.call(1, '/rooms')).rooms.map((room: any) => room.id), [push]);
      if ('db' in target) {
        const restored = new RoomManager(target.db);
        for (const [userId, id] of [[2, zjh], [3, nn]] as const) {
          const state = restored.view(id, userId);
          assert.equal(state.phase, 'dissolved');
          strictLedger(state, 'participantStats');
        }
      }
    });

    it('两种新玩法第 11 人只能旁观，推大十支持 20 名参战者', async t => {
      const api = client(await start(t));
      for (const game of gameTypes) {
        const { room } = await api.create(game);
        const cap = game === 'push_stone' ? 20 : 10;
        const ids = Array.from({ length: cap + 1 }, (_, index) => index + 1).filter(id => id !== owner[game]);
        for (const id of ids.slice(0, -1)) assert.equal((await api.join(id, room.id)).role, 'player');
        const over = ids.at(-1)!;
        if (game === 'push_stone') await api.join(over, room.id, 'player', 409);
        else {
          const joined = await api.join(over, room.id);
          assert.equal(joined.role, 'spectator');
          await api.action(over, room.id, 'PLAYER_READY', { ready: true }, 403);
        }
        const listed = (await api.call(owner[game], '/rooms')).rooms.find((entry: any) => entry.id === room.id);
        assert.deepEqual([listed.playerCount, listed.maxPlayers, listed.spectatorCount], [cap, cap, Number(cap === 10)]);
      }
    });

    it('推大十万豆起步、两次补豆及全程旁观脱敏', async t => {
      const target = await start(t);
      const api = client(target);
      const { room } = await api.create('push_stone');
      await playPushStone(api, room.id, 'values' in target);
      const dissolved = (await api.action(1, room.id, 'DISSOLVE_ROOM')).state;
      assert.equal(dissolved.dissolved, true);
      hiddenPushHands(await api.state(5, room.id), 4);
    });
  });
}

describe('海外管理后台路由', () => {
  it('管理员认证后可按玩法透视三房牌面、喜钱、抢庄与账本', async t => {
    const target = await startCloud(t);
    const api = client(target);
    const { room: { id: push } } = await api.create('push_stone');
    const { room: { id: zjh } } = await api.create('zhajinhua');
    const { room: { id: nn } } = await api.create('niuniu');
    await api.call(null, '/admin/rooms', undefined, 401);
    await api.call(1, `/admin/rooms/${nn}`, undefined, 401);
    const { token } = await api.call(null, '/admin/login', { username: 'fixture-admin', password: adminPassword });
    const detail = async (id: string, query = '') => (await api.call(token, `/admin/rooms/${id}${query}`)).room;

    await playPushStone(api, push, true);
    const pushDetail = await detail(push);
    assert.deepEqual(Object.keys(pushDetail.hands), ['banker', 'tian', 'chu', 'mo']);
    for (const hand of Object.values(pushDetail.hands) as any[]) {
      assert.equal(hand.cards.length, 4);
      assert.ok(hand.cards.every((card: any) => card.id && card.rank && card.suit));
    }
    assert.ok(pushDetail.hands.banker.combination.head.label);
    assert.equal(pushDetail.bets[0].gateLabel, '天门');
    assert.equal(pushDetail.bets[0].amount, 20_000);
    assert.equal(pushDetail.bets[0].settled, true);
    const bettor = pushDetail.ledger.entries.find((entry: any) => entry.userId === '4');
    assert.deepEqual([bettor.refillCount, bettor.totalPrincipal], [2, 20_000]);
    assert.equal(pushDetail.ledger.transactions.filter((entry: any) => entry.type === 'refill_principal').length, 2);
    assert.deepEqual([pushDetail.ledger.zeroSum, pushDetail.ledger.netTotal, pushDetail.ledger.roundNetTotal], [true, 0, 0]);

    await readyLedger(api, 'zhajinhua', zjh);
    await target.rigZhajinhua(zjh);
    const zjhActive = await detail(zjh);
    assert.equal(zjhActive.phaseLabel, '轮流下注');
    assert.deepEqual(zjhActive.config, configs.zhajinhua);
    assert.deepEqual([zjhActive.zhajinhua.currentUnit, zjhActive.zhajinhua.bettingRound, zjhActive.zhajinhua.maxRounds], [3, 1, 1]);
    assert.equal(zjhActive.zhajinhua.pot, 6);
    assert.equal(zjhActive.ledger.escrow, 6);
    assert.equal(zjhActive.ledger.netTotal, -6);
    assert.equal(zjhActive.ledger.zeroSum, true);
    assert.deepEqual(zjhActive.zhajinhua.seats.map((seat: any) => seat.firstRoundBlind), [null, null]);
    await playZhajinhua(api, zjh);
    const zjhDetail = await detail(zjh, '?audit=0');
    assert.equal(zjhDetail.zhajinhua.pot, 21);
    assert.equal(zjhDetail.zhajinhua.currentUnit, 5);
    assert.deepEqual(zjhDetail.zhajinhua.seats.map((seat: any) => [
      seat.userId, seat.hand.type, seat.hand.label, seat.cards.length, seat.hasLooked, seat.firstRoundBlind, seat.status,
    ]), [['2', 'leopard', '豹子', 3, false, true, 'active'], ['4', 'high_card', '散牌', 3, true, false, 'active']]);
    assert.deepEqual(zjhDetail.zhajinhua.bonusDetails, [
      { userId: '2', received: 7, paid: 0, net: 7 }, { userId: '4', received: 0, paid: 7, net: -7 },
    ]);
    assert.deepEqual(zjhDetail.ledger.entries.map((entry: any) => [entry.userId, entry.net]), [['2', 20], ['4', -20]]);
    assert.deepEqual([zjhDetail.ledger.zeroSum, zjhDetail.ledger.netTotal, zjhDetail.ledger.roundNetTotal], [true, 0, 0]);

    await readyLedger(api, 'niuniu', nn);
    const niuniuPreview = await detail(nn);
    assert.equal(niuniuPreview.phase, 'grab_banker');
    assert.equal(niuniuPreview.phaseLabel, '抢庄');
    assert.equal(niuniuPreview.bankerId, null);
    assert.equal(niuniuPreview.niuniu.visibilityNote, '盲抢阶段（玩家尚未看牌）');
    assert.equal(niuniuPreview.niuniu.seats.length, 2);
    for (const seat of niuniuPreview.niuniu.seats) {
      assert.equal(seat.cards.length, 5);
      assert.equal(seat.fifthDealt, false);
      assert.equal(seat.grabMultiplier, null);
      assert.equal(seat.shown, false);
      const hand = evaluateNiuniu(seat.cards, false);
      assert.deepEqual([seat.hand.type, seat.hand.multiplier], [hand.type, hand.multiplier]);
      const own = (await api.state(Number(seat.userId), nn)).seats.find((entry: any) => entry.playerId === seat.userId);
      assert.deepEqual(own.cards, Array(5).fill(hidden));
    }
    const banker = await grabNiuniu(api, nn);
    const niuniuBet = await detail(nn);
    assert.equal(niuniuBet.bankerId, String(banker));
    assert.equal(niuniuBet.niuniu.bankerMultiplier, 2);
    assert.deepEqual(niuniuBet.niuniu.bankerCandidates, ['3', '4']);
    assert.equal(niuniuBet.players.find((player: any) => player.userId === String(banker)).role, 'banker');
    assert.ok(niuniuBet.niuniu.seats.every((seat: any) => seat.grabMultiplier === 2 && seat.bankerCandidate && !seat.fifthDealt));
    await playNiuniu(api, nn, banker);
    const niuniuDone = await detail(nn);
    assert.equal(niuniuDone.niuniu.seats.find((seat: any) => !seat.isBanker).betMultiplier, 4);
    for (const [index, seat] of niuniuDone.niuniu.seats.entries()) {
      assert.deepEqual(seat.cards, niuniuPreview.niuniu.seats[index].cards);
      assert.equal(seat.fifthDealt, true);
      assert.equal(seat.shown, true);
    }
    assert.deepEqual([niuniuDone.ledger.zeroSum, niuniuDone.ledger.netTotal, niuniuDone.ledger.roundNetTotal], [true, 0, 0]);
    assert.ok(niuniuDone.ledger.entries.some((entry: any) => entry.net < 0));
    assert.ok(niuniuDone.ledger.entries.some((entry: any) => entry.net > 0));
    assert.doesNotMatch(JSON.stringify([pushDetail, zjhDetail, niuniuPreview, niuniuDone]), /"deck"|password|processedRequests/);

    const { rooms, total } = await api.call(token, '/admin/rooms');
    assert.equal(total, 3);
    const expectation = [
      [push, 'push_stone', '推大十', 20, 'room-v2', '最多补豆 2 次'],
      [zjh, 'zhajinhua', '炸金花', 10, 'ledger-zero', '地龙开启'],
      [nn, 'niuniu', '抢庄牛牛', 10, 'ledger-zero', '下注 1 / 2 / 4 / 8×'],
    ];
    assert.deepEqual(expectation.map(([id, , , , , summary]) => {
      const room = rooms.find((entry: any) => entry.roomId === id);
      assert.equal(room.playerCount, 2);
      assert.equal(room.spectatorCount, 1);
      assert.equal(room.phaseLabel, '本局结算');
      assert.equal('hands' in room || 'ledger' in room || 'niuniu' in room || 'zhajinhua' in room, false);
      return [id, room.gameType, room.gameLabel, room.maxPlayers, room.balanceMode, room.configSummary.find((item: string) => item === summary)];
    }), expectation);
    const audits = [...target.values.entries()].filter(([key]) => key.startsWith('admin-audit/')).map(([, entry]) => entry as any);
    assert.equal(audits.filter(entry => entry.action === 'room_debug_viewed' && entry.roomId === zjh).length, 1);
    assert.ok(audits.some(entry => entry.action === 'room_debug_viewed' && entry.metadata.gameType === 'niuniu'));
  });

  it('管理员登录、邀请码、密码查看和重置、清空与会话隔离回归', async t => {
    const target = await startCloud(t);
    const api = client(target);
    await api.create('push_stone');
    await api.create('zhajinhua');
    await api.create('niuniu');
    await api.call(null, '/admin/login', { username: 'fixture-admin', password: 'wrong-password' }, 401);
    await api.call(1, '/admin/users', undefined, 401);
    await api.call(1, '/admin/users/1/password', { password: 'unauthorized' }, 401);
    await api.call(1, '/admin/reset', {}, 401);
    const { token } = await api.call(null, '/admin/login', { username: 'fixture-admin', password: adminPassword });
    const { users, inviteCode } = await api.call(token, '/admin/users');
    assert.equal(inviteCode, '520saima');
    assert.equal(users.find((user: any) => user.id === '1').password, userPassword);
    assert.doesNotMatch(JSON.stringify(users), /password_hash/);
    const password = 'fixture-admin-reset';
    const reset = await api.call(token, '/admin/users/1/password', { password });
    assert.equal(reset.user.password, password);
    assert.equal((await api.call(token, '/admin/users')).users.find((user: any) => user.id === '1').password, password);
    await api.call(null, '/auth/login', { name: '玩家1', password: userPassword }, 401);
    const player = await api.call(null, '/auth/login', { name: '玩家1', password });
    await api.call(player.token, '/auth/me');
    assert.deepEqual(await api.call(token, '/admin/reset', {}), { ok: true, inviteCode: '520saima', usersCount: 0, roomsCount: 0 });
    const after = await api.call(token, '/admin/users');
    assert.equal(after.inviteCode, '520saima');
    assert.deepEqual(after.users, []);
    assert.deepEqual((await api.call(token, '/admin/rooms')).rooms, []);
    await api.call(player.token, '/auth/me', undefined, 401);
    await api.call(token, '/admin/logout', {});
    await api.call(token, '/admin/users', undefined, 401);
  });
});

describe('管理后台收尾：邀请码、删房与删用户', () => {
  const stateOf = (values: Map<string, unknown>) => {
    const key = [...values.keys()].filter(key => /^state\/\d{12}\.json$/.test(key)).sort().at(-1)!;
    return values.get(key) as any;
  };
  const adminAudits = (values: Map<string, unknown>) =>
    [...values.entries()].filter(([key]) => key.startsWith('admin-audit/')).map(([, entry]) => entry as any);
  const send = async (target: Awaited<ReturnType<typeof startCloud>>, token: string, method: string, path: string) => {
    const response = await target.request(path, { method, headers: { Authorization: `Bearer ${token}` } });
    return { status: response.status, body: await response.json() as any };
  };

  it('管理员修改邀请码：旧码失效、新码生效，非法码返回 400', async t => {
    const target = await startCloud(t);
    const api = client(target);
    const oldCode = 'legacy-env-invite';
    const newCode = 'fresh-admin-invite';
    process.env.INVITE_CODE = oldCode;
    const initial = stateOf(target.values);
    initial.inviteCode = ''; // 让旧码真正来自 process.env.INVITE_CODE
    initial.users = initial.users.slice(0, 1); // 留出注册名额

    const oldSignup = await api.call(null, '/auth/register', {
      name: '旧码玩家', password: 'fixture-pass-123', inviteCode: oldCode,
    }, 201);
    assert.equal(oldSignup.user.name, '旧码玩家');
    const { token } = await api.call(null, '/admin/login', { username: 'fixture-admin', password: adminPassword });
    assert.equal((await api.call(token, '/admin/users')).inviteCode, oldCode);

    await api.call(token, '/admin/invite-code', { inviteCode: '' }, 400);
    await api.call(token, '/admin/invite-code', { inviteCode: 'line1\nline2' }, 400);
    const updated = await api.call(token, '/admin/invite-code', { inviteCode: newCode });
    assert.equal(updated.inviteCode, newCode);
    assert.equal((await api.call(token, '/admin/users')).inviteCode, newCode);

    await api.call(null, '/auth/register', {
      name: '旧码重试', password: 'fixture-pass-123', inviteCode: oldCode,
    }, 403);
    const fresh = await api.call(null, '/auth/register', {
      name: '新码玩家', password: 'fixture-pass-123', inviteCode: newCode,
    }, 201);
    assert.equal(fresh.user.name, '新码玩家');

    assert.ok(adminAudits(target.values).some(entry =>
      entry.action === 'invite_code_updated' && entry.metadata.length === newCode.length));
  });

  it('管理员删除指定对局：目标消失、其他房间零改动、审计写入', async t => {
    const now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const target = await startCloud(t);
    const api = client(target);
    const { token } = await api.call(null, '/admin/login', { username: 'fixture-admin', password: adminPassword });
    const keep = (await api.create('push_stone')).room.id;
    const viaDelete = (await api.create('zhajinhua')).room.id;
    const viaPost = (await api.create('niuniu')).room.id;
    await api.join(4, viaDelete);
    await api.join(5, viaPost);
    const keepBefore = structuredClone(stateOf(target.values).rooms[keep]);
    const postBefore = structuredClone(stateOf(target.values).rooms[viaPost]);
    const ids = async () => (await api.call(token, '/admin/rooms')).rooms.map((room: any) => room.roomId).sort();
    assert.deepEqual(await ids(), [keep, viaDelete, viaPost].sort());

    const first = await send(target, token, 'DELETE', `/admin/rooms/${viaDelete}`);
    assert.equal(first.status, 200);
    assert.equal(first.body.roomId, viaDelete);
    await api.call(token, `/admin/rooms/${viaDelete}`, undefined, 404);
    assert.deepEqual(await ids(), [keep, viaPost].sort());
    assert.deepEqual(stateOf(target.values).rooms[keep], keepBefore);
    assert.deepEqual(stateOf(target.values).rooms[viaPost], postBefore);

    const second = await api.call(token, `/admin/rooms/${viaPost}/delete`, {}, 200);
    assert.equal(second.roomId, viaPost);
    await api.call(token, `/admin/rooms/${viaPost}`, undefined, 404);
    assert.deepEqual(await ids(), [keep]);
    assert.equal((await api.call(token, `/admin/rooms/${keep}`)).room.roomId, keep);
    assert.deepEqual(stateOf(target.values).rooms[keep], keepBefore);

    const audits = adminAudits(target.values);
    assert.equal(audits.filter(entry => entry.action === 'room_deleted' && entry.roomId === viaDelete).length, 1);
    assert.equal(audits.filter(entry => entry.action === 'room_deleted' && entry.roomId === viaPost).length, 1);
  });

  it('管理员清除单个用户：会话即时失效、无关牛牛计时不受影响', async t => {
    const target = await startCloud(t);
    const api = client(target);
    const { token: admin } = await api.call(null, '/admin/login', { username: 'fixture-admin', password: adminPassword });
    await api.call(admin, '/admin/reset', {});
    const names = ['测试甲', '测试乙', '测试丙', '测试丁', '测试戊'];
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    for (const name of names) {
      const created = await api.call(null, '/auth/register', {
        name, password: 'fixture-pass-123', inviteCode: '520saima',
      }, 201);
      ids[name] = created.user.id;
      tokens[name] = (await api.call(null, '/auth/login', { name, password: 'fixture-pass-123' })).token;
    }
    const createAs = async (name: string, gameType: GameType) =>
      (await api.call(tokens[name], '/rooms', {
        gameType, config: configs[gameType], name: `${gameType}-${name}`,
      }, 201)).room.id as string;
    const join = (name: string, roomId: string) =>
      api.call(tokens[name], '/game/join', { roomId, role: 'player' });
    const ready = (name: string, roomId: string, requestId: string) =>
      api.call(tokens[name], '/game/action', { roomId, type: 'PLAYER_READY', payload: { ready: true }, requestId });

    const involved = await createAs('测试甲', 'zhajinhua'); // 测试丙参与，测试甲存活
    await join('测试丙', involved);
    const nnDing = await createAs('测试乙', 'niuniu'); // 测试丁参与，测试乙存活
    await api.call(tokens['测试丁'], '/game/join', { roomId: nnDing, role: 'player' });
    await ready('测试乙', nnDing, 'ready-yi-ding');
    await api.call(tokens['测试丁'], '/game/action', {
      roomId: nnDing, type: 'PLAYER_READY', payload: { ready: true }, requestId: 'ready-ding',
    });
    const nnWu = await createAs('测试戊', 'niuniu'); // 测试丁未参与，仍在进行中
    await api.call(tokens['测试乙'], '/game/join', { roomId: nnWu, role: 'player' });
    await ready('测试戊', nnWu, 'ready-wu');
    await api.call(tokens['测试乙'], '/game/action', {
      roomId: nnWu, type: 'PLAYER_READY', payload: { ready: true }, requestId: 'ready-yi-wu',
    });
    const deadline = (roomId: string) => stateOf(target.values).rooms[roomId].phaseDeadline as number | undefined;
    assert.equal((await api.call(admin, `/admin/rooms/${nnDing}`)).room.phase, 'grab_banker');
    assert.equal((await api.call(admin, `/admin/rooms/${nnWu}`)).room.phase, 'grab_banker');
    const dingDeadlineBefore = deadline(nnDing)!;
    const wuDeadlineBefore = deadline(nnWu)!;
    assert.ok(dingDeadlineBefore > Date.now());
    assert.ok(wuDeadlineBefore > Date.now());

    // DELETE /admin/users/:userId —— 删除未参与牛牛房的测试丙
    const removed = await send(target, admin, 'DELETE', `/admin/users/${ids['测试丙']}`);
    assert.equal(removed.status, 200);
    assert.equal(removed.body.userId, ids['测试丙']);
    assert.equal((await api.call(admin, '/admin/users')).users.some((user: any) => user.id === ids['测试丙']), false);
    await api.call(tokens['测试丙'], '/auth/me', undefined, 401);
    await api.call(null, '/auth/login', { name: '测试丙', password: 'fixture-pass-123' }, 401);
    assert.equal((await api.call(admin, `/admin/rooms/${involved}`)).room.roomId, involved);
    assert.equal((await api.call(tokens['测试甲'], `/game/state?roomId=${involved}`)).state.roomId, involved);
    assert.equal(deadline(nnDing), dingDeadlineBefore);
    assert.equal(deadline(nnWu), wuDeadlineBefore);
    assert.equal(adminAudits(target.values).filter(entry =>
      entry.action === 'user_deleted' && entry.metadata.userId === ids['测试丙']).length, 1);

    // POST /admin/users/:userId/delete —— 删除在牛牛房seat 中的测试丁
    const dingBeforeRound2 = deadline(nnDing)!;
    const wuBeforeRound2 = deadline(nnWu)!;
    const removed2 = await api.call(admin, `/admin/users/${ids['测试丁']}/delete`, {}, 200);
    assert.equal(removed2.userId, ids['测试丁']);
    assert.equal((await api.call(admin, '/admin/users')).users.some((user: any) => user.id === ids['测试丁']), false);
    await api.call(tokens['测试丁'], '/auth/me', undefined, 401);
    await api.call(null, '/auth/login', { name: '测试丁', password: 'fixture-pass-123' }, 401);
    const accelerated = deadline(nnDing)!;
    assert.ok(accelerated <= dingBeforeRound2);
    assert.equal(deadline(nnWu), wuBeforeRound2);
    assert.equal((await api.call(admin, `/admin/rooms/${nnDing}`)).room.roomId, nnDing);
    assert.equal((await api.call(tokens['测试乙'], `/game/state?roomId=${nnDing}`)).state.roomId, nnDing);
    assert.equal(adminAudits(target.values).filter(entry =>
      entry.action === 'user_deleted' && entry.metadata.userId === ids['测试丁']).length, 1);
  });
});
