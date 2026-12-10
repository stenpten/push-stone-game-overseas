import assert from 'node:assert/strict';
import { randomUUID, randomInt } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it, type TestContext } from 'node:test';
import ts from 'typescript';
import { createSession } from '../src/auth.js';
import { createDatabase, type SessionUser } from '../src/db.js';
import { RoomManager } from '../src/game/roomManager.js';
import { createApp } from '../src/server.js';
import { evaluateHand } from '../src/game/modes/niuniu/rules.js';
import type { RoomAction } from '../src/game/roomTypes.js';
import type { NiuniuState } from '../frontend/src/types.js';
import * as cloud from '../cloud-deploy-release-v32-admin/cloud-functions/_shared/roomManager.js';

const ids = Array.from({ length: 12 }, (_, index) => index + 1);
const config = { baseScore: 10, maxGrabMultiplier: 3, betMultipliers: [1, 2, 4, 8], enableSpecialHands: true };
type Play = (id: number, type: string, payload?: Record<string, unknown>, requestId?: string) => Promise<unknown>;

function setup(t: TestContext, target: '本地' | '云端', settings = config) {
  let now = 100_000;
  t.mock.method(Date, 'now', () => now);
  const users = ids.map(id => ({ id, username: '牌友' + id, balance: 1000 }));
  const user = (id: number) => users[id - 1] as SessionUser;
  if (target === '云端') {
    const root = { schemaVersion: 2, nextRoomId: 1, nextGameId: 1, users, rooms: {}, activity: [], ledger: [] };
    const room = cloud.createRoom(root, user(1), '牛牛测试桌', now, { gameType: 'niuniu', config: settings });
    const id = room.roomId;
    const play: Play = async (player, type, payload = {}, requestId = randomUUID()) => {
      cloud.refreshPresence(root, player, now, id);
      cloud.runDueTimeouts(root, now, id);
      return cloud.applyActionOnce(root, user(player), { type, payload, requestId }, now, id);
    };
    return {
      play, join: async (player: number, role?: 'spectator') => cloud.joinGame(root, user(player), now, id, role).role,
      view: (player: number) => JSON.parse(JSON.stringify(cloud.toClientState(root, player, now, id))) as NiuniuState,
      advance: async (ms: number) => { now += ms; cloud.runDueTimeouts(root, now, id); },
      ledger: () => root.ledger,
      accountBalances: () => users.map(row => row.balance),
    };
  }
  const db = createDatabase(':memory:');
  t.after(() => db.close());
  for (const row of users) db.prepare("INSERT INTO users(id,username,password_hash,balance) VALUES (?,?,'unused',?)").run(row.id, row.username, row.balance);
  const rooms = new RoomManager(db);
  const id = rooms.create(user(1), { name: '牛牛测试桌', gameType: 'niuniu', config: settings }).room.id;
  const play: Play = (player, type, payload = {}, requestId = randomUUID()) => rooms.action(id, user(player), { type, payload, requestId });
  return {
    play, join: async (player: number, role?: 'spectator') => (await rooms.join(id, user(player), role ?? 'player')).role,
    view: (player: number) => JSON.parse(JSON.stringify(rooms.view(id, player))) as NiuniuState,
    advance: async (ms: number) => { now += ms; await rooms.runDueTimeouts(() => {}); },
    ledger: () => db.prepare("SELECT amount,balance_after FROM ledger WHERE type='niuniu_settlement'").all() as Array<{ amount: number; balance_after: number }>,
    accountBalances: () => (db.prepare('SELECT balance FROM users WHERE id<=12 ORDER BY id').all() as Array<{ balance: number }>).map(row => row.balance),
  };
}

function hidden(state: NiuniuState) {
  for (const seat of state.seats) {
    assert.deepEqual(seat.cards, { hidden: true });
    assert.equal(seat.hand, undefined);
  }
  assert.ok(!JSON.stringify(state).includes('"deck"'));
}

function faces(state: NiuniuState, player: number, expected: number) {
  const cards = state.seats.find(seat => seat.playerId === String(player))?.cards;
  assert.ok(Array.isArray(cards));
  assert.equal(cards.length, expected);
  return cards;
}

function expectStatus(status: number) {
  return (error: unknown) => (error as { status?: number }).status === status;
}

