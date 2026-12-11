import type { CardView } from '../types'

export function orderNiuniuRevealedCards(cards: CardView[], niuIndices?: number[]): CardView[] {
  const group = niuIndices ? [...new Set(niuIndices)] : []
  if (group.length !== 3 || group.some(index => !Number.isInteger(index) || !cards[index])) {
    return [...cards]
  }
  return [...group.map(index => cards[index]), ...cards.filter((_, index) => !group.includes(index))]
}
