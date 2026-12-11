import { useEffect, useState } from 'react'
import { ChevronLeft, X } from 'lucide-react'
import { roomRuleSummary } from '../lib/gameModes'
import { distributeSeats, useOrientation } from '../lib/orientation'
import { sendAction } from '../services/socket'
import type { ActionType, CardView, NiuniuSeat, NiuniuState, Player } from '../types'
import { FullscreenButton, PwaHint } from './FullscreenButton'
import { GameDialog } from './GameDialog'
import { LandscapeGuard } from './LandscapeGuard'
import { MusicToggle } from './MusicControl'
import { PlayingCard } from './PlayingCard'
import { RulesModal } from './RulesModal'
import { ThemeToggle, type Theme } from './ThemeToggle'
import { useRoomVoice, VoiceAvatar, VoiceControl } from './VoiceControl'
import './table-shell.css'
import './NiuniuTable.css'

const handNames = [
  '无牛', '牛一', '牛二', '牛三', '牛四', '牛五', '牛六', '牛七', '牛八', '牛九', '牛牛',
  '顺子牛', '五花牛', '同花牛', '葫芦牛', '炸弹牛', '五小牛',
]
const format = new Intl.NumberFormat('zh-CN')
const hiddenCard: CardView = { hidden: true }
const cardBacks = Array<CardView>(5).fill(hiddenCard)
const signed = (net: number) => (net > 0 ? '+' : '') + format.format(net)
const netClass = (net: number) => net > 0 ? 'pos' : net < 0 ? 'neg' : ''
const handLabel = (seat?: NiuniuSeat) => seat?.hand ? `${handNames[seat.hand.level - 1]} · ${seat.hand.multiplier}×` : null

interface Props {
  state: NiuniuState
  theme: Theme
  connected: boolean
  onToggleTheme: () => void
  onLeave: () => void
  onDissolve: () => void
  toast: (message: string) => void
}

function useCountdown(state: NiuniuState) {
  const [remaining, setRemaining] = useState(state.remainingMs)
  useEffect(() => {
    setRemaining(state.remainingMs)
    if (state.remainingMs === null) return
    const end = performance.now() + state.remainingMs
    const timer = window.setInterval(() => setRemaining(Math.max(0, end - performance.now())), 100)
    return () => window.clearInterval(timer)
  }, [state.round, state.phase, state.remainingMs])
  return state.remainingMs === null ? null : remaining
}

function Seat({ player, seat, state, drawing, speaking }: {
  player: Player; seat: NiuniuSeat; state: NiuniuState; drawing: boolean; speaking: boolean
}) {
  const phase = state.phase
  const cards = Array.isArray(seat.cards) ? seat.cards : seat.inRound ? cardBacks : []
  const awaiting = phase === 'waiting' || phase === 'settled'
  const status = awaiting ? seat.ready ? '已准备' : player.online ? '待准备' : '离线'
    : phase === 'grab_banker' ? seat.grabMultiplier === undefined ? '待抢庄' : seat.grabMultiplier ? `${seat.grabMultiplier}× 抢庄` : '不抢'
      : phase === 'player_bet' ? player.isBanker ? '已定庄' : seat.betMultiplier ? `${seat.betMultiplier}× 下注` : '待下注'
        : seat.shown ? '已亮牌' : '待亮牌'
  const net = state.roundResults?.find(result => result.userId === player.id)?.net
  const label = handLabel(seat)
  const flag = player.isBanker ? `庄 ${state.bankerMultiplier ?? 0}×`
    : phase === 'grab_banker' && seat.grabMultiplier ? `抢 ${seat.grabMultiplier}×`
      : phase === 'player_bet' && seat.betMultiplier ? `下 ${seat.betMultiplier}×` : null

  return (
    <article className={'tbl-seat' + (player.isBanker ? ' is-banker' : '') + (drawing ? ' is-active' : '')}>
      {flag && <span className={'tbl-flag' + (player.isBanker ? '' : ' accent')}>{flag}</span>}
      <div className="tbl-seat-head">
        <VoiceAvatar className="tbl-avatar" player={player} speaking={speaking} />
        <span className="tbl-seat-id">
          <b title={player.name}>{player.name}</b>
          {net !== undefined && <span className={'tbl-net ' + netClass(net)} aria-label={`本局盈亏 ${signed(net)}`}>{signed(net)}</span>}
        </span>
      </div>
      <div className="tbl-seat-body">
        <div className="tbl-mini" aria-label={cards.some(card => !card.hidden) ? '手牌' : cards.length ? '手牌未公开' : undefined}>
          {cards.map((card, index) => (
            <PlayingCard key={state.round + '-' + (card.id ?? index)} card={card} />
          ))}
        </div>
        <span className={'tbl-badge' + (label && seat.hand && seat.hand.level >= 11 ? ' gold' : label ? ' accent' : '')}>{label ?? status}</span>
      </div>
    </article>
  )
}

