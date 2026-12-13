import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as local from '../src/game/modes/zhajinhua/rules.js';
import * as cloud from '../cloudflare-deploy/src/_shared/modes/zhajinhua/rules.js';

function cards(ranks: number[], suits: local.Card['suit'][] = ['spade', 'heart', 'club']): local.Card[] {
  return ranks.map((rank, index) => ({ rank, suit: suits[index]!, id: suits[index] + '-' + rank }));
}

const hearts = ['heart', 'heart', 'heart'] as const;
const suits = ['spade', 'heart', 'club'] as const;
for (const [target, rules] of [['本地', local], ['云端', cloud]] as const) {
  describe(target + '炸金花规则', () => {
    it('单副牌有 52 张不同实体牌，六大牌型严格按级别排序', () => {
      const deck = rules.shuffleDeck();
      assert.equal(deck.length, 52);
      assert.equal(new Set(deck.map((card: local.Card) => card.suit + card.rank)).size, 52);
      const hands = [
        cards([2, 3, 5]), cards([2, 2, 3]), cards([2, 3, 4]),
        cards([2, 3, 5], [...hearts]), cards([2, 3, 4], [...hearts]), cards([2, 2, 2]),
      ].map(hand => rules.evaluateHand(hand, false));
      assert.deepEqual(hands.map(hand => hand.type), ['high_card', 'pair', 'straight', 'flush', 'straight_flush', 'leopard']);
      for (let i = 1; i < hands.length; i++) assert.ok(rules.compareHands(hands[i], hands[i - 1], false) > 0);
    });

    it('顺子和顺金覆盖完整顺序，地龙开关不接受 K-A-2', () => {
      for (const suite of [suits, hearts]) {
        for (const enabled of [false, true]) {
          const descending = [...Array(11)].map((_, index) => [12 - index, 13 - index, index === 0 ? 1 : 14 - index]);
          descending.splice(enabled ? 1 : descending.length, 0, [1, 2, 3]);
          const hands = descending.map(hand => rules.evaluateHand(cards(hand, [...suite]), enabled));
          for (let i = 1; i < hands.length; i++) assert.ok(rules.compareHands(hands[i - 1], hands[i], true) > 0);
          assert.equal(rules.evaluateHand(cards([13, 1, 2], [...suite]), enabled).type, suite === hearts ? 'flush' : 'high_card');
        }
      }
    });

    it('豹子比三条，金花和散牌逐张比较，对子先比对子再比散张', () => {
      const check = (a: number[], b: number[], suite = suits as readonly local.Card['suit'][]) =>
        assert.ok(rules.compareHands(rules.evaluateHand(cards(a, [...suite]), false), rules.evaluateHand(cards(b, [...suite]), false), false) > 0);
      check([1, 1, 1], [13, 13, 13]);
      check([1, 13, 9], [1, 13, 8], hearts);
      check([1, 12, 9], [1, 11, 10]);
      check([1, 1, 2], [13, 13, 1]);
      check([1, 1, 13], [1, 1, 2]);
    });

    it('235 只克制豹子且必须是散牌，全员比牌不依赖输入中三种牌的相对顺序', () => {
      const hand = (ranks: number[], flush = false) => rules.evaluateHand(cards(ranks, flush ? [...hearts] : [...suits]), false);
      const leopard = hand([1, 1, 1]);
      const mixed = hand([2, 3, 5]);
      const same = hand([2, 3, 5], true);
      const pair = hand([2, 2, 5]);
      assert.equal(mixed.special235, true);
      assert.equal(same.special235, false);
      assert.ok(rules.compareHands(mixed, leopard, true) > 0);
      assert.ok(rules.compareHands(leopard, mixed, true) < 0);
      assert.ok(rules.compareHands(mixed, leopard, false) < 0);
      assert.ok(rules.compareHands(same, leopard, true) < 0);
      assert.ok(rules.compareHands(mixed, pair, true) < 0);
      assert.ok(rules.compareHands(mixed, hand([2, 4, 5]), true) < 0);
      assert.deepEqual(rules.showdownWinners([leopard, mixed, pair], true), [1]);
      assert.deepEqual(rules.showdownWinners([pair, leopard, mixed], true), [2]);
      assert.deepEqual(rules.showdownWinners([mixed, pair], true), [1]);
    });

    it('先手同牌力判负，全员比牌平分并发完余数', () => {
      const first = rules.evaluateHand(cards([1, 13, 9]), true);
      const other = rules.evaluateHand(cards([1, 13, 9], ['club', 'spade', 'heart']), true);
      const weaker = rules.evaluateHand(cards([1, 13, 8]), true);
      assert.equal(rules.initiatorWins(first, other, true), false);
      assert.equal(rules.initiatorWins(other, first, false), false);
      assert.deepEqual(rules.showdownWinners([first, weaker, other], true), [0, 2]);
      assert.deepEqual(rules.splitPot(9, 2), [5, 4]);
      assert.deepEqual(rules.splitPot(2, 3), [1, 1, 0]);
      assert.deepEqual(rules.splitPot(Number.MAX_SAFE_INTEGER, 2), [4503599627370496, 4503599627370495]);
    });

    it('闷跟 1×、明跟 2×、闷开 2×、明开 4×，加注更新基准并校验整数及上限', () => {
      assert.equal(rules.callCost(7, false), 7);
      assert.equal(rules.callCost(7, true), 14);
      assert.equal(rules.compareCost(7, false), 14);
      assert.equal(rules.compareCost(7, true), 28);
      assert.equal(rules.compareCost(2, false), 4);
      assert.equal(rules.compareCost(2, true), 8);
      assert.equal(rules.raisedUnit(17, 7, true, 17), null);
      assert.equal(rules.raisedUnit(16, 7, true, 17), 8);
      assert.equal(rules.raisedUnit(8, 7, false, 17), 8);
      assert.equal(rules.raisedUnit(9, 7, false, 17), null);
      assert.equal(rules.raisedUnit(18, 7, true, 17), null);
      assert.equal(rules.raisedUnit(Number.MAX_SAFE_INTEGER, 7, false, null), Number.MAX_SAFE_INTEGER);
      for (const invalid of [0, -1, 7, Infinity, NaN, 8.2, '8', Number.MAX_SAFE_INTEGER + 1]) {
        assert.equal(rules.raisedUnit(invalid, 7, false, null), null);
      }
      assert.equal(rules.raisedUnit(14, 7, true, null), null);
    });

    it('只有第一轮行动完成时处于闷牌的顺金和豹子可以触发有喜', () => {
      const leopard = rules.evaluateHand(cards([13, 13, 13]), false);
      const straightFlush = rules.evaluateHand(cards([1, 2, 3], [...hearts]), false);
      const flush = rules.evaluateHand(cards([1, 2, 4], [...hearts]), false);
      assert.equal(rules.hasBonus(leopard, true, 9), true);
      assert.equal(rules.hasBonus(straightFlush, true, 9), true);
      assert.equal(rules.hasBonus(flush, true, 9), false);
      assert.equal(rules.hasBonus(leopard, true, 0), false);
      assert.equal(rules.hasBonus(leopard, undefined, 9), false);
      assert.equal(rules.hasBonus(leopard, false, 9), false);
    });
  });
}
