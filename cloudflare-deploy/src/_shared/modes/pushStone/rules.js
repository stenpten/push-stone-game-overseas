import { randomInt } from 'node:crypto';

export const GATES = ['tian', 'chu', 'mo'];
export const POSITIONS = ['chu', 'tian', 'mo', 'banker'];
const red = new Set(['heart', 'diamond']);

export function createDeck() {
  const suits = ['spade', 'heart', 'club', 'diamond'];
  return Array.from({ length: 8 }, (_, index) => index + 3)
    .flatMap((rank) => suits.map((suit) => ({ id: `${suit}-${rank}`, rank, suit })));
}

// Unbiased Fisher-Yates. Production calls use crypto.randomInt; tests may inject a deterministic source.
export function shuffle(items, randomIndex = (upperExclusive) => randomInt(upperExclusive)) {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const target = randomIndex(index + 1);
    if (!Number.isSafeInteger(target) || target < 0 || target > index) throw new Error('随机数源返回了无效下标');
    [result[index], result[target]] = [result[target], result[index]];
  }
  return result;
}

export function secureIndex(upperExclusive) {
  if (!Number.isSafeInteger(upperExclusive) || upperExclusive <= 0) throw new Error('随机范围无效');
  return randomInt(upperExclusive);
}

export function isBomb(pair) {
  return pair.length === 2 && pair[0].rank === pair[1].rank && red.has(pair[0].suit) === red.has(pair[1].suit);
}

export function pairStrength(pair) {
  if (pair.length !== 2) throw new Error('两张牌才能组成一组');
  if (isBomb(pair)) return { kind: 'bomb', primary: pair[0].rank, high: pair[0].rank };
  return { kind: 'normal', primary: (pair[0].rank + pair[1].rank) % 10, high: Math.max(pair[0].rank, pair[1].rank) };
}

export function compareStrength(left, right) {
  if (left.kind !== right.kind) return left.kind === 'bomb' ? 1 : -1;
  if (left.primary !== right.primary) return Math.sign(left.primary - right.primary);
  if (left.kind === 'normal' && left.high !== right.high) return Math.sign(left.high - right.high);
  return 0;
}

export function buildHand(cards, firstPairIds) {
  if (cards.length !== 4 || new Set(cards.map((card) => card.id)).size !== 4) throw new Error('手牌必须是四张不重复实体牌');
  if (!Array.isArray(firstPairIds) || firstPairIds.length !== 2 || new Set(firstPairIds).size !== 2) throw new Error('必须选择两张不重复的牌');
  const first = firstPairIds.map((id) => cards.find((card) => card.id === id));
  if (first.some((card) => !card)) throw new Error('所选牌不在当前手牌中');
  const selected = new Set(firstPairIds);
  const second = cards.filter((card) => !selected.has(card.id));
  const firstStrength = pairStrength(first);
  const secondStrength = pairStrength(second);
  return compareStrength(firstStrength, secondStrength) <= 0
    ? { head: first, tail: second, headStrength: firstStrength, tailStrength: secondStrength }
    : { head: second, tail: first, headStrength: secondStrength, tailStrength: firstStrength };
}

export function compareGateToBanker(gate, banker) {
  const head = compareStrength(gate.headStrength, banker.headStrength);
  const tail = compareStrength(gate.tailStrength, banker.tailStrength);
  if (head > 0 && tail > 0) return 'gate';
  if (head <= 0 && tail <= 0) return 'banker';
  return 'draw';
}

export function gateBeatsBanker(gate, banker) {
  return compareGateToBanker(gate, banker) === 'gate';
}

export function firstPosition(cutRank) {
  if (!Number.isInteger(cutRank) || cutRank < 3 || cutRank > 10) throw new Error('切牌点数必须为 3 至 10');
  return POSITIONS[(cutRank - 2) % POSITIONS.length];
}

export function canCannonAtCutRank(cutRank) {
  return cutRank === 5 || cutRank === 9;
}

export function validateRoundDeal(currentCount, amount) {
  if (!Number.isInteger(amount) || amount < 1 || amount > 4) throw new Error('每轮张数必须为 1 至 4');
  if (currentCount < 0 || currentCount >= 4 || amount > 4 - currentCount) throw new Error(`本轮最多还能发 ${4 - currentCount} 张`);
}