for (const target of ['本地', '云端'] as const) {
  describe(target + '抢庄牛牛房间', () => {
    for (const count of ids.slice(1, 10)) {
      it(count + ' 人全部准备才开局，发足实体牌且互相隔离', async t => {
        const game = setup(t, target);
        const players = ids.slice(0, count);
        await game.join(12, 'spectator');
        await game.play(1, 'PLAYER_READY', { ready: true });
        assert.equal(game.view(1).phase, 'waiting');
        for (const id of players.slice(1)) await game.join(id);
        if (count === 10) assert.equal(await game.join(11), 'spectator');
        for (const id of players.slice(1, -1)) await game.play(id, 'PLAYER_READY', { ready: true });
        assert.equal(game.view(1).phase, 'waiting');
        await game.play(count, 'PLAYER_READY', { ready: true });
        assert.equal(game.view(1).phase, 'grab_banker');
        assert.equal(game.view(1).countdown, 15);
        hidden(game.view(12));
        for (const id of players) {
          const state = game.view(id);
          faces(state, id, 4);
          for (const seat of state.seats.filter(row => row.playerId !== String(id))) assert.deepEqual(seat.cards, { hidden: true });
          assert.ok(state.players.every(player => player.beans === 0));
          assert.ok(state.seats.every(seat => seat.hand === undefined));
        }
        await game.advance(30_000);
        assert.equal(game.view(1).phase, 'show_cards');
        const allCards = players.flatMap(id => faces(game.view(id), id, 5));
        assert.equal(new Set(allCards.map(card => card.id)).size, count * 5);
        hidden(game.view(12));
      });
    }

    it('整数记账范围不足时在发牌前拒绝开局', async t => {
      const game = setup(t, target, { ...config, baseScore: Number.MAX_SAFE_INTEGER });
      await game.join(2);
      await game.play(1, 'PLAYER_READY', { ready: true });
      await assert.rejects(game.play(2, 'PLAYER_READY', { ready: true }), /安全记账范围/);
      assert.equal(game.view(1).phase, 'waiting');
      hidden(game.view(1));
      assert.ok(game.view(1).players.every(player => player.beans === 0));
    });

    it('逐阶段推进，15 秒到期托管，补牌前仅自己可看四张', async t => {
      const game = setup(t, target);
      await game.join(2);
      await game.join(3, 'spectator');
      await game.play(1, 'PLAYER_READY');
      await game.play(2, 'PLAYER_READY');
      await assert.rejects(game.play(3, 'NN_GRAB_BANKER', { multiplier: 3 }), expectStatus(403));
      await assert.rejects(game.play(1, 'DISSOLVE_ROOM'), expectStatus(409));
      await assert.rejects(game.play(1, 'NN_GRAB_BANKER', { multiplier: 4 }), expectStatus(400));
      await game.advance(14_999);
      assert.equal(game.view(1).phase, 'grab_banker');
      await game.advance(1);
      const betting = game.view(1);
      assert.equal(betting.phase, 'player_bet');
      assert.equal(betting.bankerMultiplier, 1);
      assert.deepEqual(betting.bankerCandidates, ['1', '2']);
      assert.ok(betting.seats.every(seat => seat.grabMultiplier === 0));
      faces(betting, 1, 4);
      assert.deepEqual(betting.seats[1]?.cards, { hidden: true });
      hidden(game.view(3));
      await assert.rejects(game.play(Number(betting.bankerId), 'NN_BET', { multiplier: 1 }), expectStatus(409));
      await game.advance(14_999);
      assert.equal(game.view(1).phase, 'player_bet');
      await game.advance(1);
      assert.equal(game.view(1).phase, 'show_cards');
      assert.equal(game.view(1).seats.find(seat => seat.playerId !== betting.bankerId)?.betMultiplier, 1);
      assert.deepEqual(faces(game.view(1), 1, 5).slice(0, 4), faces(betting, 1, 4));
      assert.ok(game.view(1).seats[0]?.hand);
      assert.deepEqual(game.view(1).seats[1]?.cards, { hidden: true });
      await game.play(2, 'NN_SHOW');
      faces(game.view(1), 2, 5);
      assert.deepEqual(game.view(2).seats[0]?.cards, { hidden: true });
      hidden(game.view(3));
      await game.advance(14_999);
      assert.equal(game.view(1).phase, 'show_cards');
      await game.advance(1);
      assert.equal(game.view(1).phase, 'settled');
      assert.ok(game.view(1).seats.every(seat => seat.shown && !seat.ready));
      hidden(game.view(3));
      assert.equal(game.view(3).pairResults?.length, 1);
      assert.equal(game.view(3).roundResults?.reduce((sum, row) => sum + row.net, 0), 0);
    });

    it('同最高倍只从并列玩家中安全随机选庄', async t => {
      const game = setup(t, target);
      // Each valid random index maps to one candidate.
      let requested = -1;
      const draw = t.mock.method(crypto, 'randomInt', (max: number) => {
        if (requested >= 0) { assert.equal(max, 2); return requested; }
        return randomIntBeforeMock(max);
      });
      syncBuiltinESMExports();
      t.after(() => { draw.mock.restore(); syncBuiltinESMExports(); });
      await game.join(2);
      await game.join(3);
      for (let choice = 0; choice < 2; choice++) {
        requested = -1;
        for (const player of [1, 2, 3]) await game.play(player, 'PLAYER_READY', { ready: true });
        await game.play(1, 'NN_GRAB_BANKER', { multiplier: 2 });
        await game.play(2, 'NN_GRAB_BANKER', { multiplier: 3 });
        requested = choice;
        await game.play(3, 'NN_GRAB_BANKER', { multiplier: 3 });
        const state = game.view(1);
        assert.deepEqual(state.bankerCandidates, ['2', '3']);
        assert.equal(state.bankerId, String(choice + 2));
        assert.equal(state.bankerMultiplier, 3);
        requested = -1;
        await game.advance(30_000);
      }
    });

    it('取消准备阻止开局，离线成员不阻塞其余在线玩家', async t => {
      const game = setup(t, target);
      await game.join(2);
      await game.join(3);
      await game.play(1, 'PLAYER_READY', { ready: true });
      await game.play(1, 'PLAYER_READY', { ready: false });
      await game.play(2, 'PLAYER_READY', { ready: true });
      await game.advance(30_000);
      await game.join(1);
      await game.join(2);
      await game.play(1, 'PLAYER_READY', { ready: true });
      assert.equal(game.view(1).phase, 'waiting');
      await game.advance(15_000);
      const state = game.view(1);
      assert.equal(state.phase, 'grab_banker');
      assert.equal(state.players.find(player => player.id === '3')?.online, false);
      assert.deepEqual(state.seats.filter(seat => seat.inRound).map(seat => seat.playerId), ['1', '2']);
    });

    it('局中来客先脱敏旁观，结算后入座，下一局准备后才收到手牌', async t => {
      const game = setup(t, target);
      await game.join(2);
      await game.play(1, 'PLAYER_READY', { ready: true });
      await game.play(2, 'PLAYER_READY', { ready: true });
      assert.equal(await game.join(3), 'spectator');
      assert.equal(game.view(3).players.find(player => player.isSelf)?.pendingSeat, true);
      hidden(game.view(3));
      await assert.rejects(game.play(3, 'PLAYER_READY'), expectStatus(403));
      await game.advance(45_000);
      assert.equal(game.view(3).phase, 'settled');
      assert.equal(game.view(3).players.find(player => player.isSelf)?.role, 'player');
      hidden(game.view(3));
      for (const id of [1, 2, 3]) await game.join(id);
      await game.play(1, 'PLAYER_READY', { ready: true });
      await game.play(2, 'PLAYER_READY', { ready: true });
      assert.equal(game.view(1).phase, 'settled');
      await game.play(3, 'PLAYER_READY', { ready: true });
      assert.equal(game.view(3).round, 2);
      faces(game.view(3), 3, 4);
    });

    it('按赢家牌型结算全额正负分，多局累计严格零和及幂等解散', async t => {
      const game = setup(t, target);
      await game.join(2);
      await game.join(3);
      await game.join(4, 'spectator');
      const totals = [0, 0, 0];
      for (let round = 1; round <= 2; round++) {
        await game.play(1, 'PLAYER_READY', { ready: true });
        await game.play(2, 'PLAYER_READY', { ready: true });
        await game.play(3, 'PLAYER_READY', { ready: true });
        for (const id of [1, 2, 3]) await game.play(id, 'NN_GRAB_BANKER', { multiplier: id === 1 ? 3 : 0 });
        assert.equal(game.view(2).bankerId, '1');
        await assert.rejects(game.play(2, 'NN_BET', { multiplier: 5 }), expectStatus(400));
        await game.play(2, 'NN_BET', { multiplier: 2 });
        await game.play(3, 'NN_BET', { multiplier: 8 });
        for (const id of [1, 2, 3]) await game.play(id, 'NN_SHOW', {}, 'show-' + round);
        await game.play(3, 'NN_SHOW', {}, 'show-' + round);
        const result = game.view(1);
        assert.equal(result.phase, 'settled');
        assert.equal(result.completedRounds, round);
        for (const pair of result.pairResults!) {
          const winner = evaluateHand(faces(result, Number(pair.winnerId), 5), true);
          assert.equal(pair.amount, 10 * 3 * (pair.playerId === '2' ? 2 : 8) * winner.multiplier);
          const net = result.roundResults?.find(row => row.userId === pair.playerId)?.net;
          assert.equal(net, pair.winnerId === '1' ? -pair.amount : pair.amount);
        }
        assert.ok(result.roundResults!.some(row => row.net < 0));
        assert.ok(result.roundResults!.some(row => row.net > 0));
        assert.equal(result.roundResults!.reduce((sum, row) => sum + row.net, 0), 0);
        for (const row of result.roundResults!) totals[Number(row.userId) - 1]! += row.net;
        for (const player of result.players.filter(row => row.role === 'player')) assert.equal(player.beans, totals[Number(player.id) - 1]);
      }
      assert.ok(game.accountBalances().every(balance => balance === 1000));
      if (target === '本地') {
        const ledger = game.ledger();
        assert.equal(ledger.length, 6);
        assert.equal(ledger.reduce((sum, row) => sum + row.amount, 0), 0);
      }
      await assert.rejects(game.play(2, 'DISSOLVE_ROOM'), expectStatus(400));
      await game.play(1, 'DISSOLVE_ROOM', {}, 'dissolve');
      await game.play(1, 'DISSOLVE_ROOM', {}, 'dissolve');
      const final = game.view(4);
      hidden(final);
      assert.equal(final.summary?.rounds, 2);
      assert.equal(final.summary?.totalNet, 0);
      assert.deepEqual(final.summary?.entries.map(row => row.net), [...totals].sort((a, b) => b - a));
      assert.ok(final.summary?.entries.every(row => row.roundsPlayed === 2));
    });
  });
}

