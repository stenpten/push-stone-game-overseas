import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { hashPassword } from '../src/auth.js';
import { createDatabase, type GameDatabase } from '../src/db.js';
import { GameEngine } from '../src/game/engine.js';
import { toClientState } from '../src/game/view.js';
import { buildHand, type Card, type Suit } from '../src/game/rules.js';

const databases: GameDatabase[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

const card = (rank: number, suit: Suit): Card => ({ id: `${suit}-${rank}`, rank, suit });

function setup() {
  const db = createDatabase(':memory:');
  databases.push(db);
  for (const [name, balance] of [['庄家', 1000], ['闲甲', 1000], ['闲乙', 1000], ['旁观', 1000]] as const) {
    db.prepare('INSERT INTO users(username,password_hash,balance) VALUES (?,?,?)').run(name, hashPassword('abcdefgh'), balance);
  }
  return { db, engine: new GameEngine(db) };
}

async function openBetting(engine: GameEngine) {
  await engine.join(1, '庄家'); await engine.join(2, '闲甲'); await engine.join(3, '闲乙'); await engine.join(4, '旁观');
  await engine.startGame(1); await engine.setLimit(1, 300);
}

describe('GameEngine 服务器原子校验与持久结算', () => {
  it('创建者固定为庄家且不再开放随机庄家报名', async () => {
    const { engine } = setup();
    await assert.rejects(engine.startGame(1), /请先进入房间/);
    await engine.join(1, '庄家'); await engine.join(2, '闲甲');
    await engine.startGame(1);
    assert.equal(engine.publicState(1).phase, 'limit_setting');
    assert.equal(engine.publicState(1).ownerId, 1);
    assert.equal(engine.publicState(1).bankerId, 1);
    assert.deepEqual(engine.publicState(1).bankerCandidates, [1]);
    assert.equal(engine.publicState(1).roomName, '推大十好友局');
    await assert.rejects(engine.volunteerBanker(2), /房主固定为庄家/);
    await assert.rejects(engine.startGame(2), /已经开始|只有房主/);
  });

  it('庄家无余额限制，可设置高于账户余额的任意正整数上限', async () => {
    const { engine } = setup();
    await engine.join(1, '庄家'); await engine.join(2, '闲甲'); await engine.startGame(1);
    await assert.doesNotReject(engine.setLimit(1, 50000));
    assert.equal(engine.publicState(1).limit, 50000);
  });

  it('原子限制累计下注，允许同一玩家同门多次下注并累计冻结余额', async () => {
    const { db, engine } = setup(); await openBetting(engine);
    await engine.placeBet(2, 'tian', 100); await engine.placeBet(2, 'tian', 50); await engine.placeBet(2, 'chu', 50);
    await assert.rejects(engine.placeBet(3, 'mo', 101), /超过庄家累计接注上限/);
    assert.equal((db.prepare('SELECT balance FROM users WHERE id=2').get() as { balance: number }).balance, 800);
    assert.deepEqual(db.prepare('SELECT gate,amount FROM bets WHERE user_id=2 ORDER BY gate').all(), [{ gate: 'chu', amount: 50 }, { gate: 'tian', amount: 150 }]);
    assert.equal((db.prepare("SELECT COUNT(*) count FROM ledger WHERE user_id=2 AND type='bet_locked'").get() as { count: number }).count, 3);
  });

  it('只有一人能抢切牌；庄家和未下注玩家被拒绝', async () => {
    const { engine } = setup(); await openBetting(engine);
    await engine.placeBet(2, 'tian', 100); await engine.placeBet(3, 'tian', 100); await engine.closeBetting(1);
    await assert.rejects(engine.claimCut(1), /庄家不能抢切牌/);
    await assert.rejects(engine.claimCut(4), /有效下注/);
    const results = await Promise.allSettled([engine.claimCut(2), engine.claimCut(3)]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  });

  it('主动离开释放未完成切牌权但保留下注', async () => {
    const { db, engine } = setup(); await openBetting(engine);
    await engine.placeBet(2, 'tian', 100); await engine.placeBet(3, 'tian', 100); await engine.closeBetting(1);
    await engine.claimCut(2); await engine.leave(2); await engine.claimCut(3);
    assert.equal(engine.publicState(3).cutOwnerId, 3);
    assert.equal((db.prepare('SELECT COUNT(*) count FROM bets WHERE user_id=2').get() as { count: number }).count, 1);
  });

  it('异常掉线暂停并在重连后恢复完整状态', async () => {
    const { engine } = setup(); await openBetting(engine);
    await engine.placeBet(2, 'tian', 100); await engine.closeBetting(1); await engine.disconnect(2);
    assert.equal(engine.publicState(1).paused, true);
    await assert.rejects(engine.claimCut(2), /等待重连/);
    await engine.reconnect(2, '闲甲');
    assert.equal(engine.publicState(2).paused, false);
    assert.equal(engine.publicState(2).bets.length, 1);
  });

  it('切牌玩家断线时到期解除暂停，唯一门位无人拆牌也能自动结算', async () => {
    const { engine } = setup();
    await openBetting(engine);
    await engine.placeBet(2, 'tian', 100);
    await engine.closeBetting(1);
    await engine.claimCut(2);
    await engine.disconnect(2);
    const timeout = async () => {
      const deadline = engine.snapshot().phaseDeadline!;
      assert.ok(Number.isFinite(deadline));
      assert.equal(await engine.runDueTimeout(deadline), true);
    };
    await timeout();
    assert.equal(engine.snapshot().phase, 'deal_choice');
    await timeout();
    assert.equal(engine.snapshot().phase, 'gate_selection');
    await timeout();
    assert.equal(engine.snapshot().phase, 'settled');
    assert.equal(engine.snapshot().phaseDeadline, undefined);
  });

  it('无人抢切牌超时后自动切牌', async () => {
    const { engine } = setup(); await openBetting(engine);
    await engine.placeBet(2, 'tian', 100); await engine.closeBetting(1);
    const deadline = engine.publicState(1).phaseDeadline!;
    assert.equal(await engine.runDueTimeout(deadline + 1), true);
    assert.equal(engine.publicState(1).phase, 'deal_choice');
    assert.ok(engine.publicState(1).cutRank! >= 3);
  });

  it('打炮只允许切牌点数 5 或 9，并先给庄家四张', async () => {
    const { engine } = setup(); await openBetting(engine);
    await engine.placeBet(2, 'tian', 100); await engine.closeBetting(1);
    const mutableState = (engine as any).state;
    mutableState.phase = 'deal_choice';
    mutableState.cutRank = 4;
    mutableState.firstPosition = 'mo';
    await assert.rejects(engine.chooseMode(1, 'cannon'), /切牌点数为 5 或 9/);
    mutableState.cutRank = 5;
    mutableState.firstPosition = 'banker';
    await engine.chooseMode(1, 'cannon');
    const cannon = engine.publicState(1);
    assert.equal(cannon.hands.banker.length, 4);
    assert.equal(cannon.hands.chu.length, 0);
  });

  it('普通发牌后庄闲同步拆牌，庄家锁牌前看不到闲牌、锁牌后可见', async () => {
    const { db, engine } = setup(); await openBetting(engine);
    await engine.placeBet(2, 'tian', 100); await engine.closeBetting(1); await engine.claimCut(2); await engine.cut(2, 1);
    await engine.chooseMode(1, 'normal'); await engine.dealRound(1, 4);
    assert.equal(engine.publicState(1).phase, 'gate_selection');

    const bankerView = toClientState(engine.publicState(1), 1, db);
    assert.ok(Object.values(bankerView.gates).every((gate: any) => gate.hand.cards.every((item: any) => item.hidden)));
    for (const viewerId of [2, 3, 4]) {
      const state = engine.publicState(viewerId);
      assert.ok(state.hands.tian.every((item) => item.rank > 0));
      assert.ok(state.hands.chu.every((item) => item.rank > 0));
      assert.ok(state.hands.mo.every((item) => item.rank > 0));
      assert.ok(state.hands.banker.every((item) => item.rank === 0));
    }

    await engine.claimSelector(2, 'tian');
    const selectorState = engine.publicState(2);
    const ids = selectorState.hands.tian.slice(0, 2).map((item) => item.id);
    await assert.rejects(engine.submitCombination(2, 'tian', [ids[0]!, ids[0]!]), /不重复/);
    await assert.rejects(engine.submitCombination(2, 'tian', [ids[0]!, '伪造牌']), /不在当前手牌/);

    const bankerCards = engine.publicState(1).hands.banker;
    await engine.submitCombination(1, 'banker', bankerCards.slice(0, 2).map((item) => item.id));
    const lockedBankerView = engine.publicState(1);
    assert.equal(lockedBankerView.phase, 'gate_selection');
    assert.ok(lockedBankerView.hands.tian.every((item) => item.rank > 0));
    assert.ok(lockedBankerView.hands.chu.every((item) => item.rank > 0));
    assert.ok(lockedBankerView.hands.mo.every((item) => item.rank > 0));

    await engine.submitCombination(2, 'tian', ids);
    assert.equal(engine.publicState(1).phase, 'settled');
  });

  it('旁观者在普通发牌、锁牌、结算和解散时只收到牌背及公开结果', async () => {
    const { db, engine } = setup(); await openBetting(engine);
    await engine.leave(4);
    await engine.join(4, '旁观', 'spectator');
    await engine.placeBet(2, 'tian', 100);
    await engine.closeBetting(1); await engine.claimCut(2); await engine.cut(2, 1);
    await engine.chooseMode(1, 'normal'); await engine.dealRound(1, 2);
    function checkHands() {
      const view = engine.view(4);
      for (const hand of [view.bankerHand, ...Object.values(view.gates).map(gate => gate.hand)]) {
        assert.equal(hand.hidden, true);
        assert.deepEqual(hand.cards, Array.from({ length: hand.dealtCount }, () => ({ hidden: true })));
        assert.equal('head' in hand || 'tail' in hand, false);
      }
      return view;
    }
    assert.equal(checkHands().bankerHand.dealtCount, 2);
    await engine.dealRound(1, 2);
    const banker = engine.publicState(1).hands.banker.slice(0, 2).map(card => card.id);
    await engine.submitCombination(1, 'banker', banker);
    assert.equal(checkHands().bankerHand.locked, true);
    await engine.claimSelector(2, 'tian');
    const gate = engine.publicState(2).hands.tian.slice(0, 2).map(card => card.id);
    await engine.submitCombination(2, 'tian', gate);
    const result = checkHands();
    assert.equal(result.phase, 'settled');
    assert.equal(result.roundResults?.length, 2);
    assert.equal(result.roundResults?.reduce((total, entry) => total + entry.net, 0), 0);
    await engine.dissolve(1);
    assert.deepEqual(checkHands().roundResults, result.roundResults);
    db.close();
  });

  it('本局结算遇到相等牌力时按庄家胜结算', async () => {
    const { db } = setup();
    const bankerCards = [card(3, 'spade'), card(10, 'heart'), card(5, 'club'), card(9, 'diamond')];
    const gateCards = [card(3, 'heart'), card(10, 'club'), card(5, 'diamond'), card(9, 'spade')];
    const state = JSON.parse((db.prepare('SELECT state_json FROM games WHERE id=1').get() as { state_json: string }).state_json);
    Object.assign(state, {
      phase: 'gate_selection', bankerId: 1, ownerId: 1,
      players: { 1: { userId: 1, username: '庄家', connected: true, left: false }, 2: { userId: 2, username: '闲甲', connected: true, left: false } },
      bets: [{ userId: 2, username: '闲甲', gate: 'tian', amount: 100, settled: false }], totalBet: 100,
      hands: { chu: [], tian: gateCards, mo: [], banker: bankerCards },
      combinations: { banker: buildHand(bankerCards, bankerCards.slice(0, 2).map((item) => item.id)) },
      selectors: { tian: 2 }, bankerRevealed: false, gateCardsRevealed: {}, results: {},
    });
    db.prepare('UPDATE users SET balance=900 WHERE id=2').run();
    db.prepare("INSERT INTO bets(game_id,user_id,gate,amount) VALUES (1,2,'tian',100)").run();
    db.prepare('UPDATE games SET state_json=? WHERE id=1').run(JSON.stringify(state));
    const engine = new GameEngine(db);
    await engine.submitCombination(2, 'tian', gateCards.slice(0, 2).map((item) => item.id));
    assert.equal(engine.publicState(2).results.tian, 'banker');
    assert.deepEqual(db.prepare('SELECT id,balance FROM users WHERE id IN (1,2) ORDER BY id').all(), [{ id: 1, balance: 1000 }, { id: 2, balance: 900 }]);
    assert.equal(engine.publicState(1).bankerNet, 100);
    assert.equal(toClientState(engine.publicState(1), 1, db).bankerNet, 100);
    assert.deepEqual(db.prepare('SELECT result,net FROM bets WHERE user_id=2').get(), { result: 'loss', net: -100 });
  });

  it('存在未结算下注时禁止庄家解散房间', async () => {
    const { engine } = setup(); await openBetting(engine);
    await engine.placeBet(2, 'tian', 100);
    await assert.rejects(engine.dissolve(1), /未结算下注/);
    assert.notEqual(engine.publicState(1).phase, 'dissolved');
  });

  it('结算幂等：同一笔下注只记一次并严格 1:1', async () => {
    const { db, engine } = setup(); await openBetting(engine);
    await engine.placeBet(2, 'tian', 100); await engine.closeBetting(1); await engine.claimCut(2); await engine.cut(2, 1);
    await engine.chooseMode(1, 'normal'); await engine.dealRound(1, 4);
    const bankerCards = engine.publicState(1).hands.banker;
    await engine.submitCombination(1, 'banker', bankerCards.slice(0, 2).map((card) => card.id));
    await engine.claimSelector(2, 'tian');
    const gateCards = engine.publicState(2).hands.tian;
    await engine.submitCombination(2, 'tian', gateCards.slice(0, 2).map((card) => card.id));
    const balanceAfter = db.prepare('SELECT id,balance FROM users WHERE id IN (1,2) ORDER BY id').all();
    await assert.rejects(engine.submitCombination(2, 'tian', gateCards.slice(0, 2).map((card) => card.id)));
    assert.deepEqual(db.prepare('SELECT id,balance FROM users WHERE id IN (1,2) ORDER BY id').all(), balanceAfter);
    assert.equal((db.prepare('SELECT COUNT(*) count FROM bets WHERE settled=1').get() as { count: number }).count, 1);
    assert.equal((db.prepare("SELECT COUNT(*) count FROM ledger WHERE type LIKE '%commission%' OR type LIKE '%fee%'").get() as { count: number }).count, 0);
  });

  it('下一局继承房主与庄家，第 2 局不丢失 ownerId/bankerId', async () => {
    const { engine } = setup(); await openBetting(engine);
    await engine.placeBet(2, 'tian', 100); await engine.closeBetting(1);
    await engine.claimCut(2); await engine.cut(2, 1);
    await engine.chooseMode(1, 'normal'); await engine.dealRound(1, 4);
    const bankerCards = engine.publicState(1).hands.banker;
    await engine.submitCombination(1, 'banker', bankerCards.slice(0, 2).map((card) => card.id));
    await engine.claimSelector(2, 'tian');
    const gateCards = engine.publicState(2).hands.tian;
    await engine.submitCombination(2, 'tian', gateCards.slice(0, 2).map((card) => card.id));
    assert.equal(engine.publicState(1).phase, 'settled');

    await engine.nextRound(1);
    const next = engine.publicState(1);
    assert.equal(next.round, 2);
    assert.equal(next.ownerId, 1);
    assert.equal(next.bankerId, 1);
    assert.deepEqual(next.bankerCandidates, [1]);
    assert.equal(next.phase, 'waiting');
  });

  it('首次发牌未选模式超时后按普通模式自动发满四张', async () => {
    const { engine } = setup(); await openBetting(engine);
    await engine.placeBet(2, 'tian', 100); await engine.closeBetting(1);

    const cutDeadline = engine.publicState(1).phaseDeadline!;
    assert.equal(await engine.runDueTimeout(cutDeadline + 1), true);
    const afterCut = engine.publicState(1);
    assert.equal(afterCut.phase, 'deal_choice');
    assert.equal(afterCut.mode, undefined);
    const dealDeadline = afterCut.phaseDeadline!;
    assert.ok(dealDeadline > Date.now());

    assert.equal(await engine.runDueTimeout(dealDeadline + 1), true);
    const afterDeal = engine.publicState(1);
    assert.equal(afterDeal.phase, 'gate_selection');
    assert.equal(afterDeal.mode, 'normal');
    assert.equal(afterDeal.hands.banker.length, 4);
    for (const gate of ['chu', 'tian', 'mo'] as const) assert.equal(afterDeal.hands[gate].length, 4);
  });

  it('平局时退还本金且本金净额为 0', async () => {
    const { db } = setup();
    const bankerCards = [card(4, 'spade'), card(6, 'heart'), card(4, 'diamond'), card(5, 'club')];
    const gateCards = [card(5, 'spade'), card(6, 'heart'), card(4, 'spade'), card(4, 'heart')];
    const state = JSON.parse((db.prepare('SELECT state_json FROM games WHERE id=1').get() as { state_json: string }).state_json);
    Object.assign(state, {
      phase: 'gate_selection', bankerId: 1, ownerId: 1,
      players: { 1: { userId: 1, username: '庄家', connected: true, left: false }, 2: { userId: 2, username: '闲甲', connected: true, left: false } },
      bets: [{ userId: 2, username: '闲甲', gate: 'tian', amount: 100, settled: false }], totalBet: 100,
      hands: { chu: [], tian: gateCards, mo: [], banker: bankerCards },
      combinations: { banker: buildHand(bankerCards, ['spade-4', 'heart-6']) },
      selectors: { tian: 2 }, bankerRevealed: false, gateCardsRevealed: {}, results: {},
    });
    db.prepare('UPDATE users SET balance=900 WHERE id=2').run();
    db.prepare("INSERT INTO bets(game_id,user_id,gate,amount) VALUES (1,2,'tian',100)").run();
    db.prepare('UPDATE games SET state_json=? WHERE id=1').run(JSON.stringify(state));
    const engine = new GameEngine(db);

    await engine.submitCombination(2, 'tian', ['spade-5', 'heart-6']);
    assert.equal(engine.publicState(2).results.tian, 'draw');
    assert.equal((db.prepare('SELECT balance FROM users WHERE id=2').get() as { balance: number }).balance, 1000);
    assert.equal(engine.publicState(1).bankerNet, 0);
    assert.deepEqual(db.prepare('SELECT result,net FROM bets WHERE user_id=2').get(), { result: 'draw', net: 0 });
  });
});
