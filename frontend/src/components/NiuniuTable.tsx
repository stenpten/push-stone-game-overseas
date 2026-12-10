import { useEffect, useState } from 'react'
import { ChevronLeft, Users, X } from 'lucide-react'
import { roomRuleSummary } from '../lib/gameModes'
import { sendAction } from '../services/socket'
import type { ActionType, CardView, NiuniuSeat, NiuniuState, Player } from '../types'
import { GameDialog } from './GameDialog'
import { LandscapeGuard } from './LandscapeGuard'
import { MusicToggle } from './MusicControl'
import { PlayingCard } from './PlayingCard'
import { RulesModal } from './RulesModal'
import { ThemeToggle, type Theme } from './ThemeToggle'
import './NiuniuTable.css'

const handNames = [
  '无牛', '牛一', '牛二', '牛三', '牛四', '牛五', '牛六', '牛七', '牛八', '牛九', '牛牛',
  '顺子牛', '五花牛', '同花牛', '葫芦牛', '炸弹牛', '五小牛',
]
const format = new Intl.NumberFormat('zh-CN')
const hiddenCard: CardView = { hidden: true }
const signed = (net: number) => (net > 0 ? '+' : '') + format.format(net)
const netClass = (net: number) => net > 0 ? 'positive' : net < 0 ? 'negative' : ''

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

function Seat({ player, seat, phase, round, drawing, net, bankerMultiplier }: {
  player: Player; seat: NiuniuSeat; phase: NiuniuState['phase']; round: number
  drawing: boolean; net?: number; bankerMultiplier?: number
}) {
  const cardCount = phase === 'grab_banker' || phase === 'player_bet' ? 4 : 5
  const cards = Array.isArray(seat.cards) ? seat.cards : seat.inRound ? Array<CardView>(cardCount).fill(hiddenCard) : []
  const awaiting = phase === 'waiting' || phase === 'settled'
  const status = awaiting ? seat.ready ? '已准备' : player.online ? '待准备' : '离线'
    : phase === 'grab_banker' ? seat.grabMultiplier === undefined ? '待抢庄' : seat.grabMultiplier ? seat.grabMultiplier + '× 抢庄' : '不抢'
      : phase === 'player_bet' ? player.isBanker ? '已定庄' : seat.betMultiplier ? seat.betMultiplier + '× 下注' : '待下注'
        : seat.shown ? '已亮牌' : '待亮牌'
  return (
    <article className={'nn-seat' + (player.isSelf ? ' nn-self' : '') + (player.isBanker ? ' nn-banker' : '') + (drawing ? ' nn-draw' : '')}>
      {cards.length > 0 && <div className="nn-cards" aria-label={Array.isArray(seat.cards) ? '手牌' : '手牌未公开'}>
        {cards.map((card, index) => (
          <span className="nn-card" key={round + '-' + (card.id ?? index)} style={{ animationDelay: index * 40 + 'ms' }}>
            <PlayingCard card={card} lifted={seat.hand?.niuIndices?.includes(index)} highlighted={seat.hand?.niuIndices?.includes(index)} />
          </span>
        ))}
      </div>}
      <div className="nn-seat-line">
        <b title={player.name}>{player.name}</b>
        {player.isBanker && <span className="nn-banker-mark">庄 {bankerMultiplier}×</span>}
        {seat.hand && <span className={'nn-hand-label' + (seat.hand.level >= 11 ? ' premium' : '')}>{handNames[seat.hand.level - 1]} · {seat.hand.multiplier}×</span>}
      </div>
      <div className="nn-seat-line nn-seat-status">
        <span>{status}</span>
        {net !== undefined && <strong key={round} className={'nn-net ' + netClass(net)} aria-label={'本局盈亏 ' + signed(net)}>{signed(net)}</strong>}
        {net === undefined && player.isSelf && <span>{signed(player.beans)} 豆</span>}
      </div>
    </article>
  )
}

