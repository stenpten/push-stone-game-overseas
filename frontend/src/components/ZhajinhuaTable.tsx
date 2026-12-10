import { useEffect, useState, type FormEvent } from 'react'
import { ChevronLeft, Sparkles, Users, X } from 'lucide-react'
import { roomRuleSummary } from '../lib/gameModes'
import { sendAction } from '../services/socket'
import type { ActionType, CardView, Player, ZhajinhuaSeat, ZhajinhuaState } from '../types'
import { GameDialog } from './GameDialog'
import { LandscapeGuard } from './LandscapeGuard'
import { MusicToggle } from './MusicControl'
import { PlayingCard } from './PlayingCard'
import { RulesModal } from './RulesModal'
import { ThemeToggle, type Theme } from './ThemeToggle'
import './ZhajinhuaTable.css'

const handNames = { high_card: '散牌', pair: '对子', straight: '顺子', flush: '金花', straight_flush: '顺金', leopard: '豹子' }
const actionNames = { look: '看牌', call: '跟注', raise: '加注', compare: '比牌', fold: '弃牌', timeout: '超时弃牌', leave: '离桌弃牌' }
const format = new Intl.NumberFormat('zh-CN')
const signed = (amount: number) => (amount > 0 ? '+' : '') + format.format(amount)
const amountClass = (amount: number) => amount > 0 ? 'zjh-positive' : amount < 0 ? 'zjh-negative' : ''
const cardBacks = Array<CardView>(3).fill({ hidden: true })
const turnMs = 30_000

interface Props {
  state: ZhajinhuaState
  theme: Theme
  connected: boolean
  onToggleTheme: () => void
  onLeave: () => void
  onDissolve: () => void
  toast: (message: string) => void
}

type Dialog = 'rules' | 'members' | 'dissolve' | 'raise' | 'compare' | 'results'

function useCountdown(state: ZhajinhuaState) {
  const [remaining, setRemaining] = useState(state.remainingMs)
  useEffect(() => {
    setRemaining(state.remainingMs)
    if (state.remainingMs === null) return
    const end = performance.now() + state.remainingMs
    const timer = window.setInterval(() => setRemaining(Math.max(0, end - performance.now())), 100)
    return () => window.clearInterval(timer)
  }, [state.round, state.turnNumber, state.remainingMs])
  return state.remainingMs === null ? null : remaining ?? state.remainingMs
}

function Seat({ player, seat, state }: { player: Player; seat: ZhajinhuaSeat; state: ZhajinhuaState }) {
  const active = state.turnPlayerId === player.id
  const visible = Array.isArray(seat.cards)
  const cards = Array.isArray(seat.cards) ? seat.cards : seat.inRound ? cardBacks : []
  const result = state.roundResults?.find(row => row.userId === player.id)
  const bonus = state.bonusIds?.includes(player.id)
  const status = seat.status === 'folded' ? '已弃牌' : seat.status === 'compared_out' ? '比牌出局'
    : seat.inRound ? seat.hasLooked ? '已看牌' : '闷牌' : seat.ready ? '已准备' : player.online ? '待准备' : '离线'
  return (
    <article className={'zjh-seat' + (active ? ' zjh-active' : '') + (player.isSelf ? ' zjh-self' : '')}
      data-player-id={player.id} aria-current={active ? 'true' : undefined}>
      <div className={'zjh-cards' + (visible ? ' zjh-face-up' : '')} aria-label={cards.length ? visible ? '手牌' : '手牌未公开' : undefined}>
        {cards.map((card, index) => <span className="zjh-card" key={state.round + '-' + (card.id ?? index)}>
          <PlayingCard card={card} />
        </span>)}
      </div>
      <div className="zjh-identity">
        <b title={player.name}>{player.name}</b>
        {player.isSelf && <span>你</span>}
        {bonus && <span className="zjh-bonus">有喜</span>}
      </div>
      <div className="zjh-seat-status">
        <span>{seat.handType && seat.status === 'active' ? handNames[seat.handType] : status}</span>
        {result ? <strong className={amountClass(result.net)} title={signed(result.net) + ' 豆'}>{signed(result.net)}</strong>
          : player.isSelf ? <strong title={signed(player.beans) + ' 豆'}>{signed(player.beans)} 豆</strong> : null}
      </div>
    </article>
  )
}

