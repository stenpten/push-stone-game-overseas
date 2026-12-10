import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as local from '../src/game/modes/niuniu/rules.js';
import * as cloud from '../cloud-deploy-release-v32-admin/cloud-functions/_shared/modes/niuniu/rules.js';
import type { Card } from '../src/game/modes/niuniu/rules.js';

const suits = ['diamond', 'club', 'heart', 'spade'] as const;
function hand(ranks: number[], fixedSuit?: Card['suit']): Card[] {
  return ranks.map((rank, index) => {
    const suit = fixedSuit ?? suits[index % suits.length]!;
    return { id: suit + '-' + rank, rank, suit };
  });
}

const levels: Array<[string, number, Card[]]> = [
  ['no_niu', 1, hand([1, 1, 2, 2, 3])],
  ...Array.from({ length: 9 }, (_, index): [string, number, Card[]] => {
    const point = index + 1;
    return ['niu_' + point, point >= 7 ? 2 : 1, hand([1, 2, 7, 10, point])];
  }),
  ['niu_niu', 3, hand([1, 2, 7, 10, 10])],
  ['straight_niu', 4, hand([6, 7, 8, 9, 10])],
  ['five_flower', 4, hand([11, 12, 13, 11, 12])],
  ['flush_niu', 5, hand([1, 2, 3, 4, 8], 'heart')],
  ['full_house_niu', 5, hand([2, 2, 2, 3, 3])],
  ['bomb_niu', 6, hand([4, 4, 4, 4, 3])],
  ['five_small', 8, hand([1, 1, 2, 2, 3])],
];

for (const [name, rules] of [['本地', local], ['云端', cloud as typeof local]] as const) {
  describe(name + '抢庄牛牛牌型', () => {
    for (const [index, [type, multiplier, cards]] of levels.entries()) {
      it('识别 ' + type + '（' + multiplier + ' 倍）', () => {
        const score = rules.evaluateHand(cards, index >= 11);
        assert.equal(score.type, type);
        assert.equal(score.level, index + 1);
        assert.equal(score.multiplier, multiplier);
        if (score.niuIndices) {
          const total = score.niuIndices.reduce((sum, cardIndex) => sum + Math.min(cards[cardIndex]!.rank, 10), 0);
          assert.equal(new Set(score.niuIndices).size, 3);
          assert.equal(total % 10, 0);
        } else if (index >= 1 && index <= 10) assert.fail('缺少凑牛牌索引');
        if (index >= 11) assert.ok(rules.evaluateHand(cards, false).level <= 11);
      });
    }

    it('特殊牌型可免凑十，并按优先级处理交叉牌型', () => {
      for (const index of [11, 13, 14, 15, 16]) {
        const cards = levels[index]![2];
        assert.equal(rules.evaluateHand(cards, false).type, 'no_niu');
        assert.equal(rules.evaluateHand(cards, true).niuIndices, undefined);
      }
      assert.equal(rules.evaluateHand(hand([1, 1, 1, 1, 3]), true).type, 'five_small');
      assert.equal(rules.evaluateHand(hand([11, 11, 11, 12, 12]), true).type, 'full_house_niu');
      assert.equal(rules.evaluateHand(hand([10, 11, 12, 13, 1], 'spade'), true).type, 'flush_niu');
      assert.notEqual(rules.evaluateHand(hand([2, 2, 2, 3, 3]), true).type, 'five_small');
    });

    it('顺子接受两种 A 边界并拒绝绕回顺子及重复点数', () => {
      for (const ranks of [[1, 2, 3, 4, 5], [10, 11, 12, 13, 1], [9, 10, 11, 12, 13]]) {
        assert.equal(rules.evaluateHand(hand(ranks), true).type, 'straight_niu');
      }
      for (const ranks of [[13, 1, 2, 3, 4], [1, 2, 3, 4, 4]]) {
        assert.notEqual(rules.evaluateHand(hand(ranks), true).type, 'straight_niu');
      }
    });

    it('同型最大单张按 K > Q > J > 10 > A 比较，同点按四花色排序', () => {
      const best = (rank: number, suit: Card['suit']) => rules.evaluateHand(hand([1, 2, 7, 9, rank]).map((card, index) =>
        index === 4 ? { ...card, suit } : card), false);
      const rankScores = [10, 11, 12, 13].map(rank => best(rank, 'spade'));
      assert.ok(rankScores.every(score => score.type === 'niu_9'));
      for (let index = 1; index < rankScores.length; index++) assert.ok(rules.compareHands(rankScores[index]!, rankScores[index - 1]!) > 0);
      const suitScores = suits.map(suit => best(13, suit));
      for (let index = 1; index < suitScores.length; index++) assert.ok(rules.compareHands(suitScores[index]!, suitScores[index - 1]!) > 0);
      const aceHigh = rules.evaluateHand(hand([1, 1, 2, 2, 3]), false);
      const kingHigh = rules.evaluateHand(hand([1, 1, 2, 2, 13]), false);
      assert.equal(aceHigh.level, kingHigh.level);
      assert.ok(rules.compareHands(kingHigh, aceHigh) > 0);
    });

    it('炸弹按四条、葫芦按三条排序，忽略较大的散张或对子', () => {
      const evaluate = (ranks: number[]) => rules.evaluateHand(hand(ranks), true);
      assert.ok(rules.compareHands(evaluate([6, 6, 6, 6, 2]), evaluate([5, 5, 5, 5, 13])) > 0);
      assert.ok(rules.compareHands(evaluate([6, 6, 6, 2, 2]), evaluate([5, 5, 5, 13, 13])) > 0);
    });

    it('无论庄闲谁赢都乘相同的底分、抢庄与下注倍数，并取赢家牌型倍率', () => {
      const high = rules.evaluateHand(levels[16]![2], true);
      const low = rules.evaluateHand(levels[0]![2], false);
      assert.deepEqual(rules.settlePair(high, low, 10, 3, 2), { amount: 480, net: -480, playerWins: false });
      assert.deepEqual(rules.settlePair(low, high, 10, 3, 2), { amount: 480, net: 480, playerWins: true });
    });

    it('洗出单副 52 张实体牌', () => {
      const deck = rules.shuffleDeck();
      assert.equal(deck.length, 52);
      assert.equal(new Set(deck.map(card => card.id)).size, 52);
      for (const suit of suits) {
        assert.deepEqual(deck.filter(card => card.suit === suit).map(card => card.rank).sort((a, b) => a - b),
          Array.from({ length: 13 }, (_, index) => index + 1));
      }
    });
  });
}