export function NiuniuTable({ state, theme, connected, onToggleTheme, onLeave, onDissolve, toast }: Props) {
  const [dialog, setDialog] = useState<'rules' | 'members' | 'dissolve' | null>(null)
  const [busy, setBusy] = useState(false)
  const remaining = useCountdown(state)
  const members = state.players.filter(player => !player.left)
  const self = state.players.find(player => player.id === state.selfId)
  const ownSeat = state.seats.find(seat => seat.playerId === state.selfId)
  const awaiting = state.phase === 'waiting' || state.phase === 'settled'
  const seated = state.seats.flatMap(seat => {
    const player = state.players.find(member => member.id === seat.playerId)
    return player && (awaiting ? !player.left : seat.inRound) ? [{ player, seat }] : []
  })
  const peers = seated.filter(({ player }) => player.id !== state.selfId)
  const top = Math.min(peers.length, peers.length >= 7 ? 4 : 3)
  const leftEnd = top + Math.ceil((peers.length - top) / 2)
  const crowded = seated.length >= 7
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
    return <Seat key={player.id} player={player} seat={seat} phase={state.phase} round={state.round}
      drawing={draw && player.isBanker === true} bankerMultiplier={state.bankerMultiplier}
      net={state.roundResults?.find(result => result.userId === player.id)?.net} />
  }

  const options: Array<{ label: string; type: ActionType; payload?: Record<string, unknown> }> = []
  let prompt = self?.pendingSeat ? '本局旁观，结算后自动入座' : '旁观中'
  if (self?.role === 'player' && ownSeat) {
    if (awaiting) {
      prompt = online < 2 ? '至少需要两位在线玩家' : '在线玩家全部准备后自动开局'
      options.push({ label: ownSeat.ready ? '取消准备' : '准备', type: 'PLAYER_READY', payload: { ready: !ownSeat.ready } })
    } else if (state.phase === 'grab_banker') {
      prompt = ownSeat.grabMultiplier === undefined ? '看四张牌，选择抢庄倍数' : '已选择，等待其他玩家抢庄'
      if (ownSeat.grabMultiplier === undefined) {
        for (let multiplier = 0; multiplier <= state.config.maxGrabMultiplier; multiplier++) {
          options.push({ label: multiplier ? multiplier + '×' : '不抢', type: 'NN_GRAB_BANKER', payload: { multiplier } })
        }
      }
    } else if (state.phase === 'player_bet') {
      prompt = self.isBanker ? '你是庄家，等待闲家下注' : ownSeat.betMultiplier ? '已下注，等待补发第五张' : '选择闲家下注倍数'
      if (!self.isBanker && !ownSeat.betMultiplier) {
        for (const multiplier of state.config.betMultipliers) options.push({ label: multiplier + '×', type: 'NN_BET', payload: { multiplier } })
      }
    } else if (state.phase === 'show_cards') {
      prompt = ownSeat.shown ? '已亮牌，等待其他玩家' : '第五张已发，亮牌后参与比牌'
      if (!ownSeat.shown) options.push({ label: '亮牌', type: 'NN_SHOW' })
    }
  }

  return (
    <LandscapeGuard onLeave={onLeave}>
      <main className="nn-table">
        <header className="nn-topbar">
          <button className="glass-circle" type="button" aria-label="返回大厅" onClick={onLeave}><ChevronLeft /></button>
          <div className="nn-room">
            <h1>{state.roomName ?? '抢庄牛牛'}</h1>
            <p title={roomRuleSummary(state).join(' · ')}>{roomRuleSummary(state).join(' · ')}</p>
          </div>
          <span className="nn-round">第 {state.round} 局</span>
          <nav className="nn-tools" aria-label="牌桌选项">
            <button type="button" className="table-rules-button" onClick={() => setDialog('rules')}>规则</button>
            <MusicToggle />
            <ThemeToggle theme={theme} onToggle={onToggleTheme} />
            <button className="glass-circle" type="button" aria-label="房间成员" onClick={() => setDialog('members')}><Users /></button>
          </nav>
        </header>

        <section className={'nn-board' + (crowded ? ' nn-dense' : '')} aria-label="抢庄牛牛牌桌">
          <div className="nn-top-seats">{peers.slice(0, top).map(renderSeat)}</div>
          <div className="nn-side nn-left">{peers.slice(top, leftEnd).map(renderSeat)}</div>
          <div className="nn-side nn-right">{peers.slice(leftEnd).map(renderSeat)}</div>
          <div className="nn-center">
            <span className="nn-game-title">抢庄牛牛</span>
            <h2>{state.phaseLabel}</h2>
            {banker && <p className="nn-banker-name">{draw ? '同倍抽庄 · ' : '庄家 · '}{banker.name} {state.bankerMultiplier}×</p>}
            {remaining !== null ? (
              <div className="nn-clock">
                <div><span>已操作 {complete}/{theirTurn.length}</span><time>{Math.ceil(remaining / 1000)} 秒</time></div>
                <progress value={Math.min(remaining, 15000)} max={15000} aria-label="本阶段剩余时间" />
              </div>
            ) : <p>{state.phase === 'settled' && myNet !== undefined ? '本局 ' + signed(myNet) + ' 豆 · ' : ''}已准备 {complete}/{online}</p>}
          </div>
          <div className="nn-bottom-seat">
            {self && ownSeat && seated.some(({ player }) => player.id === self.id) && renderSeat({ player: self, seat: ownSeat })}
          </div>
        </section>

        <footer className="nn-actions">
          <span role="status">{connected ? prompt : '连接中，正在刷新牌桌'}</span>
          <div className="nn-choices">
            {options.map(({ label, type, payload }) => (
              <button key={label} type="button" className="nn-action" disabled={busy || !connected || remaining === 0}
                onClick={() => void act(type, payload)}>{label}</button>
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
              <b>{player.name}{player.isSelf ? '（你）' : ''}</b>
              <span>{player.id === state.ownerId ? '房主' : player.pendingSeat ? '下局入座' : player.role === 'spectator' ? '旁观' : '参战'} · {player.online ? '在线' : '离线'}</span>
              {player.role === 'player' && (self?.role === 'player' || state.phase === 'settled') && <span>{signed(player.beans)} 豆</span>}
            </li>)}
          </ul>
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