const randomIntBeforeMock = randomInt;

it('云端牛牛核心模块与 TypeScript 源码的编译结果一致', () => {
  for (const name of ['engine', 'rules', 'view']) {
    const source = readFileSync(new URL('../src/game/modes/niuniu/' + name + '.ts', import.meta.url), 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext } });
    const cloudSource = readFileSync(new URL('../cloud-deploy-release-v32-admin/cloud-functions/_shared/modes/niuniu/' + name + '.js', import.meta.url), 'utf8');
    assert.equal(cloudSource.replace(/\r\n/g, '\n'), compiled.outputText, name);
  }
});

it('本地 REST 动作和 Socket.IO 广播按各自身份返回同一局的隔离视图', async t => {
  const db = createDatabase(':memory:');
  const { httpServer, close } = createApp({ db });
  t.after(() => close());
  await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  const url = '127.0.0.1:' + (httpServer.address() as { port: number }).port;
  for (const id of [1, 2, 3]) db.prepare("INSERT INTO users(id,username,password_hash,balance) VALUES (?,?,'x',1000)").run(id, '接口牌友' + id);
  const sessions = [1, 2, 3].map(id => createSession(db, id));
  const call = async (id: number, path: string, body?: object) => {
    const response = await fetch('http://' + url + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + sessions[id - 1], 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    assert.ok(response.ok, await response.clone().text());
    return response.json();
  };
  const { room } = await call(1, '/rooms', { gameType: 'niuniu' });
  await call(2, '/game/join', { roomId: room.id });
  await call(3, '/game/join', { roomId: room.id, role: 'spectator' });

  const socket = new WebSocket('ws://' + url + '/socket.io/?EIO=4&transport=websocket');
  t.after(() => socket.close());
  const states: NiuniuState[] = [];
  let acknowledge!: () => void;
  const socketAck = new Promise<void>(resolve => { acknowledge = resolve; });
  socket.addEventListener('message', ({ data }) => {
    const packet = String(data);
    if (packet.startsWith('0')) socket.send('40' + JSON.stringify({ token: sessions[1], roomId: room.id }));
    else if (packet === '2') socket.send('3');
    else if (packet.startsWith('42')) {
      const [event, state] = JSON.parse(packet.slice(2));
      if (event === 'game:state') {
        states.push(state);
        if (states.length === 1) {
          const action: RoomAction = { type: 'PLAYER_READY', payload: { ready: true }, requestId: 'socket-ready' };
          socket.send('421' + JSON.stringify(['game:action', action]));
        }
      }
    } else if (packet.startsWith('431')) acknowledge();
  });
  await Promise.race([socketAck, new Promise((_, reject) => {
    const timeout = setTimeout(() => reject(new Error('Socket.IO 未响应')), 3000);
    t.after(() => clearTimeout(timeout));
  })]);
  const { state } = await call(1, '/game/action', { roomId: room.id, type: 'PLAYER_READY', payload: { ready: true }, requestId: 'rest-ready' });
  assert.equal(state.phase, 'grab_banker');
  faces(state, 1, 4);
  const spectator = await call(3, '/game/state?roomId=' + room.id);
  hidden(spectator.state);
  for (let retry = 0; retry < 30 && states.at(-1)?.phase !== 'grab_banker'; retry++) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const broadcast = states.at(-1)!;
  faces(broadcast, 2, 4);
  assert.deepEqual(broadcast.seats[0]?.cards, { hidden: true });
});
