import type { Card, Suit } from '../types'

/**
 * 客户端只做预览用的 V1.1 牌力计算（与服务端 src/game/rules.ts 保持一致）。
 * 头尾的最终归属仍由服务端决定，这里仅用于拆牌抽屉中的即时预览。
 */
const redSuits = new Set<Suit>(['heart', 'diamond'])

export interface PairStrength {
  kind: 'normal' | 'bomb'
  primary: number
  high: number
}

export interface SplitPreview {
  head: Card[]
  tail: Card[]
  headLabel: string
  tailLabel: string
  headBomb: boolean
  tailBomb: boolean
}

export function isBombPair(cards: Card[]): boolean {
  if (cards.length !== 2) return false
  return cards[0].rank === cards[1].rank && redSuits.has(cards[0].suit) === redSuits.has(cards[1].suit)
}

export function pairStrength(cards: Card[]): PairStrength {
  if (cards.length !== 2) throw new Error('两张牌才能组成一组')
  if (isBombPair(cards)) return { kind: 'bomb', primary: cards[0].rank, high: cards[0].rank }
  return { kind: 'normal', primary: (cards[0].rank + cards[1].rank) % 10, high: Math.max(cards[0].rank, cards[1].rank) }
}

export function compareStrength(a: PairStrength, b: PairStrength): number {
  if (a.kind !== b.kind) return a.kind === 'bomb' ? 1 : -1
  if (a.primary !== b.primary) return Math.sign(a.primary - b.primary)
  if (a.kind === 'normal' && a.high !== b.high) return Math.sign(a.high - b.high)
  return 0
}

export function pairLabel(strength: PairStrength): string {
  return strength.kind === 'bomb' ? `${strength.primary} 炸弹` : `${strength.primary} 点`
}

/** 预览四张牌按所选两张拆分后的头/尾结果；选择不足两张时返回 null。 */
export function previewSplit(cards: Card[], selectedIds: string[]): SplitPreview | null {
  if (cards.length !== 4 || selectedIds.length !== 2) return null
  const first = selectedIds.map(id => cards.find(card => card.id === id))
  if (first.some(card => !card)) return null
  const pairA = first as Card[]
  const pairB = cards.filter(card => !selectedIds.includes(card.id))
  if (pairB.length !== 2) return null

  const strengthA = pairStrength(pairA)
  const strengthB = pairStrength(pairB)
  const firstIsHead = compareStrength(strengthA, strengthB) <= 0
  const head = firstIsHead ? pairA : pairB
  const tail = firstIsHead ? pairB : pairA
  const headStrength = firstIsHead ? strengthA : strengthB
  const tailStrength = firstIsHead ? strengthB : strengthA

  return {
    head,
    tail,
    headLabel: pairLabel(headStrength),
    tailLabel: pairLabel(tailStrength),
    headBomb: headStrength.kind === 'bomb',
    tailBomb: tailStrength.kind === 'bomb',
  }
}
