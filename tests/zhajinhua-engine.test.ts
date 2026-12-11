import assert from 'node:assert/strict';
import crypto, { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { describe, it, type TestContext } from 'node:test';
import ts from 'typescript';
import * as cloud from '../cloud-deploy-release-v32-admin/cloud-functions/_shared/roomManager.js';
import type { ZhajinhuaState } from '../frontend/src/types.js';
import { createDatabase, type SessionUser } from '../src/db.js';
import { RoomManager } from '../src/game/roomManager.js';
import type { RoomAction, RoomRole, ZhajinhuaConfig } from '../src/game/roomTypes.js';

const ids = Array.from({ length: 12 }, (_, index) => index + 1);
const suits = ['diamond', 'club', 'heart', 'spade'];
const deck = suits.flatMap(suit => Array.from({ length: 13 }, (_, index) => suit + '-' + (index + 1)));
const originalRandomInt = crypto.randomInt;

function fixedDeal(t: TestContext, hands: string[][]) {
  const prefix = hands.flat();
  assert.equal(new Set(prefix).size, prefix.length);
  const expected = [...prefix, ...deck.filter(card => !prefix.includes(card))];
  const working = [...deck];
  const swaps = new Map<number, number>();
  for (let index = deck.length - 1; index > 0; index--) {
    const other = working.indexOf(expected[index]!);
    assert.ok(other >= 0 && other <= index);
    swaps.set(index + 1, other);
    [working[index], working[other]] = [working[other]!, working[index]!];
  }
  t.mock.method(crypto, 'randomInt', (max: number) => swaps.get(max) ?? originalRandomInt(max));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
}

function setup(t: TestContext, target: '本地' | '云端', config: Partial<ZhajinhuaConfig> = {}) {
  let now = 100_000;
  t.mock.method(Date, 'now', () => now);
  const users = ids.map(id => ({ id, username: '金花牌友' + id, balance: 1000 }));
  const user = (id: number) => users[id - 1] as SessionUser;
  type Play = (id: number, type: string, payload?: RoomAction['payload'], requestId?: string) => Promise<unknown>;
  type Ledger = { amount: number; detail: Record<string, number> }[];
  if (target === '云端') {
    let root = { schemaVersion: 2, nextRoomId: 1, nextGameId: 1, users, rooms: {}, activity: [], ledger: [] };
    const { roomId } = cloud.createRoom(root, user(1), '炸金花测试桌', now, { gameType: 'zhajinhua', config });
    const play: Play = async (id, type, payload = {}, requestId = randomUUID()) => {
      cloud.refreshPresence(root, id, now, roomId);
      cloud.runDueTimeouts(root, now, roomId);
      return cloud.applyActionOnce(root, user(id), { type, payload, requestId }, now, roomId);
    };
    return {
      play,
      join: async (id: number, role?: RoomRole) => {
        cloud.runDueTimeouts(root, now, roomId);
        const member = cloud.joinGame(root, user(id), now, roomId, role);
        cloud.runDueTimeouts(root, now, roomId);
        return member.role;
      },
      view: (id: number) => JSON.parse(JSON.stringify(cloud.toClientState(root, id, now, roomId))) as ZhajinhuaState,
      advance: async (ms: number) => { now += ms; cloud.runDueTimeouts(root, now, roomId); },
      rawCards: () => Object.values(root.rooms[roomId].lastRound.seats).flatMap((seat: any) => seat.cards.map(card => card.id)) as string[],
      reload: () => { root = JSON.parse(JSON.stringify(root)); },
      ledger: () => root.ledger as Ledger,
      accountBalances: () => root.users.map(row => row.balance),
    };
  }
  const db = createDatabase(':memory:');
  t.after(() => db.close());
  for (const row of users) db.prepare("INSERT INTO users(id,username,password_hash,balance) VALUES (?,?,'unused',?)").run(row.id, row.username, row.balance);
  let rooms = new RoomManager(db);
  const { room } = rooms.create(user(1), { name: '炸金花测试桌', gameType: 'zhajinhua', config });
  const play: Play = (id, type, payload = {}, requestId = randomUUID()) => rooms.action(room.id, user(id), { type, payload, requestId });
  return {
    play,
    join: async (id: number, role: RoomRole = 'player') => (await rooms.join(room.id, user(id), role)).role,
    view: (id: number) => JSON.parse(JSON.stringify(rooms.view(room.id, id))) as ZhajinhuaState,
    advance: async (ms: number) => { now += ms; await rooms.runDueTimeouts(() => {}); },
    rawCards: () => {
      const snapshot = rooms.engine(room.id).snapshot() as import('../src/game/modes/zhajinhua/engine.js').ZhajinhuaGame;
      return Object.values(snapshot.lastRound!.seats).flatMap(seat => seat.cards.map(card => card.id));
    },
    reload: () => { rooms = new RoomManager(db); },
    ledger: () => (db.prepare("SELECT amount,detail_json FROM ledger WHERE type='zhajinhua_settlement'").all() as { amount: number; detail_json: string }[])
      .map(({ amount, detail_json }) => ({ amount, detail: JSON.parse(detail_json) })) as Ledger,
    accountBalances: () => (db.prepare('SELECT balance FROM users ORDER BY id').all() as Array<{ balance: number }>).map(row => row.balance),
  };
}

type Fixture = ReturnType<typeof setup>;
const expectStatus = (status: number) => (error: unknown) => error instanceof Error && 'status' in error && error.status === status;
const member = (state: ZhajinhuaState, userId: number) => state.players.find(player => player.id === String(userId))!;
const seat = (state: ZhajinhuaState, userId: number) => state.seats.find(player => player.playerId === String(userId))!;
const result = (state: ZhajinhuaState, userId: number) => state.roundResults!.find(row => row.userId === String(userId))!;

function hidden(state: ZhajinhuaState) {
  for (const seat of state.seats) {
    assert.deepEqual(seat.cards, { hidden: true });
    assert.equal(seat.handType, undefined);
  }
}

function faces(state: ZhajinhuaState, userId: number, type?: ZhajinhuaSeatHand) {
  const entry = seat(state, userId);
  assert.ok(Array.isArray(entry.cards));
  assert.equal(entry.cards.length, 3);
  assert.equal(entry.handType, type);
}
type ZhajinhuaSeatHand = NonNullable<ZhajinhuaState['seats'][number]['handType']>;

async function start(game: Fixture, players: number[]) {
  for (const userId of players.slice(1)) await game.join(userId);
  for (const userId of players) await game.play(userId, 'PLAYER_READY', { ready: true });
  assert.equal(game.view(players[0]!).phase, 'betting_turn');
}

for (const target of ['本地', '云端'] as const) {
  describe(target + '炸金花房间', () => {
    for (let count = 2; count <= 10; count++) {
      it(count + ' 人全员准备开局，底注从零记账且不重复发牌', async t => {
        const game = setup(t, target);
        for (const id of ids.slice(1, count)) assert.equal(await game.join(id), 'player');
        assert.equal(await game.join(12, 'spectator'), 'spectator');
        if (count === 10) assert.equal(await game.join(11), 'spectator');
        assert.ok(game.view(1).players.every(player => player.beans === 0));
        for (let id = 1; id < count; id++) await game.play(id, 'PLAYER_READY', { ready: true });
        assert.equal(game.view(1).phase, 'waiting');
        await game.play(count, 'PLAYER_READY', { ready: true });
        const active = game.view(1);
        assert.equal(active.phase, 'betting_turn');
        assert.equal(active.turnPlayerId, '1');
        assert.equal(active.remainingMs, 30_000);
        assert.equal(active.pot, count * 2);
        assert.equal(active.seats.length, count);
        assert.ok(active.players.filter(row => row.role === 'player').every(row => row.beans === -2));
        hidden(active);
        hidden(game.view(12));
        assert.equal(new Set(game.rawCards()).size, count * 3);
      });
    }

    it('按入座顺序轮转首家，跳过离桌及离线座位，重载后继续', async t => {
      const game = setup(t, target, { maxRounds: 1, bonusAmount: 0 });
      await start(game, [1, 4, 2, 3]);
      for (const id of [1, 4, 2, 3]) {
        assert.equal(game.view(1).turnPlayerId, String(id));
        await game.play(id, 'ZJH_CALL');
      }
      game.reload();
      for (const id of [1, 4, 2, 3]) await game.play(id, 'PLAYER_READY');
      assert.equal(game.view(1).firstPlayerId, '4');
      for (const id of [4, 2, 3, 1]) await game.play(id, 'ZJH_CALL');
      await game.play(2, 'LEAVE_ROOM');
      await game.play(1, 'LEAVE_ROOM');
      for (const id of [4, 3]) await game.play(id, 'PLAYER_READY');
      assert.equal(game.view(4).firstPlayerId, '3');
      assert.equal(game.view(4).completedRounds, 2);
    });

    it('首轮禁比，从第二轮按闷开和明开收费，并隔离比较双方手牌', async t => {
      fixedDeal(t, [
        ['spade-9', 'heart-9', 'club-9'], ['diamond-6', 'diamond-7', 'diamond-8'],
        ['spade-2', 'heart-4', 'club-7'], ['heart-12', 'club-12', 'diamond-2'],
      ]);
      const game = setup(t, target, { bonusAmount: 0 });
      await start(game, [1, 2, 3, 4]);
      await game.join(5, 'spectator');
      await assert.rejects(game.play(1, 'ZJH_COMPARE', { targetId: '2' }), expectStatus(409));
      await assert.rejects(game.play(3, 'ZJH_CALL'), expectStatus(409));
      await game.play(2, 'ZJH_LOOK');
      faces(game.view(2), 2);
      hidden(game.view(1));
      await game.play(1, 'ZJH_CALL');
      assert.equal(game.view(1).pot, 10);
      await game.play(2, 'ZJH_CALL');
      assert.equal(game.view(1).pot, 14);
      await game.play(3, 'ZJH_CALL');
      await game.play(4, 'ZJH_CALL');
      assert.equal(game.view(1).bettingRound, 2);
      await assert.rejects(game.play(1, 'ZJH_COMPARE', { targetId: 5 }), expectStatus(400));
      await assert.rejects(game.play(1, 'ZJH_COMPARE', { targetId: '1' }), expectStatus(400));
      await game.play(1, 'ZJH_COMPARE', { targetId: '3' }, 'compare-free-on-retry');
      await game.play(1, 'ZJH_COMPARE', { targetId: '3' }, 'compare-free-on-retry');
      // 闷开按 2× 当前闷注收费：底分 2 → 闷开 4 豆。
      assert.equal(game.view(1).actions.at(-1)?.amount, 4);
      assert.equal(game.view(1).pot, 22);
      assert.equal(seat(game.view(4), 3).status, 'compared_out');
      hidden(game.view(4));
      hidden(game.view(5));
      await game.play(2, 'ZJH_COMPARE', { targetId: 4 });
      // 明开仍按 4× 当前闷注收费：底分 2 → 明开 8 豆。
      assert.equal(game.view(1).actions.at(-1)?.amount, 8);
      assert.equal(game.view(1).pot, 30);
      assert.equal(game.view(1).bettingRound, 3);
      await game.play(1, 'ZJH_FOLD');
      const final = game.view(4);
      assert.deepEqual(final.winnerIds, ['2']);
      faces(final, 1, 'leopard');
      faces(final, 2, 'straight_flush');
      faces(final, 3, 'high_card');
      faces(final, 4, 'pair');
      hidden(game.view(5));
      assert.equal(result(final, 2).net, 16);
      assert.equal(final.roundResults!.reduce((sum, row) => sum + row.net, 0), 0);
    });

    it('加注取整后后手按新闷注计费，无业务上限但拒绝整数溢出', async t => {
      const game = setup(t, target, { bonusAmount: 0 });
      await start(game, [1, 2]);
      await game.play(1, 'ZJH_LOOK');
      await assert.rejects(game.play(1, 'ZJH_RAISE', { amount: Number.MAX_SAFE_INTEGER }), expectStatus(409));
      assert.equal(game.view(1).pot, 4);
      await game.play(1, 'ZJH_RAISE', { amount: 1_000_003 });
      assert.equal(game.view(2).currentUnit, 500_002);
      await game.play(2, 'ZJH_RAISE', { amount: 600_000 });
      assert.equal(game.view(2).currentUnit, 600_000);
      await game.play(1, 'ZJH_CALL');
      assert.equal(game.view(2).pot, 2_800_007);
      await game.play(2, 'ZJH_CALL');
      assert.equal(game.view(2).bettingRound, 3);
      assert.equal(game.view(2).phase, 'betting_turn');
    });

    it('单注上限用闷注向下取整，明开仍按 4× 收费', async t => {
      fixedDeal(t, [['spade-9', 'heart-9', 'club-9'], ['spade-2', 'heart-4', 'club-7']]);
      const game = setup(t, target, { maxSingleBet: 7, bonusAmount: 0 });
      await start(game, [1, 2]);
      await assert.rejects(game.play(1, 'ZJH_RAISE', { amount: 4 }), expectStatus(400));
      await game.play(1, 'ZJH_RAISE', { amount: 3 });
      await game.play(2, 'ZJH_LOOK');
      await assert.rejects(game.play(2, 'ZJH_RAISE', { amount: 8 }), expectStatus(400));
      await game.play(2, 'ZJH_RAISE', { amount: 7 });
      assert.equal(game.view(1).currentUnit, 4);
      await game.play(1, 'ZJH_CALL');
      await game.play(2, 'ZJH_COMPARE', { targetId: '1' });
      assert.equal(game.view(1).actions.at(-1)?.amount, 16);
      assert.equal(game.view(1).pot, 34);
    });

    it('同牌力发起者出局，出局玩家无需完成剩余动作', async t => {
      fixedDeal(t, [
        ['heart-1', 'heart-13', 'heart-9'], ['spade-1', 'spade-13', 'spade-9'], ['spade-4', 'heart-4', 'club-2'],
      ]);
      const game = setup(t, target, { baseScore: 1, maxRounds: 2, bonusAmount: 0 });
      await start(game, [1, 2, 3]);
      for (const id of [1, 2, 3]) await game.play(id, 'ZJH_CALL');
      await game.play(1, 'ZJH_COMPARE', { targetId: '2' });
      assert.equal(seat(game.view(2), 1).status, 'compared_out');
      await game.play(2, 'ZJH_CALL');
      await game.play(3, 'ZJH_CALL');
      assert.equal(game.view(1).endReason, 'showdown');
      assert.deepEqual(game.view(1).winnerIds, ['2']);
    });

    it('达到最大轮数时平分底池，并从首家起发完余豆', async t => {
      fixedDeal(t, [
        ['heart-1', 'heart-13', 'heart-9'], ['spade-1', 'spade-13', 'spade-9'], ['spade-4', 'heart-4', 'club-2'],
      ]);
      const tie = setup(t, target, { baseScore: 1, maxRounds: 1, bonusAmount: 0 });
      await start(tie, [1, 2, 3]);
      await tie.play(1, 'ZJH_CALL');
      await tie.play(2, 'ZJH_CALL');
      await tie.play(3, 'ZJH_RAISE', { amount: 2 });
      const final = tie.view(1);
      assert.equal(final.endReason, 'showdown');
      assert.deepEqual(final.winnerIds, ['1', '2']);
      assert.deepEqual(final.roundResults!.map(row => row.potAward), [4, 3, 0]);
      assert.deepEqual(final.roundResults!.map(row => row.net), [2, 1, -3]);
      faces(final, 3, 'pair');
    });

    it('弃牌者、被 235 吃掉的豹子及不战而胜的顺金同时有喜，逐人收付并写入账本', async t => {
      fixedDeal(t, [
        ['spade-9', 'heart-9', 'club-9'], ['spade-2', 'heart-3', 'club-5'],
        ['diamond-10', 'diamond-11', 'diamond-12'], ['spade-4', 'heart-4', 'club-4'],
      ]);
      const game = setup(t, target, { bonusAmount: 10 });
      await start(game, [1, 2, 3, 4]);
      await game.join(5, 'spectator');
      for (const id of [1, 2, 3, 4]) await game.play(id, 'ZJH_CALL');
      await game.play(1, 'ZJH_COMPARE', { targetId: '2' });
      assert.equal(seat(game.view(2), 1).status, 'compared_out');
      await game.play(2, 'ZJH_FOLD');
      await game.play(3, 'ZJH_LOOK');
      await game.play(3, 'ZJH_CALL');
      await game.play(4, 'ZJH_FOLD');
      const final = game.view(2);
      assert.deepEqual(final.winnerIds, ['3']);
      assert.deepEqual(final.bonusIds, ['1', '3', '4']);
      assert.deepEqual(final.roundResults!.map(row => row.bonusReceived), [30, 0, 30, 30]);
      assert.deepEqual(final.roundResults!.map(row => row.bonusPaid), [20, 30, 20, 20]);
      assert.deepEqual(final.roundResults!.map(row => row.net), [2, -34, 26, 6]);
      faces(final, 1, 'leopard');
      faces(final, 3, 'straight_flush');
      faces(final, 4, 'leopard');
      const spectator = game.view(5);
      hidden(spectator);
      assert.deepEqual(spectator.roundResults, final.roundResults);
      assert.deepEqual(spectator.bonusIds, final.bonusIds);
      assert.equal(game.ledger().length, 4);
      assert.deepEqual(game.ledger().map(row => row.detail.bonusNet), [10, -30, 10, 10]);
      assert.equal(game.ledger().reduce((sum, row) => sum + row.amount, 0), 0);
      assert.ok(game.accountBalances().every(balance => balance === 1000));
      await assert.rejects(game.play(2, 'DISSOLVE_ROOM'), expectStatus(target === '本地' ? 403 : 400));
      await game.play(1, 'DISSOLVE_ROOM', {}, 'dissolve');
      await game.play(1, 'DISSOLVE_ROOM', {}, 'dissolve');
      const dissolved = game.view(5);
      hidden(dissolved);
      assert.equal(dissolved.summary?.rounds, 1);
      assert.equal(dissolved.summary?.totalNet, 0);
      assert.deepEqual(dissolved.summary?.entries.map(row => row.net), [26, 6, 2, -34]);
      assert.ok(dissolved.summary?.entries.every(row => row.roundsPlayed === 1));
    });

    it('小豹子输给大豹子仍有喜，首轮看过牌的大豹子不能收喜钱', async t => {
      fixedDeal(t, [['spade-4', 'heart-4', 'club-4'], ['spade-9', 'heart-9', 'club-9']]);
      const game = setup(t, target);
      await start(game, [1, 2]);
      await game.play(1, 'ZJH_CALL');
      await game.play(2, 'ZJH_LOOK');
      await game.play(2, 'ZJH_CALL');
      await game.play(1, 'ZJH_COMPARE', { targetId: '2' });
      assert.deepEqual(game.view(2).winnerIds, ['2']);
      assert.deepEqual(game.view(2).bonusIds, ['1']);
      assert.equal(result(game.view(2), 1).bonusNet, 10);
    });

    it('首轮闷牌后不战而胜自动亮牌；未完成首轮行动的豹子不算有喜', async t => {
      fixedDeal(t, [['spade-4', 'heart-4', 'club-4'], ['spade-9', 'heart-9', 'club-9']]);
      const game = setup(t, target);
      await start(game, [1, 2]);
      await game.play(1, 'ZJH_FOLD');
      const early = game.view(2);
      assert.deepEqual(early.winnerIds, ['2']);
      assert.deepEqual(early.bonusIds, ['1']);
      faces(early, 1, 'leopard');
      faces(early, 2, 'leopard');
      for (const id of [1, 2]) await game.play(id, 'PLAYER_READY');
      await game.play(2, 'ZJH_CALL');
      await game.play(1, 'ZJH_FOLD');
      assert.deepEqual(game.view(1).winnerIds, ['2']);
      assert.deepEqual(game.view(1).bonusIds, ['1', '2']);
    });

    it('看牌不重置 30 秒时限，懒补以原截止时间连续弃牌并只结算一次', async t => {
      const game = setup(t, target, { bonusAmount: 0 });
      await start(game, [1, 2, 3, 4]);
      await game.advance(29_999);
      await game.play(1, 'ZJH_LOOK');
      assert.equal(game.view(1).remainingMs, 1);
      await game.advance(1);
      assert.equal(seat(game.view(1), 1).status, 'folded');
      assert.equal(game.view(1).turnPlayerId, '2');
      await game.advance(30_123);
      assert.equal(game.view(3).turnPlayerId, '3');
      assert.equal(game.view(3).remainingMs, 29_877);
      await game.advance(29_877);
      await game.advance(30_000);
      assert.deepEqual(game.view(1).winnerIds, ['4']);
      assert.equal(game.view(1).roundResults!.length, 4);
      assert.equal(game.ledger().length, 4);
      assert.deepEqual(game.view(1).actions.filter(event => event.type === 'timeout').map(event => event.playerId), ['1', '2', '3']);
    });

    it('重载恢复有效轮次、底池、动作幂等与截止时间，拒绝过期行动号', async t => {
      const game = setup(t, target, { bonusAmount: 0 });
      await start(game, [1, 2]);
      await game.play(1, 'ZJH_CALL', { round: 1, turnNumber: 1 }, 'persisted-call');
      await game.advance(5_000);
      game.reload();
      await game.play(1, 'ZJH_CALL', { round: 1, turnNumber: 1 }, 'persisted-call');
      assert.equal(game.view(2).pot, 6);
      assert.equal(game.view(2).remainingMs, 25_000);
      await game.play(2, 'ZJH_CALL', { round: 1, turnNumber: 2 });
      await assert.rejects(game.play(1, 'ZJH_CALL', { round: 1, turnNumber: 1 }), expectStatus(409));
      assert.equal(game.view(1).pot, 8);
      await game.advance(30_000);
      assert.deepEqual(game.view(1).winnerIds, ['2']);
      assert.deepEqual(game.view(1).roundResults!.map(row => row.net), [-4, 4]);
      assert.equal(game.ledger().length, 2);
    });

    it('局中入房只旁观，结算后入座但上局牌面仍隐藏；主动离桌弃牌并释放座位', async t => {
      const game = setup(t, target, { bonusAmount: 0 });
      await start(game, [1, 2, 3]);
      assert.equal(await game.join(4), 'spectator');
      assert.equal(member(game.view(4), 4).pendingSeat, true);
      assert.equal(seat(game.view(4), 4), undefined);
      await game.play(1, 'ZJH_LOOK');
      hidden(game.view(4));
      await assert.rejects(game.play(4, 'ZJH_LOOK'), expectStatus(403));
      await assert.rejects(game.play(1, 'DISSOLVE_ROOM'), expectStatus(409));
      await game.play(3, 'LEAVE_ROOM');
      assert.equal(seat(game.view(1), 3).status, 'folded');
      assert.equal(game.view(1).turnPlayerId, '1');
      await game.play(1, 'ZJH_FOLD');
      const newSeat = game.view(4);
      assert.equal(member(newSeat, 4).role, 'player');
      assert.equal(member(newSeat, 4).beans, 0);
      assert.equal(seat(newSeat, 4).inRound, false);
      hidden(newSeat);
      for (const id of [1, 2]) await game.play(id, 'PLAYER_READY');
      assert.equal(game.view(4).phase, 'settled');
      await game.play(4, 'PLAYER_READY');
      assert.equal(game.view(4).phase, 'betting_turn');
      assert.equal(game.view(4).round, 2);
      assert.equal(seat(game.view(4), 4).inRound, true);
    });
  });
}

it('炸金花云端 rules、engine、view 与本地 TypeScript 编译结果一致', () => {
  for (const name of ['rules', 'engine', 'view']) {
    const source = readFileSync(new URL('../src/game/modes/zhajinhua/' + name + '.ts', import.meta.url), 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext } });
    const cloudSource = readFileSync(new URL('../cloud-deploy-release-v32-admin/cloud-functions/_shared/modes/zhajinhua/' + name + '.js', import.meta.url), 'utf8');
    assert.equal(cloudSource.replace(/\r\n/g, '\n'), compiled.outputText, name);
  }
});