export function ZhajinhuaTable({ state, theme, connected, onToggleTheme, onLeave, onDissolve, toast }: Props) {
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [busy, setBusy] = useState(false)
  const [raise, setRaise] = useState('')
  const remaining = useCountdown(state)
  const nameOf = (id?: string) => state.players.find(player => player.id === id)?.name ?? '牌友'
  const self = state.players.find(player => player.id === state.selfId)
  const ownSeat = state.seats.find(seat => seat.playerId === state.selfId)
  const awaiting = state.phase === 'waiting' || state.phase === 'settled'
  const betting = state.phase === 'betting_turn'
  const settled = state.phase === 'settled'
  const members = state.players.filter(player => !player.left)
  const seated = state.seats.flatMap(seat => {
    const player = state.players.find(member => member.id === seat.playerId)
    return player && (seat.inRound || (state.phase === 'waiting' && !player.left && player.role === 'player')) ? [{ player, seat }] : []
  })
  const selfIndex = seated.findIndex(({ player }) => player.isSelf)
  const anchorIndex = selfIndex < 0 ? seated.length - 1 : selfIndex
  const anchor = seated[anchorIndex]
  const peers = [...seated.slice(anchorIndex + 1), ...seated.slice(0, Math.max(0, anchorIndex))].slice(0, 9)
  const dense = peers.length >= 6
  const topCount = Math.min(peers.length, dense ? 4 : peers.length >= 5 ? 3 : 2)
  const leftCount = Math.ceil((peers.length - topCount) / 2)
  const ready = state.seats.filter(seat => seat.ready).length
  const online = members.filter(player => player.role === 'player' && player.online).length
  const myTurn = betting && state.turnPlayerId === state.selfId
  const personalLook = betting && self?.role === 'player' && ownSeat?.status === 'active' && !ownSeat.hasLooked
  const canCompare = (state.bettingRound ?? 1) >= 2
  const compareLabel = ownSeat?.hasLooked ? '明开' : '闷开'
  const callCost = state.currentUnit * (ownSeat?.hasLooked ? 2 : 1)
  const compareCost = state.currentUnit * (ownSeat?.hasLooked ? 4 : 1)
  const { maxSingleBet } = state.config
  const raiseLimit = maxSingleBet === null ? Number.MAX_SAFE_INTEGER : ownSeat?.hasLooked ? maxSingleBet : Math.floor(maxSingleBet / 2)
  const raisedAmount = Number(raise)
  const validRaise = /^\d+$/.test(raise) && Number.isSafeInteger(raisedAmount) && raisedAmount > callCost && raisedAmount <= raiseLimit
  const canAct = connected && !busy && remaining !== 0
  const lastAction = state.actions.at(-1)
  const rules = roomRuleSummary(state, true).filter(rule => !rule.startsWith('235')).join(' · ')
  const joyCount = state.bonusIds?.length ?? 0
  const myResult = state.roundResults?.find(row => row.userId === state.selfId)

  useEffect(() => {
    if (!myTurn) setDialog(current => current === 'compare' || current === 'raise' ? null : current)
  }, [myTurn, state.round, state.turnNumber])

  async function act(type: ActionType, payload: Record<string, unknown> = {}) {
    setBusy(true)
    try {
      await sendAction(type, { ...payload, round: state.round, turnNumber: state.turnNumber })
      if (type === 'ZJH_COMPARE' || type === 'ZJH_RAISE') setDialog(null)
    } catch (error) {
      toast(error instanceof Error ? error.message : '操作失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  function onRaise(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (canAct && myTurn && validRaise) void act('ZJH_RAISE', { amount: raisedAmount })
  }

  const renderSeat = ({ player, seat }: (typeof seated)[number]) => <Seat key={player.id} player={player} seat={seat} state={state} />
  const close = () => setDialog(null)
  const prompt = !connected ? '连接中，正在刷新牌桌' : self?.pendingSeat ? '本局旁观，结算后自动入座'
    : self?.role !== 'player' ? '旁观中' : awaiting ? online < 2 ? '至少需要两位在线玩家' : '在线玩家全部准备后自动开局'
      : myTurn ? '轮到你行动' : ownSeat?.status === 'folded' ? '你已弃牌，等待本局结算'
        : ownSeat?.status === 'compared_out' ? '你已比牌出局' : '等待其他玩家行动'

  return (
    <LandscapeGuard onLeave={onLeave}>
      <main className="zjh-table">
        <header className="zjh-topbar">
          <button type="button" className="glass-circle" aria-label="返回大厅" onClick={onLeave}><ChevronLeft /></button>
          <div className="zjh-room">
            <h1>炸金花 <span title={state.roomName}>{state.roomName}</span></h1>
            <p title={rules}>{rules}</p>
          </div>
          <span className="zjh-round">第 {state.round} 局</span>
          <nav className="zjh-tools" aria-label="牌桌选项">
            <button type="button" className="table-rules-button" onClick={() => setDialog('rules')}>规则</button>
            <MusicToggle />
            <ThemeToggle theme={theme} onToggle={onToggleTheme} />
            <button type="button" className="glass-circle" aria-label="房间成员" onClick={() => setDialog('members')}><Users /></button>
          </nav>
        </header>

        <section className={'zjh-board' + (dense ? ' zjh-dense' : '')} aria-label="炸金花牌桌" data-ui>
          <div className="zjh-top-seats">{peers.slice(leftCount, leftCount + topCount).map(renderSeat)}</div>
          <div className="zjh-side zjh-left">{peers.slice(0, leftCount).reverse().map(renderSeat)}</div>
          <div className="zjh-side zjh-right">{peers.slice(leftCount + topCount).map(renderSeat)}</div>
          <div className="zjh-center">
            <div className="zjh-pot"><span>底池</span><b title={format.format(state.pot)}>{format.format(state.pot)}</b><span>豆</span></div>
            {betting ? <>
              <p className="zjh-stakes">第 {state.bettingRound} 轮 <span>闷注 {format.format(state.currentUnit)} 豆</span></p>
              <div className="zjh-clock">
                <div><b title={nameOf(state.turnPlayerId)}>{myTurn ? '你正在行动' : nameOf(state.turnPlayerId) + ' 行动中'}</b><time>{Math.ceil((remaining ?? 0) / 1000)} 秒</time></div>
                <progress value={Math.min(remaining ?? 0, turnMs)} max={turnMs} aria-label="行动剩余时间" />
              </div>
              {lastAction && <p className="zjh-event" title={lastAction.targetId ? nameOf(lastAction.playerId) + ' 比牌 · ' + nameOf(lastAction.loserId) + ' 出局' : undefined}>
                {nameOf(lastAction.playerId)} · {actionNames[lastAction.type]}{lastAction.amount === undefined ? '' : ' ' + format.format(lastAction.amount) + ' 豆'}
              </p>}
            </> : settled ? <>
              <p className="zjh-stakes">{state.endReason === 'showdown' ? '轮数到顶 · 全员比牌' : '最后一人 · 收下底池'}</p>
              <p className="zjh-winners" title={state.winnerIds?.map(nameOf).join('、')}>{state.winnerIds?.map(nameOf).join('、')} {state.winnerIds && state.winnerIds.length > 1 ? '平分底池' : '获胜'}</p>
              {joyCount > 0 && <strong className="zjh-bonus zjh-celebration"><Sparkles size={13} /> {joyCount} 人有喜</strong>}
            </> : <p className="zjh-stakes">已准备 {ready}/{online}</p>}
          </div>
          <div className="zjh-bottom-seat">{anchor && renderSeat(anchor)}</div>
        </section>

        <footer className="zjh-actions">
          <p id="zjh-action-note" role="status">{betting && ownSeat?.status === 'active' && !canCompare && connected ? '满 1 轮后可比牌' : prompt}</p>
          <div className="zjh-choices">
            {settled && <button type="button" onClick={() => setDialog('results')}>{myResult ? '本局 ' + signed(myResult.net) + ' 豆 · 明细' : '结算明细'}</button>}
            {awaiting && self?.role === 'player' && <button type="button" className="zjh-primary" disabled={!canAct}
              onClick={() => void act('PLAYER_READY', { ready: !ownSeat?.ready })}>{ownSeat?.ready ? '取消准备' : '准备'}</button>}
            {betting && self?.role === 'player' && ownSeat?.status === 'active' && <>
              <button type="button" disabled={!canAct || !personalLook} onClick={() => void act('ZJH_LOOK')}>{ownSeat.hasLooked ? '已看牌' : '看牌'}</button>
              <button type="button" disabled={!canAct || !myTurn} onClick={() => void act('ZJH_FOLD')}>弃牌</button>
              <button type="button" aria-describedby={!canCompare ? 'zjh-action-note' : undefined}
                disabled={!canAct || !myTurn || !canCompare || !Number.isSafeInteger(compareCost)} onClick={() => setDialog('compare')}>
                {compareLabel} {format.format(compareCost)} 豆
              </button>
              <button type="button" disabled={!canAct || !myTurn || callCost >= raiseLimit} onClick={() => { setRaise(String(callCost + 1)); setDialog('raise') }}>加注</button>
              <button type="button" className="zjh-primary" disabled={!canAct || !myTurn || !Number.isSafeInteger(callCost)}
                onClick={() => void act('ZJH_CALL')}>跟注 {format.format(callCost)} 豆</button>
            </>}
          </div>
        </footer>
      </main>
      {dialog === 'rules' && <RulesModal settings={state} onClose={close} />}
      {dialog && dialog !== 'rules' && <GameDialog titleId="zjh-dialog-title" className="zjh-dialog" onClose={close}>
        <section className="bottom-sheet zjh-sheet">
          <header className="sheet-head">
            <h2 id="zjh-dialog-title">{{ members: '房间成员', dissolve: '解散房间', compare: '选择比牌对手', raise: '加注', results: '本局结算' }[dialog]}</h2>
            <button type="button" className="glass-circle" aria-label="关闭" onClick={close}><X /></button>
          </header>
          {dialog === 'members' && <>
            <ul className="zjh-members">{members.map(player => <li key={player.id}>
              <b>{player.name}{player.isSelf ? '（你）' : ''}</b>
              <span>{player.id === state.ownerId ? '房主' : player.pendingSeat ? '下局入座' : player.role === 'spectator' ? '旁观' : '参战'} · {player.online ? '在线' : '离线'}</span>
              {player.role === 'player' && (self?.role === 'player' || settled) && <span>{signed(player.beans)} 豆</span>}
            </li>)}</ul>
            {state.selfId === state.ownerId && awaiting && <button type="button" className="danger-capsule" onClick={() => setDialog('dissolve')}>解散房间</button>}
          </>}
          {dialog === 'dissolve' && <>
            <p>解散后将显示本房间的累计盈亏。</p>
            <button type="button" className="danger-capsule" disabled={!awaiting || !connected} onClick={() => { close(); onDissolve() }}>确认解散</button>
          </>}
          {dialog === 'compare' && <>
            <p>{compareLabel} {format.format(compareCost)} 豆，同牌力由发起者判负。</p>
            <ul className="zjh-targets">{seated.filter(({ player, seat }) => !player.isSelf && seat.status === 'active').map(({ player, seat }) => <li key={player.id}>
              <button type="button" className="secondary-capsule" disabled={!canAct || !myTurn || !canCompare}
                onClick={() => void act('ZJH_COMPARE', { targetId: player.id })}>{player.name}<span>{seat.hasLooked ? '已看牌' : '闷牌'}</span></button>
            </li>)}</ul>
          </>}
          {dialog === 'raise' && <form className="zjh-raise" onSubmit={onRaise}>
            <p id="zjh-raise-range">高于 {format.format(callCost)} 豆{maxSingleBet !== null ? '，最多 ' + format.format(raiseLimit) + ' 豆' : '，本房单注不限'}</p>
            <div className="zjh-quick" aria-label="按跟注额加注">{[2, 3, 5].map(multiplier => <button key={multiplier} type="button"
              className="secondary-capsule" disabled={callCost * multiplier > raiseLimit}
              onClick={() => setRaise(String(callCost * multiplier))}>{multiplier}×</button>)}</div>
            <label className="field"><span>加注豆数</span><input inputMode="numeric" value={raise} onChange={event => setRaise(event.target.value)} aria-describedby="zjh-raise-range" /></label>
            <button type="submit" className="secondary-capsule" disabled={!canAct || !myTurn || !validRaise}>确认加注</button>
          </form>}
          {dialog === 'results' && <table className="zjh-results">
            <caption>底池 {format.format(state.pot)} 豆{joyCount > 0 ? ' · ' + joyCount + ' 人触发有喜' : ''}</caption>
            <thead><tr>{['玩家', '投入', '分池', '喜钱收', '喜钱付', '净盈亏'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
            <tbody>{state.roundResults?.map(row => <tr key={row.userId}>
              <th scope="row">{nameOf(row.userId)}{state.bonusIds?.includes(row.userId) && <span className="zjh-bonus">有喜</span>}</th>
              <td>{format.format(row.contribution)}</td><td>{format.format(row.potAward)}</td>
              <td>{format.format(row.bonusReceived)}</td><td>{format.format(row.bonusPaid)}</td>
              <td className={amountClass(row.net)}>{signed(row.net)}</td>
            </tr>)}</tbody>
          </table>}
        </section>
      </GameDialog>}
    </LandscapeGuard>
  )
}
