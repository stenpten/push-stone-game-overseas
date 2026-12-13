import { useCountdown } from '../lib/useCountdown'
import { useMemo, useState } from 'react'
import { MoreHorizontal, X } from 'lucide-react'
import type { Card, CardView, PushStoneState, GateId, RoomListItem, RoomRole, SeatId } from '../types'
import { sendAction } from '../services/socket'
import { previewSplit } from '../lib/pairs'
import { PlayingCard } from './PlayingCard'
import { RulesModal } from './RulesModal'
import { Seat, seatNames } from './Seat'
import { TableTopbar } from './TableTopbar'
import type { Theme } from './ThemeToggle'
import { useRoomVoice, VoiceAvatar, VoiceRoster } from './VoiceControl'

const gateNames: Record<GateId, string> = { heaven: '天门', exit: '出门', end: '末门' }
const gateOrder: GateId[] = ['exit', 'heaven', 'end']
const firstSeatNames: Record<SeatId, string> = { heaven: '天门', exit: '出门', end: '末门', banker: '庄' }
const MAX_REFILL_COUNT = 2
const BET_CHIPS = [50, 100, 200, 500]
const LIMIT_PRESETS = [1000, 2000, 5000]
const suggestedPairIndexes = [0, 1]

interface Props {
  state: PushStoneState
  room: RoomListItem
  role: RoomRole
  toast: (message: string) => void
  onLeave: () => void | Promise<void>
  onDissolve: () => void | Promise<void>
  connected?: boolean
  theme: Theme
  onToggleTheme: () => void
}

