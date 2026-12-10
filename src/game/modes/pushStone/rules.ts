import { randomInt } from 'node:crypto';

export const GATES = ['tian', 'chu', 'mo'] as const;
export const POSITIONS = ['chu', 'tian', 'mo', 'banker'] as const;
export type Gate = (typeof GATES)[number];
export type Position = (typeof POSITIONS)[number];
export type Suit = 'spade' | 'heart' | 'club' | 'diamond';

export interface Card {
  id: string;
  rank: number;
  suit: Suit;
}

export interface PairStrength {
  kind: 'normal' | 'bomb';
  primary: number;
  high: number;
}

export interface BuiltHand {
  head: Card[];
  tail: Card[];
  headStrength: PairStrength;
  tailStrength: PairStrength;
}

const red = new Set<Suit>(['heart', 'diamond']);

export function createDeck(): Card[] {
  const suits: Suit[] = ['spade', 'heart', 'club', 'diamond'];
  return Array.from({ length: 8 }, (_, i) => i + 3).flatMap((rank) =>
    suits.map((suit) => ({ id: `${suit}-${rank}`, rank, suit })),
  );
}

export function shuffle<T>(items: T[], randomIndex: (upperExclusive: number) => number = (upperExclusive) => randomInt(upperExclusive)): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1);
    if (!Number.isSafeInteger(j) || j < 0 || j > i) throw new Error('随机数源返回了无效下标');
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

export function secureIndex(upperExclusive: number): number {
  if (!Number.isSafeInteger(upperExclusive) || upperExclusive <= 0) throw new Error('随机范围无效');
  return randomInt(upperExclusive);
}

export function isBomb(pair: Card[]): boolean {
  if (pair.length !== 2) return false;
  return pair[0]!.rank === pair[1]!.rank && red.has(pair[0]!.suit) === red.has(pair[1]!.suit);
}

export function pairStrength(pair: Card[]): PairStrength {
  if (pair.length !== 2) throw new Error('两张牌才能组成一组');
  if (isBomb(pair)) return { kind: 'bomb', primary: pair[0]!.rank, high: pair[0]!.rank };
  return {
    kind: 'normal',
    primary: (pair[0]!.rank + pair[1]!.rank) % 10,
    high: Math.max(pair[0]!.rank, pair[1]!.rank),
  };
}

export function compareStrength(a: PairStrength, b: PairStrength): number {
  if (a.kind !== b.kind) return a.kind === 'bomb' ? 1 : -1;
  if (a.primary !== b.primary) return Math.sign(a.primary - b.primary);
  if (a.kind === 'normal' && a.high !== b.high) return Math.sign(a.high - b.high);
  return 0;
}

export function buildHand(cards: Card[], firstPairIds: string[]): BuiltHand {
  if (cards.length !== 4 || new Set(cards.map((c) => c.id)).size !== 4) throw new Error('手牌必须是四张不重复实体牌');
  if (!Array.isArray(firstPairIds) || firstPairIds.length !== 2 || new Set(firstPairIds).size !== 2) throw new Error('必须选择两张不重复的牌');
  const first = firstPairIds.map((id) => cards.find((card) => card.id === id));
  if (first.some((card) => !card)) throw new Error('所选牌不在当前手牌中');
  const pairA = first as Card[];
  const selected = new Set(firstPairIds);
  const pairB = cards.filter((card) => !selected.has(card.id));
  const strengthA = pairStrength(pairA);
  const strengthB = pairStrength(pairB);
  return compareStrength(strengthA, strengthB) <= 0
    ? { head: pairA, tail: pairB, headStrength: strengthA, tailStrength: strengthB }
    : { head: pairB, tail: pairA, headStrength: strengthB, tailStrength: strengthA };
}

export type HandResult = 'gate' | 'banker' | 'draw';

export function compareGateToBanker(gate: BuiltHand, banker: BuiltHand): HandResult {
  const head = compareStrength(gate.headStrength, banker.headStrength);
  const tail = compareStrength(gate.tailStrength, banker.tailStrength);
  if (head > 0 && tail > 0) return 'gate';
  if (head <= 0 && tail <= 0) return 'banker';
  return 'draw';
}

export function gateBeatsBanker(gate: BuiltHand, banker: BuiltHand): boolean {
  return compareGateToBanker(gate, banker) === 'gate';
}

export function firstPosition(cutRank: number): Position {
  if (!Number.isInteger(cutRank) || cutRank < 3 || cutRank > 10) throw new Error('切牌点数必须为 3 至 10');
  return POSITIONS[(cutRank - 2) % POSITIONS.length]!;
}

export function canCannonAtCutRank(cutRank: number | undefined): boolean {
  return cutRank === 5 || cutRank === 9;
}

export function validateRoundDeal(currentCount: number, amount: number): void {
  if (!Number.isInteger(amount) || amount < 1 || amount > 4) throw new Error('每轮张数必须为 1 至 4');
  if (currentCount < 0 || currentCount >= 4 || amount > 4 - currentCount) throw new Error(`本轮最多还能发 ${4 - currentCount} 张`);
}
