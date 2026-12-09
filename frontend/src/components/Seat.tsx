import type { GateState, HandView, PairView, Player, SeatId } from '../types'
import { PlayingCard } from './PlayingCard'

export const seatNames: Record<SeatId, string> = { heaven: '天门', exit: '出门', end: '末门', banker: '庄' }

const resultLabels: Record<'win' | 'draw' | 'lose', string> = { win: '赢', draw: '本', lose: '输' }

interface SeatProps {
  id: SeatId
  hand: HandView
  gate?: GateState
  banker?: Player
  players: Player[]
  selfId: string
  canPick?: boolean
  onPick?: () => void
}

/** 液态玻璃岛屿：一张牌位（天门 / 出门 / 末门 / 庄）。 */
export function Seat({ id, hand, gate, banker, players, selfId, canPick, onPick }: SeatProps) {
  const bettors = gate?.bets ?? []
  const betTotal = bettors.reduce((sum, bet) => sum + bet.amount, 0)
  const picker = players.find(player => player.id === gate?.pickerId)
  const hasOfflineBettor = bettors.some(bet => !players.find(player => player.id === bet.playerId)?.online)
  const revealed = Boolean(hand.head && hand.tail && !hand.hidden)
  const cards = hand.cards.map(card => (hand.hidden ? { ...card, hidden: true } : card))
  const slotCount = Math.max(0, 4 - cards.length)

  return (
    <section
      className={`glass-island seat seat-${id} ${gate?.result ? `result-${gate.result}` : ''}`}
      aria-label={`${seatNames[id]}牌位`}
    >
      <header className="seat-header">
        <div className="seat-title">
          <b>{id === 'banker' ? `庄 · ${banker?.name ?? '待定'}` : seatNames[id]}</b>
          {id !== 'banker' && bettors.length > 0 && (
            <span>
              {bettors.length} 人 · {betTotal.toLocaleString()} 豆
              {hasOfflineBettor && <i className="offline-dot" title="门内有人掉线" />}
            </span>
          )}
        </div>
        <SeatBadge hand={hand} gate={gate} picker={picker} selfId={selfId} revealed={revealed} canPick={canPick} onPick={onPick} />
      </header>

      {revealed ? (
        <div className="pair-groups">
          <PairGroup side="头" pair={hand.head} result={gate?.headResult} />
          <PairGroup side="尾" pair={hand.tail} result={gate?.tailResult} />
        </div>
      ) : (
        <div className="cards-row">
          {cards.map(card => <PlayingCard key={card.id} card={card} />)}
          {Array.from({ length: slotCount }).map((_, index) => <div className="card-slot" key={index} />)}
        </div>
      )}
    </section>
  )
}

interface SeatBadgeProps {
  hand: HandView
  gate?: GateState
  picker?: Player
  selfId: string
  revealed: boolean
  canPick?: boolean
  onPick?: () => void
}

function SeatBadge({ hand, gate, picker, selfId, revealed, canPick, onPick }: SeatBadgeProps) {
  if (gate?.result) return <span className={`seat-badge result-${gate.result}`}>{resultLabels[gate.result]}</span>
  if (hand.locked) return <span className="seat-badge">已锁牌</span>
  if (picker?.id === selfId) return <span className="seat-badge accent">我选牌</span>
  if (picker) return <span className="seat-badge">{picker.name} 选牌</span>
  if (canPick) return <button type="button" className="seat-badge action" onClick={onPick}>抢选牌</button>
  if (revealed) return <span className="seat-badge">已选</span>
  return null
}

function PairGroup({ side, pair, result }: { side: string; pair?: PairView; result?: 'win' | 'lose' }) {
  if (!pair) return null
  return (
    <div className="pair-group">
      <div className="pair-cards">
        {pair.cards.filter(card => !card.hidden).map(card => <PlayingCard key={card.id} card={card} />)}
      </div>
      <span className={`pair-pill ${pair.isBomb ? 'bomb' : ''} ${result ? `result-${result}` : ''}`}>
        <b>{side}</b>
        {pair.label}
      </span>
    </div>
  )
}
