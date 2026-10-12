import type { Card } from '../types'

const suitMap = { spade: '♠', heart: '♥', club: '♣', diamond: '♦' }

interface PlayingCardProps {
  card: Card
  compact?: boolean
  selected?: boolean
  selectionOrder?: number
  onClick?: () => void
}

export function PlayingCard({ card, compact = false, selected = false, selectionOrder, onClick }: PlayingCardProps) {
  if (card.hidden) return <div className={`playing-card card-back ${compact ? 'compact' : ''}`} role="img" aria-label="未公开的牌"><span>石</span></div>
  const red = card.suit === 'heart' || card.suit === 'diamond'
  const className = `playing-card ${red ? 'red' : 'black'} ${compact ? 'compact' : ''} ${selected ? 'selected' : ''}`
  const content = <><span className="card-rank">{card.rank}</span><span className="card-suit">{suitMap[card.suit]}</span>{selected && <span className="selection-order">{selectionOrder}</span>}</>
  if (onClick) return <button type="button" className={`${className} selectable-card`} aria-label={`${suitMap[card.suit]} ${card.rank}${selected ? '，已选择，点击取消' : '，点击选择'}`} aria-pressed={selected} onClick={onClick}>{content}</button>
  return <div className={className} role="img" aria-label={`${suitMap[card.suit]} ${card.rank}`}>{content}</div>
}
