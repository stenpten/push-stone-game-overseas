import type { CardView, Suit } from '../types'

const suitNames: Record<Suit, string> = { spade: '黑桃', heart: '红桃', club: '梅花', diamond: '方块' }
const rankLabels: Record<number, string> = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K' }

interface PlayingCardProps {
  card: CardView
  hidden?: boolean
  compact?: boolean
  selected?: boolean
  folded?: boolean
  highlighted?: boolean
  lifted?: boolean
  onClick?: () => void
}

/** 单枚几何花色，避免字体缺字或被渲染成彩色 emoji。 */
function SuitGlyph({ suit }: { suit: Suit }) {
  if (suit === 'heart') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 20.6C12 20.6 3.6 15.3 3.6 9.3c0-2.8 2.2-4.7 4.7-4.7 1.7 0 3.1.9 3.7 2.3.6-1.4 2-2.3 3.7-2.3 2.5 0 4.7 1.9 4.7 4.7 0 6-8.4 11.3-8.4 11.3Z" />
      </svg>
    )
  }
  if (suit === 'diamond') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 2.8 20.2 12 12 21.2 3.8 12Z" />
      </svg>
    )
  }
  if (suit === 'spade') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 2.8C12 2.8 4.2 9.6 4.2 14.1c0 2.6 1.9 4.1 4 4.1 1.5 0 2.7-.8 3.3-1.8L10.2 21h3.6l-1.3-4.6c.6 1 1.8 1.8 3.3 1.8 2.1 0 4-1.5 4-4.1C19.8 9.6 12 2.8 12 2.8Z" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="7.2" r="4.1" />
      <circle cx="7.4" cy="13.6" r="4.1" />
      <circle cx="16.6" cy="13.6" r="4.1" />
      <path d="M12 11.5 9.4 21.2h5.2Z" />
    </svg>
  )
}

/** 苹果瓷釉卡牌：左上角数字 + 居中单枚几何花色；背面为拉丝钛金属。 */
export function PlayingCard({ card, hidden, compact, selected, folded, highlighted, lifted, onClick }: PlayingCardProps) {
  const states = [compact && 'compact', folded && 'folded', highlighted && !folded && 'highlighted', lifted && !folded && 'lifted'].filter(Boolean).join(' ')
  if (hidden || card.hidden || card.suit === undefined) {
    return <div className={`playing-card card-back ${states}`} role="img" aria-label={folded ? '已弃牌' : '未公开的牌'} />
  }

  const red = card.suit === 'heart' || card.suit === 'diamond'
  const rank = rankLabels[card.rank] ?? String(card.rank)
  const label = `${suitNames[card.suit]} ${rank}`
  const className = `playing-card ${red ? 'red' : 'black'} ${states} ${selected ? 'selected' : ''}`
  const content = (
    <>
      <span className="card-rank">{rank}</span>
      <span className="card-suit"><SuitGlyph suit={card.suit} /></span>
    </>
  )

  if (onClick && !folded) {
    return (
      <button
        type="button"
        className={`${className} selectable-card`}
        aria-label={`${label}${selected ? '，已选择，点击取消' : '，点击选择'}`}
        aria-pressed={selected}
        onClick={onClick}
      >
        {content}
      </button>
    )
  }

  return <div className={className} role="img" aria-label={folded ? `${label}，已弃牌` : label}>{content}</div>
}