export function NiuniuTable({ state, theme, connected, onToggleTheme, onLeave, onDissolve, toast }: Props) {
  const [dialog, setDialog] = useState<'rules' | 'members' | 'dissolve' | null>(null)
  const [busy, setBusy] = useState(false)
  const remaining = useCountdown(state)
  const orientation = useOrientation()
  const members = state.players.filter(player => !player.left)
  const self = state.players.find(player => player.id === state.selfId)
  const voice = useRoomVoice(state.roomId, self?.role !== 'player', toast)
  const ownSeat = state.seats.find(seat => seat.playerId === state.selfId)
  const awaiting = state.phase === 'waiting' || state.phase === 'settled'
  const seated = state.seats.flatMap(seat => {
    const player = state.players.find(member => member.id === seat.playerId)
    return player && (awaiting ? !player.left : seat.inRound) ? [{ player, seat }] : []
  })
  const selfIndex = seated.findIndex(({ player }) => player.isSelf)
  const ordered = selfIndex < 0 ? seated : [...seated.slice(selfIndex + 1), ...seated.slice(0, selfIndex)]
  const others = ordered.filter(({ player }) => !player.isSelf)
  const distribution = distributeSeats(others.length, orientation)
  const peers = others.slice(0, distribution.capacity)
  const hiddenPeers = others.length - peers.length
  const leftSeats = peers.slice(0, distribution.left).reverse()
  const topSeats = peers.slice(distribution.left, distribution.left + distribution.top)
  const rightSeats = peers.slice(distribution.left + distribution.top)
  const online = seated.filter(({ player }) => player.online).length
  const theirTurn = state.phase === 'player_bet' ? seated.filter(({ player }) => !player.isBanker) : seated
  const complete = theirTurn.filter(({ seat }) => {
    if (awaiting) return seat.ready
    if (state.phase === 'grab_banker') return seat.grabMultiplier !== undefined
    if (state.phase === 'player_bet') return seat.betMultiplier !== undefined
    return seat.shown
  }).length
  const banker = state.players.find(player => player.id === state.bankerId)
  const draw = state.phase === 'player_bet' && (state.bankerCandidates?.length ?? 0) > 1
  const myNet = state.roundResults?.find(result => result.userId === state.selfId)?.net
  const seconds = Math.ceil((remaining ?? 0) / 1000)

  async function act(type: ActionType, payload: Record<string, unknown> = {}) {
    setBusy(true)
    try {
      await sendAction(type, { ...payload, round: state.round })
    } catch (error) {
      toast(error instanceof Error ? error.message : '操作失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  function renderSeat({ player, seat }: (typeof seated)[number]) {
    return <Seat key={player.id} player={player} seat={seat} state={state} drawing={draw && player.isBanker === true}
      speaking={voice.state.speaking.has(player.id)} />
  }

  const options: Array<{ label: string; sub?: string; type: ActionType; payload?: Record<string, unknown> }> = []
  let prompt = self?.pendingSeat ? '本局旁观，结算后自动入座' : '旁观中'
  if (self?.role === 'player' && ownSeat) {
    if (awaiting) {
      prompt = online < 2 ? '至少需要两位在线玩家' : '在线玩家全部准备后自动开局'
      options.push({ label: ownSeat.ready ? '取消准备' : '准备', type: 'PLAYER_READY', payload: { ready: !ownSeat.ready } })
    } else if (state.phase === 'grab_banker') {
      prompt = ownSeat.grabMultiplier === undefined ? '未看牌前选择抢庄倍数' : '已选择，等待其他玩家抢庄'
      if (ownSeat.grabMultiplier === undefined) {
        for (let multiplier = 0; multiplier <= state.config.maxGrabMultiplier; multiplier++) {
          options.push({ label: multiplier ? `${multiplier}×` : '不抢', type: 'NN_GRAB_BANKER', payload: { multiplier } })
        }
      }
    } else if (state.phase === 'player_bet') {
      prompt = self.isBanker ? '已定庄，等待闲家盖牌押豆' : ownSeat.betMultiplier ? '已押豆，等待翻开五张牌' : '已定庄，未看牌前选择押欢乐豆倍数'
      if (!self.isBanker && !ownSeat.betMultiplier) {
        for (const multiplier of state.config.betMultipliers) options.push({ label: `${multiplier}×`, type: 'NN_BET', payload: { multiplier } })
      }
    } else if (state.phase === 'show_cards') {
      prompt = ownSeat.shown ? '已亮牌，等待其他玩家' : '五张手牌已翻开，请亮牌'
      if (!ownSeat.shown) options.push({ label: '立即亮牌', sub: handLabel(ownSeat) ?? undefined, type: 'NN_SHOW' })
    }
  }

  const blind = state.phase === 'grab_banker' || state.phase === 'player_bet'
  const ownCards = !ownSeat?.inRound ? [] : blind ? cardBacks : Array.isArray(ownSeat.cards) ? ownSeat.cards : cardBacks
  const ownLabel = handLabel(ownSeat)
  const selfRole = !self || self.role !== 'player' || !ownSeat ? '旁观中'
    : self.isBanker ? `庄家 · ${state.bankerMultiplier ?? 0}×`
      : ownSeat.betMultiplier ? `闲家 · 下注 ${ownSeat.betMultiplier}×`
        : ownSeat.grabMultiplier ? `抢庄 ${ownSeat.grabMultiplier}×` : '闲家'

  return (
    <LandscapeGuard>
      <main className="tbl nn-table" data-orient={orientation}>
        <header className="tbl-topbar">
          <button className="glass-circle" type="button" aria-label="返回大厅" onClick={() => { void voice.controller.close(); onLeave() }}><ChevronLeft /></button>
          <div className="tbl-room">
            <h1>抢庄牛牛 · 第 {state.round} 局</h1>
            <p title={roomRuleSummary(state).join(' · ')}>{roomRuleSummary(state).join(' · ')}</p>
          </div>
          <nav className="tbl-tools" aria-label="牌桌选项">
            <button type="button" className="table-rules-button" onClick={() => setDialog('rules')}>规则</button>
            <MusicToggle />
            <VoiceControl voice={voice} players={members} />
            <ThemeToggle theme={theme} onToggle={onToggleTheme} />
            <FullscreenButton />
            <button className="glass-circle tbl-members-count" type="button" aria-label={`房间成员 ${members.length} 人`} onClick={() => setDialog('members')}>
              {members.length}
            </button>
          </nav>
        </header>

        <section className="tbl-board" aria-label="抢庄牛牛牌桌">
          <div className="tbl-top" style={{ ['--tbl-top-count' as string]: Math.max(1, distribution.top) }}>
            {topSeats.map(renderSeat)}
          </div>
          <div className="tbl-left">{leftSeats.map(renderSeat)}</div>
          <div className="tbl-right">{rightSeats.map(renderSeat)}</div>
          <div className="tbl-center">
            <div className="tbl-center-card">
              <span className="tbl-center-label">{state.phaseLabel}</span>
              <b className="tbl-center-value">
                {remaining !== null ? `${String(seconds).padStart(2, '0')}s` : `${complete}/${online}`}
              </b>
              <p className="tbl-center-sub">
                {remaining !== null ? `已操作 ${complete}/${theirTurn.length} 人` : `已准备 ${complete}/${online} 人`}
              </p>
            </div>
            {banker && (
              <p className="tbl-turn">{draw ? '同倍抽庄 · ' : '庄家 · '}{banker.name} {state.bankerMultiplier}×</p>
            )}
            {hiddenPeers > 0 && <p className="tbl-overflow">另有 {hiddenPeers} 人参战</p>}
          </div>
        </section>

        <footer className="tbl-dock">
          {remaining !== null && (
            <progress className="tbl-progress" value={Math.min(remaining, 15000)} max={15000} aria-label="本阶段剩余时间" />
          )}
          <div className={'tbl-dock-body' + (ownCards.length > 3 ? ' is-stacked' : '')}>
            <div className="tbl-dock-info">
              <div className="tbl-dock-title">
                {self && <VoiceAvatar className="tbl-avatar" player={self} speaking={voice.state.speaking.has(self.id)} />}
                <span>我（{selfRole}）</span>
                {ownLabel && <span className="tbl-badge gold">{ownLabel}</span>}
              </div>
              <p className="tbl-dock-sub" role="status">
                {connected ? prompt : '连接中，正在刷新牌桌'}
                {myNet !== undefined ? ` · 本局 ${signed(myNet)}` : ''}
              </p>
            </div>
            <div className="tbl-dock-cards" aria-label="我的手牌">
              {ownCards.map((card, index) => {
                const niu = ownSeat?.hand?.niuIndices?.includes(index)
                return <div key={state.round + '-' + index} className={`nn-hero-card${card.hidden ? '' : ' is-revealed'}`}
                  style={{ animationDelay: `${index * 36}ms` }}>
                  {!card.hidden && <div className="nn-flip-back" aria-hidden="true"><PlayingCard card={hiddenCard} /></div>}
                  <div className="nn-flip-face"><PlayingCard card={card} lifted={niu} highlighted={niu} /></div>
                </div>
              })}
            </div>
          </div>
          <div className="tbl-actions" style={{ ['--tbl-action-count' as string]: Math.max(1, options.length) }}>
            {options.map(({ label, sub, type, payload }) => (
              <button key={label} type="button" className={'tbl-btn' + (options.length === 1 ? ' primary wide' : '')}
                disabled={busy || !connected || remaining === 0} onClick={() => void act(type, payload)}>
                {label}{sub && <small>{sub}</small>}
              </button>
            ))}
          </div>
        </footer>
      </main>
      {dialog === 'rules' && <RulesModal settings={state} onClose={() => setDialog(null)} />}
      {dialog === 'members' && <GameDialog titleId="nn-members-title" className="nn-members" onClose={() => setDialog(null)}>
        <section className="bottom-sheet">
          <header className="sheet-head">
            <h2 id="nn-members-title">房间成员</h2>
            <button type="button" className="glass-circle" aria-label="关闭成员" onClick={() => setDialog(null)}><X /></button>
          </header>
          <ul>
            {members.map(player => <li key={player.id}>
              <VoiceAvatar player={player} speaking={voice.state.speaking.has(player.id)} />
              <b>{player.name}{player.isSelf ? '（你）' : ''}</b>
              <span>{player.id === state.ownerId ? '房主' : player.pendingSeat ? '下局入座' : player.role === 'spectator' ? '旁观' : '参战'} · {player.online ? '在线' : '离线'}</span>
              {player.role === 'player' && (self?.role === 'player' || state.phase === 'settled') && <span>{signed(player.beans)} 豆</span>}
            </li>)}
          </ul>
          <PwaHint />
          {state.ownerId === state.selfId && awaiting && <button type="button" className="danger-capsule" onClick={() => setDialog('dissolve')}>解散房间</button>}
        </section>
      </GameDialog>}
      {dialog === 'dissolve' && <GameDialog titleId="nn-dissolve-title" className="nn-confirm" onClose={() => setDialog(null)}>
        <section className="bottom-sheet">
          <header className="sheet-head"><h2 id="nn-dissolve-title">解散房间</h2></header>
          <p>解散后将显示本房间的累计盈亏。</p>
          <div>
            <button type="button" className="secondary-capsule" onClick={() => setDialog('members')}>取消</button>
            <button type="button" className="danger-capsule" disabled={!awaiting} onClick={() => { setDialog(null); onDissolve() }}>确认解散</button>
          </div>
        </section>
      </GameDialog>}
    </LandscapeGuard>
  )
}
