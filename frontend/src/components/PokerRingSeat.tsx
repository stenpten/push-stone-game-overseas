import type { CSSProperties, ReactNode } from 'react'
import { orderNiuniuRevealedCards } from '../lib/niuniuCards'
import type { RingSeatCoord } from '../lib/ringLayout'
import type { CardView, Player } from '../types'
import { PlayingCard } from './PlayingCard'
import { VoiceAvatar } from './VoiceControl'

interface Props {
  coord: RingSeatCoord
  player: Player
  speaking: boolean
  round: number
  cards: CardView[]
  status: ReactNode
  ready?: boolean
  net?: number
  active?: boolean
  banker?: boolean
  folded?: boolean
  niuniu?: boolean
  niuIndices?: number[]
}

const format = new Intl.NumberFormat('zh-CN', { signDisplay: 'exceptZero' })

export function PokerRingSeat({ coord, player, speaking, round, cards, status, net, active, banker, folded, niuniu, niuIndices, ready }: Props) {
  const revealed = cards.some(card => !card.hidden && card.suit !== undefined)
  const split = niuniu && cards.length === 5
  const ordered = split && revealed ? orderNiuniuRevealedCards(cards, niuIndices) : cards
  const groups = split ? [ordered.slice(0, 3), ordered.slice(3)] : [ordered]
  const highlights = split && niuIndices?.length === 3 ? new Set(niuIndices.map(index => cards[index])) : undefined
  const classes = ['tbl-seat', revealed && 'is-revealed', active && 'is-active', banker && 'is-banker', folded && 'is-out']
    .filter(Boolean).join(' ')

  return (
    <article className={classes} data-side={coord.side} data-player-id={player.id}
      style={{ '--seat-x': coord.x + '%', '--seat-y': coord.y + '%' } as CSSProperties} aria-current={active || undefined}>
      <div className="tbl-seat-marker">
        <div className="tbl-seat-status">{status}</div>
        <div className="tbl-portrait">
          <VoiceAvatar className="tbl-avatar" player={player} speaking={speaking} />
          {banker && <span className="tbl-banker-tag">庄</span>}
          {ready && <span className="tbl-ready-tag" aria-label="下局已准备">✓</span>}
        </div>
        <div className="tbl-seat-id">
          <b title={player.name}>{player.name}</b>
          {net !== undefined && (
            <span className={'tbl-net' + (net > 0 ? ' pos' : net < 0 ? ' neg' : '')}
              aria-label={`本局盈亏 ${format.format(net)} 豆`} title={format.format(net) + ' 豆'}>{format.format(net)}</span>
          )}
        </div>
      </div>
      {cards.length > 0 && (
        <div className={'tbl-seat-cards' + (revealed ? ' is-revealed' : '')}
          aria-label={revealed ? '手牌' : '手牌未公开'}>
          {groups.map((group, row) => <div className="tbl-card-row" key={row}>
            {group.map((card, index) => <PlayingCard key={round + '-' + (card.id ?? index)} card={card}
              folded={folded && card.hidden} highlighted={highlights?.has(card)} />)}
          </div>)}
        </div>
      )}
    </article>
  )
}
