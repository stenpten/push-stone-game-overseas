import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildHand, canCannonAtCutRank, compareGateToBanker, compareStrength, createDeck, firstPosition, gateBeatsBanker, isBomb, pairStrength, shuffle, validateRoundDeal, type Card, type HandResult, type Suit } from '../src/game/rules.js';
import { buildHand as buildCloudHand, canCannonAtCutRank as canCloudCannonAtCutRank, compareGateToBanker as compareCloudGateToBanker, compareStrength as compareCloudStrength, firstPosition as firstCloudPosition } from '../cloud-deploy-release-v32-admin/cloud-functions/_shared/rules.js';

const card = (rank: number, suit: Suit): Card => ({ id: `${suit}-${rank}`, rank, suit });
type CardSpec = readonly [rank: number, suit: Suit];
type PairSpec = readonly [CardSpec, CardSpec];
type RuleCase = {
  id: string;
  banker: readonly [PairSpec, PairSpec];
  gate: readonly [PairSpec, PairSpec];
  relations: readonly [head: -1 | 0 | 1, tail: -1 | 0 | 1];
  expected: HandResult;
};

const pair = (first: CardSpec, second: CardSpec): PairSpec => [first, second];
const ruleCases: RuleCase[] = [
  { id: '01', banker: [pair([3, 'heart'], [9, 'spade']), pair([8, 'diamond'], [8, 'club'])], gate: [pair([3, 'diamond'], [10, 'club']), pair([8, 'heart'], [9, 'club'])], relations: [1, 1], expected: 'gate' },
  { id: '02', banker: [pair([3, 'heart'], [9, 'spade']), pair([8, 'diamond'], [9, 'club'])], gate: [pair([3, 'diamond'], [10, 'club']), pair([8, 'heart'], [9, 'heart'])], relations: [1, 0], expected: 'draw' },
  { id: '03', banker: [pair([3, 'heart'], [9, 'spade']), pair([8, 'diamond'], [8, 'club'])], gate: [pair([3, 'diamond'], [9, 'club']), pair([9, 'heart'], [8, 'spade'])], relations: [0, 1], expected: 'draw' },
  { id: '04', banker: [pair([3, 'heart'], [10, 'spade']), pair([9, 'diamond'], [9, 'club'])], gate: [pair([4, 'diamond'], [10, 'club']), pair([8, 'heart'], [9, 'spade'])], relations: [1, -1], expected: 'draw' },
  { id: '05', banker: [pair([4, 'heart'], [10, 'spade']), pair([8, 'diamond'], [9, 'club'])], gate: [pair([3, 'diamond'], [10, 'club']), pair([9, 'heart'], [9, 'spade'])], relations: [-1, 1], expected: 'draw' },
  { id: '06', banker: [pair([4, 'heart'], [10, 'spade']), pair([9, 'diamond'], [9, 'club'])], gate: [pair([4, 'diamond'], [8, 'club']), pair([8, 'heart'], [9, 'spade'])], relations: [-1, -1], expected: 'banker' },
  { id: '07', banker: [pair([3, 'heart'], [9, 'spade']), pair([8, 'diamond'], [9, 'club'])], gate: [pair([3, 'diamond'], [9, 'heart']), pair([8, 'spade'], [9, 'diamond'])], relations: [0, 0], expected: 'banker' },
  { id: '08', banker: [pair([3, 'heart'], [10, 'spade']), pair([7, 'diamond'], [9, 'club'])], gate: [pair([3, 'diamond'], [10, 'club']), pair([7, 'heart'], [8, 'spade'])], relations: [0, -1], expected: 'banker' },
  { id: '09', banker: [pair([3, 'heart'], [10, 'spade']), pair([8, 'diamond'], [9, 'club'])], gate: [pair([4, 'diamond'], [8, 'club']), pair([8, 'heart'], [9, 'spade'])], relations: [-1, 0], expected: 'banker' },
  { id: '10', banker: [pair([4, 'heart'], [6, 'spade']), pair([7, 'diamond'], [8, 'club'])], gate: [pair([3, 'diamond'], [8, 'spade']), pair([7, 'heart'], [9, 'club'])], relations: [1, 1], expected: 'gate' },
  { id: '11', banker: [pair([4, 'heart'], [8, 'spade']), pair([4, 'diamond'], [5, 'club'])], gate: [pair([3, 'diamond'], [9, 'club']), pair([10, 'heart'], [9, 'spade'])], relations: [1, 1], expected: 'gate' },
  { id: '12', banker: [pair([3, 'heart'], [9, 'spade']), pair([10, 'diamond'], [9, 'club'])], gate: [pair([3, 'diamond'], [9, 'heart']), pair([10, 'spade'], [9, 'diamond'])], relations: [0, 0], expected: 'banker' },
  { id: '13', banker: [pair([4, 'heart'], [8, 'spade']), pair([10, 'diamond'], [9, 'club'])], gate: [pair([3, 'diamond'], [10, 'club']), pair([5, 'heart'], [5, 'diamond'])], relations: [1, 1], expected: 'gate' },
  { id: '14', banker: [pair([4, 'heart'], [10, 'spade']), pair([4, 'diamond'], [5, 'club'])], gate: [pair([3, 'diamond'], [10, 'club']), pair([5, 'heart'], [5, 'diamond'])], relations: [-1, 1], expected: 'draw' },
  { id: '15', banker: [pair([4, 'heart'], [8, 'spade']), pair([5, 'heart'], [5, 'diamond'])], gate: [pair([3, 'diamond'], [10, 'club']), pair([6, 'spade'], [6, 'club'])], relations: [1, 1], expected: 'gate' },
  { id: '16', banker: [pair([3, 'heart'], [10, 'spade']), pair([7, 'heart'], [7, 'diamond'])], gate: [pair([4, 'diamond'], [10, 'club']), pair([6, 'spade'], [6, 'club'])], relations: [1, -1], expected: 'draw' },
  { id: '17', banker: [pair([4, 'heart'], [8, 'spade']), pair([6, 'heart'], [6, 'diamond'])], gate: [pair([3, 'diamond'], [10, 'club']), pair([6, 'spade'], [6, 'club'])], relations: [1, 0], expected: 'draw' },
  { id: '18', banker: [pair([3, 'heart'], [3, 'diamond']), pair([7, 'heart'], [7, 'diamond'])], gate: [pair([4, 'spade'], [4, 'club']), pair([8, 'spade'], [8, 'club'])], relations: [1, 1], expected: 'gate' },
  { id: '19', banker: [pair([4, 'heart'], [4, 'diamond']), pair([8, 'heart'], [8, 'diamond'])], gate: [pair([5, 'spade'], [5, 'club']), pair([7, 'spade'], [7, 'club'])], relations: [1, -1], expected: 'draw' },
  { id: '20', banker: [pair([5, 'heart'], [5, 'diamond']), pair([8, 'spade'], [8, 'club'])], gate: [pair([5, 'spade'], [5, 'club']), pair([8, 'heart'], [8, 'diamond'])], relations: [0, 0], expected: 'banker' },
];

