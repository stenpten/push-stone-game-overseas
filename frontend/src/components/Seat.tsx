import { LockKeyhole, SignalZero } from 'lucide-react'
import type { GateState, HandView, PairView, Player, SeatId } from '../types'
import { PlayingCard } from './PlayingCard'

const names: Record<SeatId, string> = { heaven: '天门', exit: '初门', end: '末门', banker: '庄' }

interface SeatProps {
  id: SeatId
  hand: HandView
  gate?: GateState
  banker?: Player
  players: Player[]
  className?: string
  onPick?: () => void
  canPick?: boolean
}

export function Seat({ id, hand, gate, banker, players, className = '', canPick, onPick }: SeatProps) {
  const bettors = gate?.bets ?? []
  const betTotal = bettors.reduce((sum, bet) => sum + bet.amount, 0)
  const picker = players.find(p => p.id === gate?.pickerId)
  return (
    <section aria-label={`${names[id]}牌位`} className={`seat seat-${id} ${className} ${gate?.result ? `result-${gate.result}` : ''}`}>
      <header className="seat-header">
        <div><b>{names[id]}</b><span>{id === 'banker' ? banker?.name ?? '待定' : bettors.length ? `${bettors.length} 人 · ${betTotal.toLocaleString()} 豆` : '尚无下注'}</span></div>
        {gate?.result && <span className="result-stamp">{{ win: '赢', draw: '本', lose: '输' }[gate.result]}</span>}
      </header>
      <div className="cards-row">
        {hand.cards.map(card => <PlayingCard key={card.id} card={hand.hidden ? { ...card, hidden: true } : card} />)}
        {Array.from({ length: Math.max(0, 4 - hand.cards.length) }).map((_, index) => <div className="card-slot" key={index} />)}
      </div>
      <div className="seat-meta">
        <span className="deal-dots">{[0, 1, 2, 3].map(i => <i key={i} className={i < hand.dealtCount ? 'filled' : ''} />)} {hand.dealtCount}/4</span>
        {hand.locked && <span className="locked"><LockKeyhole size={13} />已锁牌{hand.hidden ? ' · 待公开' : ''}</span>}
        {picker && <span>选牌：{picker.name}</span>}
      </div>
      {(hand.head || hand.tail) && !hand.hidden && <div className="pair-summary"><span><b>头</b><small>{hand.head?.label}</small><PairCards pair={hand.head} /></span><span><b>尾</b><small>{hand.tail?.label}</small><PairCards pair={hand.tail} /></span></div>}
      {canPick && <button className="mini-action" onClick={onPick}>抢选牌</button>}
      {id !== 'banker' && bettors.some(b => !players.find(p => p.id === b.playerId)?.online) && <span className="seat-disconnected"><SignalZero size={13} />门内有人等待重连</span>}
    </section>
  )
}

function PairCards({ pair }: { pair?: PairView }) {
  if (!pair) return null
  return <span className="pair-cards">{pair.cards.filter(card => !card.hidden).map(card => <PlayingCard key={card.id} card={card} compact />)}</span>
}
