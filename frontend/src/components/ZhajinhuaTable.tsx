import { useCountdown } from '../lib/useCountdown'
import { useEffect, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import { roomRuleSummary } from '../lib/gameModes'
import { useOrientation } from '../lib/orientation'
import { computeRingSeats, type RingSeatCoord } from '../lib/ringLayout'
import { sendAction } from '../services/socket'
import type { ActionType, CardView, Player, ZhajinhuaSeat, ZhajinhuaState } from '../types'
import { FullscreenButton, PwaHint } from './FullscreenButton'
import { GameDialog } from './GameDialog'
import { LandscapeGuard } from './LandscapeGuard'
import { PlayingCard } from './PlayingCard'
import { ChipSoundToggle, PokerChips } from './PokerChips'
import { PokerRingSeat } from './PokerRingSeat'
import { RulesModal } from './RulesModal'
import { TableTopbar } from './TableTopbar'
import type { Theme } from './ThemeToggle'
import { useRoomVoice, VoiceAvatar, VoiceRoster } from './VoiceControl'
import './ZhajinhuaTable.css'

const handNames = { high_card: '散牌', pair: '对子', straight: '顺子', flush: '金花', straight_flush: '顺金', leopard: '豹子' }
const actionNames = { look: '看牌', call: '跟注', raise: '加注', compare: '比牌', fold: '弃牌', timeout: '超时弃牌', leave: '离桌弃牌' }
const format = new Intl.NumberFormat('zh-CN')
const signed = (amount: number) => (amount > 0 ? '+' : '') + format.format(amount)
const amountClass = (amount: number) => amount > 0 ? 'pos' : amount < 0 ? 'neg' : ''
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

function Seat({ player, seat, state, remaining, speaking, coord, lastAction }: {
  player: Player; seat: ZhajinhuaSeat; state: ZhajinhuaState; remaining: number | null; speaking: boolean
  coord: RingSeatCoord; lastAction?: ZhajinhuaState['actions'][number]
}) {
  const active = state.phase === 'betting_turn' && state.turnPlayerId === player.id
  const folded = seat.status === 'folded' || seat.status === 'compared_out'
  const cards = Array.isArray(seat.cards) ? seat.cards : seat.inRound ? cardBacks : []
  const result = state.roundResults?.find(row => row.userId === player.id)
  const bonus = state.bonusIds?.includes(player.id)
  const status = seat.status === 'folded' ? '已弃牌' : seat.status === 'compared_out' ? '比牌出局'
    : seat.inRound ? seat.hasLooked ? '已看牌' : '闷牌' : seat.ready ? '已准备' : player.online ? '待准备' : '离线'
  const action = lastAction?.playerId === player.id
    ? actionNames[lastAction.type] : null
  const label = seat.handType ? handNames[seat.handType] : action ?? status

  return (
    <PokerRingSeat coord={coord} player={player} speaking={speaking} round={state.round} cards={cards}
      net={result?.net} ready={state.phase === 'settled' && seat.ready} active={active} folded={folded} status={
        <span className={'tbl-badge' + (active || action ? ' timer' : bonus ? ' gold' : '')}>
          {label}{bonus && ' 喜'}{active && remaining !== null && ` ${Math.ceil(remaining / 1000)}s`}
        </span>
      } />
  )
}

export function ZhajinhuaTable({ state, theme, connected, onToggleTheme, onLeave, onDissolve, toast }: Props) {
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [busy, setBusy] = useState('')
  const [raise, setRaise] = useState('')
  const remaining = useCountdown(state)
  const orientation = useOrientation()
  const nameOf = (id?: string) => state.players.find(player => player.id === id)?.name ?? '牌友'
  const self = state.players.find(player => player.id === state.selfId)
  const spectator = self?.role !== 'player'
  const voice = useRoomVoice(state.roomId, spectator, toast)
  const ownSeat = state.seats.find(seat => seat.playerId === state.selfId)
  const awaiting = state.phase === 'waiting' || state.phase === 'settled'
  const betting = state.phase === 'betting_turn'
  const settled = state.phase === 'settled'
  const members = state.players.filter(player => !player.left)
  const seated = state.seats.flatMap(seat => {
    const player = state.players.find(member => member.id === seat.playerId)
    return player && (awaiting ? !player.left && player.role === 'player' : seat.inRound) ? [{ player, seat }] : []
  })
  const selfIndex = seated.findIndex(({ player }) => player.isSelf)
  const ordered = selfIndex < 0 ? seated : [...seated.slice(selfIndex + 1), ...seated.slice(0, selfIndex)]
  const others = ordered.filter(({ player }) => !player.isSelf)
  const coords = computeRingSeats(others.length, orientation)
  const peers = coords.map((coord, index) => ({ ...others[index], coord }))
  const ready = state.seats.filter(seat => seat.ready).length
  const online = members.filter(player => player.role === 'player' && player.online).length
  const myTurn = betting && state.turnPlayerId === state.selfId
  const personalLook = betting && self?.role === 'player' && ownSeat?.status === 'active' && !ownSeat.hasLooked
  const canCompare = (state.bettingRound ?? 1) >= 2
  const compareLabel = ownSeat?.hasLooked ? '明开' : '闷开'
  const callCost = state.currentUnit * (ownSeat?.hasLooked ? 2 : 1)
  const compareCost = state.currentUnit * (ownSeat?.hasLooked ? 4 : 2)
  const { maxSingleBet } = state.config
  const raiseLimit = maxSingleBet === null ? Number.MAX_SAFE_INTEGER : Math.floor(maxSingleBet / 2) * (ownSeat?.hasLooked ? 2 : 1)
  const raisedAmount = Number(raise)
  const validRaise = /^\d+$/.test(raise) && Number.isSafeInteger(raisedAmount) && raisedAmount > callCost && raisedAmount <= raiseLimit
  const canAct = connected && !busy && remaining !== 0
  const latest = state.actions.at(-1)
  const [recent, setRecent] = useState<typeof latest>()
  useEffect(() => {
    if (!betting || !latest) { setRecent(undefined); return }
    setRecent(latest)
    const timer = window.setTimeout(() => setRecent(undefined), 1400)
    return () => window.clearTimeout(timer)
  }, [state.round, latest?.actionId, betting])
  const rules = roomRuleSummary(state, true).filter(rule => !rule.startsWith('235')).join(' · ')
  const joyCount = state.bonusIds?.length ?? 0
  const myResult = state.roundResults?.find(row => row.userId === state.selfId)
  const seconds = Math.ceil((remaining ?? 0) / 1000)

  useEffect(() => {
    if (!myTurn) setDialog(current => current === 'compare' || current === 'raise' ? null : current)
  }, [myTurn, state.round, state.turnNumber])

  async function act(type: ActionType, payload: Record<string, unknown> = {}) {
    setBusy(type)
    try {
      await sendAction(type, { ...payload, round: state.round, turnNumber: state.turnNumber })
      if (type === 'ZJH_COMPARE' || type === 'ZJH_RAISE') setDialog(null)
    } catch (error) {
      toast(error instanceof Error ? error.message : '操作失败，请重试')
    } finally {
      setBusy('')
    }
  }

  function onRaise(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (canAct && myTurn && validRaise) void act('ZJH_RAISE', { amount: raisedAmount })
  }

  const close = () => setDialog(null)
  const prompt = !connected ? '连接中，正在刷新牌桌' : self?.pendingSeat ? '本局旁观，结算后自动入座'
    : self?.role !== 'player' ? '旁观中' : awaiting ? online < 2 ? '至少需要两位在线玩家' : '在线玩家全部准备后自动开局'
      : myTurn ? '轮到你行动' : ownSeat?.status === 'folded' ? '你已弃牌，等待本局结算'
        : ownSeat?.status === 'compared_out' ? '你已比牌出局' : '等待其他玩家行动'
  const ownAction = betting && recent?.playerId === state.selfId ? actionNames[recent.type] : null
  const selfStatus = self?.role !== 'player' || !ownSeat ? '旁观中'
    : awaiting ? ownSeat.ready ? '已准备' : '待准备'
    : ownSeat.status === 'folded' ? '已弃牌' : ownSeat.status === 'compared_out' ? '比牌出局'
      : betting ? ownSeat.hasLooked ? '已看牌' : '闷牌中' : ownSeat.ready ? '已准备' : '待准备'
  const ownCards: CardView[] = Array.isArray(ownSeat?.cards) ? ownSeat.cards : ownSeat?.inRound ? cardBacks : []
  const ownFolded = ownSeat?.status === 'folded' || ownSeat?.status === 'compared_out'
  const canRaise = connected && myTurn && callCost < raiseLimit
  const bonusHint = state.config.bonusAmount > 0 && betting && ownSeat?.status === 'active' && !ownSeat.hasLooked

  return (
    <LandscapeGuard>
      <main className="tbl zjh-table" data-orient={orientation}>
        <TableTopbar title={`炸金花 · 第 ${state.round} 局`} summary={rules} summaryTitle={rules}
          theme={theme} voice={voice} spectator={spectator} onToggleTheme={onToggleTheme}
          onBack={() => { void voice.controller.close(); onLeave() }} onRules={() => setDialog('rules')}>
          <FullscreenButton />
          <button className="glass-circle table-members-count" type="button" aria-label={`房间成员 ${members.length} 人`} onClick={() => setDialog('members')}>
            {members.length}
          </button>
        </TableTopbar>

        <section className="tbl-board" data-count={peers.length} data-pile={betting} aria-label="炸金花牌桌" data-ui>
          {peers.map(({ player, seat, coord }) => <Seat key={player.id} player={player} seat={seat} state={state}
            remaining={remaining} coord={coord} lastAction={recent}
            speaking={voice.state.speaking.has(player.id)} />)}
          <PokerChips state={state} voiceActive={voice.state.status === 'joined'} />
          <div className="tbl-center">
            <b className="tbl-center-value" aria-label={'底池 ' + state.pot + ' 豆'}>{format.format(state.pot)}</b>
            <p className="tbl-center-sub">
              {betting ? (myTurn ? '轮到你行动' : nameOf(state.turnPlayerId)) + ' · ' + seconds + ' 秒'
                : settled ? (state.winnerIds?.length === 1 ? nameOf(state.winnerIds[0]) + ' 获胜' : '平分底池')
                  : '已准备 ' + ready + '/' + online}
            </p>
          </div>
        </section>

        <footer className="tbl-dock" data-hero={state.selfId}>
          {betting && remaining !== null && (
            <progress className="tbl-progress" value={Math.min(remaining, turnMs)} max={turnMs} aria-label="行动剩余时间" />
          )}
          <div className="tbl-dock-body">
            <div className="tbl-dock-info">
              <div className="tbl-dock-title">
                {self && <VoiceAvatar className="tbl-avatar" player={self} speaking={voice.state.speaking.has(self.id)} />}
                <span>我（{ownAction ? <strong className="zjh-recent">{ownAction}</strong> : selfStatus}）</span>
                {bonusHint && <span className="tbl-badge gold">首轮闷 · 可有喜</span>}
              </div>
              <p className="tbl-dock-sub" id="zjh-action-note" role="status">
                {betting && ownSeat?.status === 'active' && !canCompare && connected ? '满 1 轮后可比牌 · ' : ''}
                {prompt}
                {self && !spectator && <span className={amountClass(self.beans)}> · 余额 {signed(self.beans)}</span>}
                {betting && <span> · 第 {state.bettingRound} 轮 · 闷注 {state.currentUnit}</span>}
              </p>
            </div>
            <div className="tbl-dock-cards" aria-label="我的手牌">
              {ownCards.map((card, index) => (
                <PlayingCard key={state.round + '-' + (card.id ?? index)} card={card} folded={ownFolded && card.hidden} />
              ))}
            </div>
          </div>
          <div className={'tbl-actions' + (betting && self?.role === 'player' && ownSeat?.status === 'active' ? ' has-pair'
            : settled && self?.role === 'player' ? ' has-settlement' : '')}>
            {settled && (
              <button type="button" className="tbl-btn wide" onClick={() => setDialog('results')}>
                <span className={amountClass(myResult?.net ?? 0)} title={myResult ? `本局 ${signed(myResult.net)} 豆 · 明细` : undefined}>
                  {myResult ? `本局 ${signed(myResult.net)} 豆 · 明细` : '结算明细'}
                </span>
              </button>
            )}
            {awaiting && self?.role === 'player' && (
              <button type="button" className="tbl-btn primary wide" disabled={!canAct}
                aria-busy={busy === 'PLAYER_READY'} onClick={() => void act('PLAYER_READY', { ready: !ownSeat?.ready })}>
                {ownSeat?.ready ? '取消准备' : '准备'}
              </button>
            )}
            {betting && self?.role === 'player' && ownSeat?.status === 'active' && <>
              <button type="button" className="tbl-btn danger" disabled={!canAct || !myTurn} aria-busy={busy === 'ZJH_FOLD'} onClick={() => void act('ZJH_FOLD')}>
                弃牌<small>退出本局</small>
              </button>
              <button type="button" className="tbl-btn" disabled={!canAct || !personalLook} aria-busy={busy === 'ZJH_LOOK'} onClick={() => void act('ZJH_LOOK')}>
                {ownSeat.hasLooked ? '已看牌' : '看牌'}<small>{ownSeat.hasLooked ? '明牌' : '转明牌'}</small>
              </button>
              <button type="button" className="tbl-btn dark" aria-describedby={!canCompare ? 'zjh-action-note' : undefined}
                disabled={!canAct || !myTurn || !canCompare || !Number.isSafeInteger(compareCost)} onClick={() => setDialog('compare')}>
                {compareLabel}<small>{format.format(compareCost)} 豆</small>
              </button>
              <div className="tbl-btn-pair">
                <button type="button" className="tbl-btn primary" disabled={!canAct || !myTurn || !Number.isSafeInteger(callCost) || (maxSingleBet !== null && callCost > maxSingleBet)}
                  aria-busy={busy === 'ZJH_CALL'} onClick={() => void act('ZJH_CALL')}>
                  {ownSeat.hasLooked ? '明跟' : '闷跟'}<small>{format.format(callCost)} 豆</small>
                </button>
                <button type="button" className="tbl-btn ghost" disabled={!canRaise}
                  onClick={() => { setRaise(String(callCost + 1)); setDialog('raise') }}>加注</button>
              </div>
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
              <VoiceAvatar player={player} speaking={voice.state.speaking.has(player.id)} />
              <b>{player.name}{player.isSelf ? '（你）' : ''}</b>
              <span>{player.id === state.ownerId ? '房主' : player.pendingSeat ? '下局入座' : player.role === 'spectator' ? '旁观' : '参战'} · {player.online ? '在线' : '离线'}</span>
              {player.role === 'player' && (self?.role === 'player' || settled) && <span className={player.beans > 0 ? 'positive' : player.beans < 0 ? 'negative' : ''}>{signed(player.beans)} 豆</span>}
            </li>)}</ul>
            <VoiceRoster voice={voice} players={members} />
            <ChipSoundToggle />
            <PwaHint />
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
            <button type="submit" aria-busy={busy === 'ZJH_RAISE'} className="secondary-capsule" disabled={!canAct || !myTurn || !validRaise}>确认加注</button>
          </form>}
          {dialog === 'results' && <table className="zjh-results">
            <caption>底池 {format.format(state.pot)} 豆{joyCount > 0 ? ' · ' + joyCount + ' 人触发有喜' : ''}</caption>
            <thead><tr>{['玩家', '投入', '分池', '喜钱收', '喜钱付', '净盈亏'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
            <tbody>{state.roundResults?.map(row => <tr key={row.userId}>
              <th scope="row">{nameOf(row.userId)}{state.bonusIds?.includes(row.userId) && <span className="tbl-badge gold">有喜</span>}</th>
              <td>{format.format(row.contribution)}</td><td>{format.format(row.potAward)}</td>
              <td>{format.format(row.bonusReceived)}</td><td>{format.format(row.bonusPaid)}</td>
              <td className={row.net > 0 ? 'pos' : row.net < 0 ? 'neg' : ''}>{signed(row.net)}</td>
            </tr>)}</tbody>
          </table>}
        </section>
      </GameDialog>}
    </LandscapeGuard>
  )
}
