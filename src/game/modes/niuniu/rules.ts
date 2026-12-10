import { randomInt } from 'node:crypto';

const suits = ['diamond', 'club', 'heart', 'spade'] as const;
export interface Card { id: string; rank: number; suit: typeof suits[number] }

const hands = [
  ['no_niu', 1], ['niu_1', 1], ['niu_2', 1], ['niu_3', 1], ['niu_4', 1], ['niu_5', 1], ['niu_6', 1],
  ['niu_7', 2], ['niu_8', 2], ['niu_9', 2], ['niu_niu', 3], ['straight_niu', 4], ['five_flower', 4],
  ['flush_niu', 5], ['full_house_niu', 5], ['bomb_niu', 6], ['five_small', 8],
] as const;

export interface Hand {
  type: typeof hands[number][0];
  level: number;
  multiplier: number;
  niuIndices?: [number, number, number];
  rank: number;
  suit: number;
}

export function shuffleDeck(): Card[] {
  const deck = suits.flatMap(suit => Array.from({ length: 13 }, (_, index) => ({
    id: suit + '-' + (index + 1), rank: index + 1, suit,
  })));
  for (let index = deck.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [deck[index], deck[other]] = [deck[other]!, deck[index]!];
  }
  return deck;
}

function findNiu(points: number[]): Hand['niuIndices'] {
  for (let first = 0; first < 3; first++) {
    for (let second = first + 1; second < 4; second++) {
      for (let third = second + 1; third < 5; third++) {
        if ((points[first]! + points[second]! + points[third]!) % 10 === 0) return [first, second, third];
      }
    }
  }
}

export function evaluateHand(cards: readonly Card[], enableSpecialHands: boolean): Hand {
  const points = cards.map(card => Math.min(card.rank, 10));
  const total = points.reduce((sum, point) => sum + point, 0);
  const niuIndices = findNiu(points);
  const ranked = [...cards].sort((a, b) => a.rank - b.rank || suits.indexOf(a.suit) - suits.indexOf(b.suit));
  const highest = ranked[4]!;
  let rank = highest.rank;
  let level = niuIndices ? (total % 10 || 10) + 1 : 1;

  if (enableSpecialHands === true) {
    const ranks = [...new Set(ranked.map(card => card.rank))];
    const groups = ranks.map(value => ({ rank: value, count: ranked.filter(card => card.rank === value).length }));
    const four = groups.find(group => group.count === 4);
    const three = groups.find(group => group.count === 3);
    if (total <= 10 && points.every(point => point < 5)) level = 17;
    else if (four) { level = 16; rank = four.rank; }
    else if (three && groups.some(group => group.count === 2)) { level = 15; rank = three.rank; }
    else if (cards.every(card => card.suit === highest.suit)) level = 14;
    else if (cards.every(card => card.rank >= 11)) level = 13;
    else if (ranks.length === 5 && (ranks[4]! - ranks[0]! === 4 || ranks.join(',') === '1,10,11,12,13')) level = 12;
  }

  const [type, multiplier] = hands[level - 1]!;
  return { type, level, multiplier, niuIndices, rank, suit: suits.indexOf(highest.suit) };
}

export function compareHands(a: Hand, b: Hand): number {
  return a.level - b.level || a.rank - b.rank || (a.level === 16 || a.level === 15 ? 0 : a.suit - b.suit);
}

export function settlePair(banker: Hand, player: Hand, baseScore: number, bankerMultiplier: number, betMultiplier: number) {
  const playerWins = compareHands(player, banker) > 0;
  const amount = baseScore * bankerMultiplier * betMultiplier * (playerWins ? player : banker).multiplier;
  return { playerWins, amount, net: playerWins ? amount : -amount };
}
