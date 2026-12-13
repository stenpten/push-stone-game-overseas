import type { ZhajinhuaConfig } from '../../roomTypes.js';
import type { Card } from '../niuniu/rules.js';
export { shuffleDeck } from '../niuniu/rules.js';
export type { Card };

const handTypes = ['high_card', 'pair', 'straight', 'flush', 'straight_flush', 'leopard'] as const;
export type HandType = typeof handTypes[number];
export interface Hand {
  type: HandType;
  level: number;
  ranks: number[];
  special235: boolean;
}

export function evaluateHand(cards: readonly Card[], enableDiLong: boolean): Hand {
  const ranks = cards.map(card => card.rank === 1 ? 14 : card.rank).sort((a, b) => b - a);
  const [high, middle, low] = ranks as [number, number, number];
  const flush = cards.every(card => card.suit === cards[0]!.suit);
  const straight = high === 14 && middle === 3 && low === 2 ? (enableDiLong ? 13.5 : 3)
    : high - middle === 1 && middle - low === 1 ? high : 0;
  const hand = (level: number, weights = ranks): Hand => ({
    type: handTypes[level - 1]!, level, ranks: weights,
    special235: level === 1 && high === 5 && middle === 3 && low === 2,
  });
  if (high === low) return hand(6, [high]);
  if (straight) return hand(flush ? 5 : 3, [straight]);
  if (flush) return hand(4);
  if (high === middle || middle === low) return hand(2, [middle, high === middle ? low : high]);
  return hand(1);
}

export function compareHands(a: Hand, b: Hand, special235BeatsLeopard: boolean): number {
  if (special235BeatsLeopard) {
    if (a.special235 && b.type === 'leopard') return 1;
    if (b.special235 && a.type === 'leopard') return -1;
  }
  if (a.level !== b.level) return a.level - b.level;
  for (const [index, rank] of a.ranks.entries()) {
    const difference = rank - b.ranks[index]!;
    if (difference) return difference;
  }
  return 0;
}

export function initiatorWins(a: Hand, b: Hand, special235BeatsLeopard: boolean) {
  return compareHands(a, b, special235BeatsLeopard) > 0;
}

/** Rank the field first, then apply the 235 exception to a winning leopard. */
export function showdownWinners(hands: readonly Hand[], special235BeatsLeopard: boolean): number[] {
  const strongest = hands.reduce((best, hand) => compareHands(hand, best, false) > 0 ? hand : best);
  const exceptions = hands.flatMap((hand, index) => hand.special235 ? [index] : []);
  if (special235BeatsLeopard && strongest.type === 'leopard' && exceptions.length) return exceptions;
  return hands.flatMap((hand, index) => compareHands(hand, strongest, false) === 0 ? [index] : []);
}

/** Winners are passed in clockwise order from the round opener. */
export function splitPot(pot: number, winnerCount: number) {
  const remainder = pot % winnerCount;
  const each = (pot - remainder) / winnerCount;
  return Array.from({ length: winnerCount }, (_, index) => each + Number(index < remainder));
}

export function callCost(currentUnit: number, hasLooked: boolean) {
  return currentUnit * (hasLooked ? 2 : 1);
}

export function compareCost(currentUnit: number, hasLooked: boolean) {
  return currentUnit * (hasLooked ? 4 : 2);
}

export function raisedUnit(amount: unknown, currentUnit: number, hasLooked: boolean, maxSingleBet: number | null) {
  const limit = maxSingleBet === null ? Number.MAX_SAFE_INTEGER : hasLooked ? maxSingleBet : Math.floor(maxSingleBet / 2);
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= callCost(currentUnit, hasLooked) || amount > limit) return null;
  const nextUnit = hasLooked ? Math.ceil(amount / 2) : amount;
  return maxSingleBet !== null && nextUnit * 2 > maxSingleBet ? null : nextUnit;
}

export function hasBonus(hand: Hand, firstRoundBlind: boolean | undefined, amount: ZhajinhuaConfig['bonusAmount']) {
  return amount > 0 && firstRoundBlind === true && (hand.type === 'leopard' || hand.type === 'straight_flush');
}