export function TableScreen({ state, room, role, toast, onLeave, onDissolve, connected = true, theme, onToggleTheme }: Props) {
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [rulesOpen, setRulesOpen] = useState(false)
  const [betGate, setBetGate] = useState<GateId>('heaven')
  const [betAmount, setBetAmount] = useState(100)
  const [limit, setLimit] = useState(2000)
  const [cutIndex, setCutIndex] = useState(16)
  const [arranging, setArranging] = useState<{ seat: SeatId; cards: Card[]; selectedIds: string[] } | null>(null)
  const [busy, setBusy] = useState('')

  const self = state.players.find(player => player.id === state.selfId)
  const banker = state.players.find(player => player.id === state.bankerId)
  const isRoomHost = room.host.id === state.selfId
  const isSpectator = role === 'spectator'
  const voice = useRoomVoice(state.roomId, isSpectator, toast)
  const speakers = state.players.filter(player => voice.state.speaking.has(player.id))
  const isBanker = self?.id === state.bankerId
  const hasBet = gateOrder.some(gate => state.gates[gate].bets.some(bet => bet.playerId === self?.id))
  const myBets = gateOrder.flatMap(gate => state.gates[gate].bets).filter(bet => bet.playerId === self?.id)
  const remaining = useCountdown(state)
  const seconds = remaining === null ? null : Math.ceil(remaining / 1000)
  const disconnected = state.players.filter(player => !player.left && !player.online)
  const onlineCount = state.players.filter(player => !player.left && player.online).length
  const capacityPercent = state.limit ? Math.min(100, state.accepted / state.limit * 100) : 0
  const bankerNetLabel = `${state.bankerNet > 0 ? '+' : ''}${state.bankerNet.toLocaleString()} 豆`
  const refillRemaining = Math.max(0, MAX_REFILL_COUNT - state.refillCount)
  const betCap = Math.max(0, Math.min(self?.beans ?? 0, state.limit - state.accepted))
  const canRequestRefill = !isSpectator && !isBanker && self?.beans === 0 && state.canRefill && state.refillCount < MAX_REFILL_COUNT
  const canArrangeBanker = isBanker
    && (state.phase === 'banker_arrange' || (state.phase === 'gate_arrange' && state.dealMode === 'normal'))
    && state.bankerHand.cards.length === 4
    && !state.bankerHand.locked
  const selectableGate = (gate: GateId) => state.gates[gate].pickerId === self?.id
    && state.gates[gate].hand.cards.length === 4
    && !state.gates[gate].hand.locked
  const canPickGate = (gate: GateId) => !isSpectator
    && connected
    && !busy
    && state.phase === 'gate_arrange'
    && state.gates[gate].bets.some(bet => bet.playerId === self?.id)
    && !state.gates[gate].pickerId
    && state.gates[gate].hand.cards.length === 4
    && !state.gates[gate].hand.locked
  const arrangePreview = useMemo(
    () => (arranging ? previewSplit(arranging.cards, arranging.selectedIds) : null),
    [arranging],
  )

  async function act(type: Parameters<typeof sendAction>[0], payload?: Record<string, unknown>) {
    if (busy) return
    setBusy(type === 'DEAL_ROUND' ? type + payload?.count : type)
    try {
      await sendAction(type, payload)
      return true
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : '操作失败')
    } finally {
      setBusy('')
    }
  }

  function openArrange(seat: SeatId, hand: CardView[]) {
    const cards = hand.filter((card): card is Card => card.id !== undefined && !card.hidden)
    if (cards.length !== 4 || isSpectator) return
    setArranging({
      seat,
      cards,
      selectedIds: suggestedPairIndexes.map(index => cards[index]?.id).filter((id): id is string => Boolean(id)),
    })
  }

  function toggleArrangeCard(cardId: string) {
    setArranging(current => {
      if (!current) return current
      if (current.selectedIds.includes(cardId)) {
        return { ...current, selectedIds: current.selectedIds.filter(id => id !== cardId) }
      }
      if (current.selectedIds.length >= 2) {
        return { ...current, selectedIds: [current.selectedIds[1], cardId] }
      }
      return { ...current, selectedIds: [...current.selectedIds, cardId] }
    })
  }

  function restoreSuggestion() {
    setArranging(current => (current
      ? { ...current, selectedIds: suggestedPairIndexes.map(index => current.cards[index]?.id).filter((id): id is string => Boolean(id)) }
      : current))
  }

  async function submitArrange() {
    if (!arranging || arranging.selectedIds.length !== 2) return
    const { seat, selectedIds } = arranging
    if (await act('ARRANGE_HAND', { seat, selectedCardIds: selectedIds })) setArranging(null)
  }

  function confirmLeave() {
    setDrawerOpen(false)
    if (confirm(isSpectator ? '结束旁观并返回大厅？' : '主动离开不会撤销本局已生效的下注，确定返回大厅？')) {
      void voice.controller.close()
      void onLeave()
    }
  }

  function confirmDissolve() {
    setDrawerOpen(false)
    if (confirm('结束房间会结算最终输赢并让所有人离桌，确定继续？')) void onDissolve()
  }

  const disabled = Boolean(busy) || !connected || remaining === 0

  return (
    <main className="table-screen">
      <TableTopbar title={room.name} theme={theme} voice={voice} spectator={isSpectator}
        onBack={confirmLeave} onRules={() => setRulesOpen(true)} onToggleTheme={onToggleTheme}
        summary={<>
          <i className={`online-dot ${connected ? '' : 'offline'}`} aria-hidden="true" />
          第 {state.round} 局 · {state.phaseLabel}
          {seconds !== null && <em className={seconds <= 5 ? 'urgent' : ''}> {seconds}s</em>}
        </>}>
        <span className="beans-pill">{isSpectator ? '旁观' : `${self?.beans.toLocaleString() ?? 0} 豆`}</span>
        <button type="button" className="glass-circle" aria-label="打开牌桌抽屉" onClick={() => setDrawerOpen(true)}>
          <MoreHorizontal aria-hidden="true" />
        </button>
      </TableTopbar>
      {rulesOpen && <RulesModal settings={state} onClose={() => setRulesOpen(false)} />}

      {state.phase === 'paused' && (
        <p className="pause-note">对局已暂停 · {state.pausedReason ?? '等待掉线玩家重连'}</p>
      )}

      <div className="table-body">
        <div className="capacity-pill">
          <div className="push-capacity-status">
            <span>接注 {state.accepted.toLocaleString()} / {state.limit.toLocaleString()}</span>
            {speakers.length > 0 && <span className="push-voice-speakers" aria-label="正在说话">
              {speakers.map(player => <VoiceAvatar key={player.id} player={player} speaking />)}
            </span>}
          </div>
          <div className="capacity-track"><i style={{ width: `${capacityPercent}%` }} /></div>
        </div>

        <div className="table-board">
          <Seat
            id="heaven"
            hand={state.gates.heaven.hand}
            gate={state.gates.heaven}
            players={state.players}
            selfId={state.selfId}
            canPick={canPickGate('heaven')}
            onPick={() => act('CLAIM_GATE_PICK', { gate: 'heaven' })}
          />
          <div className="center-capsule">
            切牌 {state.cutRank ?? '—'} · 首发 {state.firstSeat ? firstSeatNames[state.firstSeat] : '待定'}
          </div>
          <Seat
            id="exit"
            hand={state.gates.exit.hand}
            gate={state.gates.exit}
            players={state.players}
            selfId={state.selfId}
            canPick={canPickGate('exit')}
            onPick={() => act('CLAIM_GATE_PICK', { gate: 'exit' })}
          />
          <Seat
            id="end"
            hand={state.gates.end.hand}
            gate={state.gates.end}
            players={state.players}
            selfId={state.selfId}
            canPick={canPickGate('end')}
            onPick={() => act('CLAIM_GATE_PICK', { gate: 'end' })}
          />
          <Seat id="banker" hand={state.bankerHand} banker={banker} players={state.players} selfId={state.selfId} />
        </div>
      </div>

      <footer className="action-dock glass-island">
        <p className="dock-hint">{getInstruction(state, isBanker, hasBet, isRoomHost)}</p>
        {isSpectator && state.phase === 'settled' && Boolean(state.roundResults?.length) && (
          <ul className="round-results" aria-label="本局输赢">
            {state.roundResults?.map(result => (
              <li key={result.userId}>
                {state.players.find(player => player.id === result.userId)?.name ?? result.userId}
                <strong className={result.net > 0 ? 'positive' : result.net < 0 ? 'negative' : ''}>{result.net > 0 ? '+' : ''}{result.net.toLocaleString()} 豆</strong>
              </li>
            ))}
          </ul>
        )}

        {!isSpectator && state.phase === 'waiting_start' && isRoomHost && (
          <button type="button" className="primary-capsule" aria-busy={busy === 'START_GAME'} disabled={disabled} onClick={() => act('START_GAME')}>开始游戏</button>
        )}

        {!isSpectator && state.phase === 'set_limit' && isBanker && (
          <>
            <div className="chip-row">
              {LIMIT_PRESETS.map(value => (
                <button key={value} type="button" className={`chip ${limit === value ? 'active' : ''}`} onClick={() => setLimit(value)}>{value}</button>
              ))}
              <label className="amount-field">
                <input
                  aria-label="本局接注上限"
                  inputMode="numeric"
                  type="number"
                  min="1"
                  value={limit || ''}
                  onChange={event => setLimit(Number(event.target.value) || 0)}
                />
                <span>豆</span>
              </label>
            </div>
            <button type="button" className="primary-capsule" aria-busy={busy === 'SET_LIMIT'} disabled={disabled || limit < 1} onClick={() => act('SET_LIMIT', { limit })}>确认开注</button>
          </>
        )}

        {!isSpectator && state.phase === 'betting' && !isBanker && (
          <>
            <div className="segmented" role="group" aria-label="选择下注门位">
              {gateOrder.map(gate => (
                <button key={gate} type="button" aria-pressed={betGate === gate} className={betGate === gate ? 'active' : ''} onClick={() => setBetGate(gate)}>
                  {gateNames[gate]}
                </button>
              ))}
            </div>
            <div className="chip-row">
              {BET_CHIPS.map(value => (
                <button key={value} type="button" className={`chip ${betAmount === value ? 'active' : ''}`} onClick={() => setBetAmount(value)}>{value}</button>
              ))}
              <label className="amount-field">
                <input
                  aria-label="下注豆数"
                  inputMode="numeric"
                  type="number"
                  min="1"
                  max={betCap || undefined}
                  value={betAmount || ''}
                  onChange={event => setBetAmount(Number(event.target.value) || 0)}
                />
                <span>豆</span>
              </label>
            </div>
            <button
              type="button"
              className="primary-capsule"
              aria-busy={busy === 'PLACE_BET'} disabled={disabled || betAmount < 1 || betAmount > betCap}
              onClick={() => act('PLACE_BET', { gate: betGate, amount: betAmount })}
            >
              押{gateNames[betGate]} · {betAmount.toLocaleString()} 豆
            </button>
          </>
        )}

        {!isSpectator && state.phase === 'betting' && isBanker && (
          <button type="button" className="primary-capsule" aria-busy={busy === 'CLOSE_BETTING'} disabled={disabled || state.accepted <= 0} onClick={() => act('CLOSE_BETTING')}>截止下注</button>
        )}

        {!isSpectator && state.phase === 'cutting' && !isBanker && hasBet && !state.cutOwnerId && (
          <button type="button" className="primary-capsule" aria-busy={busy === 'CLAIM_CUT'} disabled={disabled} onClick={() => act('CLAIM_CUT')}>抢切牌</button>
        )}

        {!isSpectator && state.phase === 'cutting' && state.cutOwnerId === state.selfId && !state.cutRank && (
          <>
            <label className="cut-slider">
              <span>切牌位置 · 第 {cutIndex} 张</span>
              <input aria-label="切牌位置" type="range" min="1" max="31" value={cutIndex} onChange={event => setCutIndex(Number(event.target.value))} />
            </label>
            <button type="button" className="primary-capsule" aria-busy={busy === 'EXECUTE_CUT'} disabled={disabled} onClick={() => act('EXECUTE_CUT', { cutIndex })}>确认切牌</button>
          </>
        )}

        {!isSpectator && state.phase === 'dealing' && isBanker && (
          <>
            <div className="segmented" role="group" aria-label="每门发牌张数">
              {[1, 2, 3, 4].map(count => (
                <button
                  key={count}
                  type="button"
                  aria-busy={busy === 'DEAL_ROUND' + count} disabled={disabled || count > state.remainingPerSeat}
                  onClick={() => act('DEAL_ROUND', { count })}
                >
                  {count}
                </button>
              ))}
            </div>
            {(state.cutRank === 5 || state.cutRank === 9) && !state.dealMode && (
              <button type="button" className="danger-capsule" aria-busy={busy === 'SELECT_CANNON'} disabled={disabled} onClick={() => act('SELECT_CANNON')}>打炮</button>
            )}
          </>
        )}

        {!isSpectator && canArrangeBanker && (
          <button type="button" className="primary-capsule" disabled={disabled} onClick={() => openArrange('banker', state.bankerHand.cards)}>拆牌出庄</button>
        )}

        {!isSpectator && gateOrder.filter(selectableGate).map(gate => (
          <button key={gate} type="button" className="primary-capsule" disabled={disabled} onClick={() => openArrange(gate, state.gates[gate].hand.cards)}>
            组合{gateNames[gate]}
          </button>
        ))}

        {!isSpectator && state.phase === 'settled' && isBanker && (
          <button type="button" className="primary-capsule" aria-busy={busy === 'NEXT_ROUND'} disabled={disabled} onClick={() => act('NEXT_ROUND')}>开启下一局</button>
        )}

        {canRequestRefill && (
          <div className="refill-callout">
            <div>
              <b>欢乐豆已用完</b>
              <small>已补领 {state.refillCount} 次 · 剩余 {refillRemaining} 次 · 累计本金 {state.totalPrincipal.toLocaleString()} 豆</small>
            </div>
            <button type="button" className="primary-capsule" aria-busy={busy === 'REFILL_BEANS'} disabled={disabled} onClick={() => act('REFILL_BEANS')}>
              {busy === 'REFILL_BEANS' ? '正在申请…' : !connected ? '重连后可补领' : '申请 5,000 豆'}
            </button>
          </div>
        )}
      </footer>

      {arranging && (
        <div className="sheet-scrim" role="presentation" onClick={() => setArranging(null)}>
          <section
            className="bottom-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="arrange-title"
            onClick={event => event.stopPropagation()}
          >
            <div className="sheet-grabber" />
            <header className="sheet-head">
              <h2 id="arrange-title">{arranging.seat === 'banker' ? '拆牌出庄' : `组合${seatNames[arranging.seat]}`}</h2>
              <button type="button" className="text-action" onClick={restoreSuggestion}>恢复推荐</button>
            </header>
            <div className="sheet-cards">
              {arranging.cards.map(card => (
                <PlayingCard
                  key={card.id}
                  card={card}
                  selected={arranging.selectedIds.includes(card.id)}
                  onClick={() => toggleArrangeCard(card.id)}
                />
              ))}
            </div>
            <div className="split-preview" aria-live="polite">
              {arrangePreview ? (
                <>
                  <span className={`pair-pill ${arrangePreview.headBomb ? 'bomb' : ''}`}><b>头</b>{arrangePreview.headLabel}</span>
                  <span className={`pair-pill ${arrangePreview.tailBomb ? 'bomb' : ''}`}><b>尾</b>{arrangePreview.tailLabel}</span>
                </>
              ) : (
                <span className="pair-pill muted">已选 {arranging.selectedIds.length}/2 张</span>
              )}
            </div>
            <button
              type="button"
              className="primary-capsule"
              aria-busy={busy === 'ARRANGE_HAND'} disabled={busy === 'ARRANGE_HAND' || arranging.selectedIds.length !== 2}
              onClick={() => void submitArrange()}
            >
              确认锁定头尾
            </button>
          </section>
        </div>
      )}

      <div className={`drawer-scrim ${drawerOpen ? 'open' : ''}`} role="presentation" onClick={() => setDrawerOpen(false)} />
      <aside className={`drawer ${drawerOpen ? 'open' : ''}`} aria-hidden={!drawerOpen} aria-label="牌桌抽屉">
        <header className="drawer-head">
          <div>
            <b>{room.name}</b>
            <small>{onlineCount}/{state.players.length} 在线</small>
          </div>
          <button type="button" className="glass-circle" aria-label="关闭抽屉" onClick={() => setDrawerOpen(false)}>
            <X />
          </button>
        </header>

        <div className="drawer-body">
          <VoiceRoster voice={voice} players={state.players} />
          <section className="drawer-block">
            <h3>本桌玩家</h3>
            <ul className="player-list">
              {state.players.map(player => {
                const isBankerRow = player.isBanker || player.id === state.bankerId
                return (
                  <li key={player.id}>
                    <VoiceAvatar player={player} speaking={voice.state.speaking.has(player.id)}
                      className={`avatar ${player.online ? '' : 'offline'}`} />
                    <div className="player-copy">
                      <b>
                        {player.name}{player.left && <em>已离桌</em>}
                        {player.id === state.selfId && <em>我</em>}
                      </b>
                      <small className={isBankerRow ? (state.bankerNet > 0 ? 'positive' : state.bankerNet < 0 ? 'negative' : '') : ''}>
                        {isBankerRow
                          ? `庄家盈亏 ${bankerNetLabel}`
                          : player.role === 'spectator' ? '旁观中' : `${player.beans.toLocaleString()} 豆`}
                      </small>
                    </div>
                    <i className={`online-dot ${player.online ? '' : 'offline'}`} />
                  </li>
                )
              })}
            </ul>
            {disconnected.length > 0 && (
              <p className="drawer-note">等待重连：{disconnected.map(player => player.name).join('、')}</p>
            )}
          </section>

          <section className="drawer-block">
            <h3>本局我的下注</h3>
            <div className="stat-rows">
              {gateOrder.map(gate => {
                const amount = myBets.filter(bet => bet.gate === gate).reduce((sum, bet) => sum + bet.amount, 0)
                return (
                  <div key={gate}>
                    <span>{gateNames[gate]}</span>
                    <b>{amount ? `${amount.toLocaleString()} 豆` : '—'}</b>
                  </div>
                )
              })}
            </div>
          </section>

          <section className="drawer-block">
            <h3>补领与本金</h3>
            <div className="stat-rows">
              <div><span>补领次数</span><b>已领 {state.refillCount} · 剩余 {refillRemaining}</b></div>
              <div><span>累计本金</span><b>{state.totalPrincipal.toLocaleString()} 豆</b></div>
            </div>
          </section>

          <section className="drawer-block">
            <h3>牌桌动态</h3>
            <ul className="activity-list">
              {state.activity.slice(0, 6).map((line, index) => <li key={index}>{line}</li>)}
            </ul>
          </section>

        </div>

        <footer className="drawer-foot">
          <button type="button" className="secondary-capsule" onClick={confirmLeave}>离开房间</button>
          {isRoomHost && (
            <button type="button" className="danger-capsule" disabled={!connected || Boolean(busy)} onClick={confirmDissolve}>结束并解散</button>
          )}
        </footer>
      </aside>
    </main>
  )
}