function cardsFromHand(spec: RuleCase['banker']): Card[] {
  return spec.flatMap((pairSpec) => pairSpec.map(([rank, suit]) => card(rank, suit)));
}

describe('V1.0 核心牌力与发牌规则', () => {
  it('使用 3-10 四花色共 32 张且无重复牌', () => {
    const deck = createDeck();
    assert.equal(deck.length, 32);
    assert.equal(new Set(deck.map((item) => item.id)).size, 32);
    assert.deepEqual(new Set(deck.map((item) => item.rank)), new Set([3, 4, 5, 6, 7, 8, 9, 10]));
  });

  it('Fisher-Yates 每轮使用随机下标且保持整副牌唯一', () => {
    const calls: number[] = [];
    const deck = createDeck();
    const shuffled = shuffle(deck, (upper) => { calls.push(upper); return 0; });
    assert.equal(calls.length, deck.length - 1);
    assert.equal(new Set(shuffled.map((item) => item.id)).size, deck.length);
    assert.notDeepEqual(shuffled, deck);
  });

  it('按切牌点数得到正确首发位置', () => {
    const expected = new Map([
      [3, 'tian'], [4, 'mo'], [5, 'banker'], [6, 'chu'],
      [7, 'tian'], [8, 'mo'], [9, 'banker'], [10, 'chu'],
    ]);
    for (const [rank, position] of expected) {
      assert.equal(firstPosition(rank), position, `${rank} 点首发位置`);
      assert.equal(firstCloudPosition(rank), position, `${rank} 点云端首发位置`);
    }
  });

  it('只有切牌点数 5 或 9 允许庄家打炮', () => {
    for (const rank of [3, 4, 5, 6, 7, 8, 9, 10]) {
      const expected = rank === 5 || rank === 9;
      assert.equal(canCannonAtCutRank(rank), expected, `${rank} 点本地打炮资格`);
      assert.equal(canCloudCannonAtCutRank(rank), expected, `${rank} 点云端打炮资格`);
    }
  });

  it('零点低于一点，同点比较最大单牌', () => {
    assert.equal(pairStrength([card(4, 'spade'), card(6, 'heart')]).primary, 0);
    assert.ok(compareStrength(pairStrength([card(4, 'spade'), card(6, 'heart')]), pairStrength([card(3, 'spade'), card(8, 'heart')])) < 0);
    assert.ok(compareStrength(pairStrength([card(3, 'spade'), card(9, 'heart')]), pairStrength([card(4, 'spade'), card(8, 'heart')])) > 0);
    assert.ok(compareStrength(pairStrength([card(10, 'spade'), card(9, 'heart')]), pairStrength([card(4, 'spade'), card(5, 'heart')])) > 0);
  });

  it('炸弹按同数字同颜色识别且高于全部普通牌', () => {
    const redSix = [card(6, 'heart'), card(6, 'diamond')];
    const blackSix = [card(6, 'spade'), card(6, 'club')];
    assert.equal(isBomb(redSix), true);
    assert.ok(compareStrength(pairStrength(redSix), pairStrength([card(10, 'spade'), card(9, 'heart')])) > 0);
    assert.equal(compareStrength(pairStrength(redSix), pairStrength(blackSix)), 0);
  });

  it('普通组合点数和最大牌相同时不比较其他属性', () => {
    const a = pairStrength([card(3, 'spade'), card(9, 'heart')]);
    const b = pairStrength([card(3, 'diamond'), card(9, 'club')]);
    assert.equal(compareStrength(a, b), 0);
  });

  it('手选两张牌后由服务端自动确定头尾并拒绝伪造、重复选牌', () => {
    const cards = [card(3, 'spade'), card(10, 'heart'), card(5, 'club'), card(9, 'diamond')];
    const built = buildHand(cards, ['club-5', 'diamond-9']);
    assert.ok(compareStrength(built.headStrength, built.tailStrength) <= 0);
    assert.throws(() => buildHand(cards, ['spade-3', 'spade-3']), /不重复/);
    assert.throws(() => buildHand(cards, ['spade-3', 'club-8']), /不在当前手牌/);
  });

  it('逐组庄大半点：双严格大为闲赢、两组庄占优为庄赢、一胜一负为本', () => {
    const hand = (head: number, tail: number) => ({
      head: [], tail: [],
      headStrength: { kind: 'normal' as const, primary: head, high: head },
      tailStrength: { kind: 'normal' as const, primary: tail, high: tail },
    });
    const banker = hand(3, 7);
    assert.equal(compareGateToBanker(hand(4, 8), banker), 'gate');
    assert.equal(compareGateToBanker(hand(2, 6), banker), 'banker');
    assert.equal(compareGateToBanker(hand(4, 6), banker), 'draw');
    assert.equal(compareGateToBanker(hand(3, 8), banker), 'draw');
    assert.equal(compareGateToBanker(hand(2, 7), banker), 'banker');
    assert.equal(compareGateToBanker(hand(3, 7), banker), 'banker');
    assert.equal(compareGateToBanker(hand(4, 7), banker), 'draw');
    assert.equal(gateBeatsBanker(hand(4, 8), banker), true);
    assert.equal(gateBeatsBanker(hand(4, 6), banker), false);
  });

  it('20 组验收牌例在本地与云端规则中逐组一致', () => {
    for (const testCase of ruleCases) {
      const bankerCards = cardsFromHand(testCase.banker);
      const gateCards = cardsFromHand(testCase.gate);
      const banker = buildHand(bankerCards, bankerCards.slice(0, 2).map(({ id }) => id));
      const gate = buildHand(gateCards, gateCards.slice(0, 2).map(({ id }) => id));
      const cloudBanker = buildCloudHand(bankerCards, bankerCards.slice(0, 2).map(({ id }) => id));
      const cloudGate = buildCloudHand(gateCards, gateCards.slice(0, 2).map(({ id }) => id));

      assert.deepEqual(
        [Math.sign(compareStrength(gate.headStrength, banker.headStrength)), Math.sign(compareStrength(gate.tailStrength, banker.tailStrength))],
        testCase.relations,
        `本地用例 ${testCase.id} 头尾关系`,
      );
      assert.equal(compareGateToBanker(gate, banker), testCase.expected, `本地用例 ${testCase.id} 整手结果`);
      assert.deepEqual(
        [Math.sign(compareCloudStrength(cloudGate.headStrength, cloudBanker.headStrength)), Math.sign(compareCloudStrength(cloudGate.tailStrength, cloudBanker.tailStrength))],
        testCase.relations,
        `云端用例 ${testCase.id} 头尾关系`,
      );
      assert.equal(compareCloudGateToBanker(cloudGate, cloudBanker), testCase.expected, `云端用例 ${testCase.id} 整手结果`);
    }
  });

  it('已发三张不能再发两张', () => {
    assert.throws(() => validateRoundDeal(3, 2), /最多还能发 1 张/);
    assert.doesNotThrow(() => validateRoundDeal(3, 1));
  });
});