function getInstruction(state: PushStoneState, isBanker: boolean, hasBet: boolean, isRoomHost: boolean) {
  if (state.phase === 'paused') return '等待掉线玩家重连，对局状态已安全保留'
  const map: Record<PushStoneState['phase'], string> = {
    waiting_start: isRoomHost
      ? (state.players.length > 1 ? '人员已入桌，可以开始游戏' : '等待更多玩家入桌，也可直接开始')
      : '等待房主开始游戏',
    banker_signup: '房主已固定为庄家，正在进入接注设置',
    set_limit: isBanker ? '设置本局全桌累计接注上限' : '庄家正在设置接注上限',
    betting: isBanker ? '接注中，可随时截止下注' : '每个门都可多次下注，金额累计',
    cutting: !isBanker && hasBet ? '抢到资格后完成切牌' : '等待有下注的闲家切牌',
    dealing: isBanker ? '选择本轮每个位置获得的张数' : '庄家正在决定本轮发牌张数',
    banker_arrange: isBanker ? '从四张牌中选出两张作为一组' : '庄家正在拆牌，牌面暂不公开',
    gate_arrange: isBanker && state.dealMode === 'normal' ? '与闲家同步完成拆牌' : '有下注的玩家可争抢本门选牌权',
    revealing: '各门已出牌，正在统一公开庄牌',
    settled: '本局已结算，各闲门输赢已标出',
    paused: '',
  }
  return map[state.phase]
}
