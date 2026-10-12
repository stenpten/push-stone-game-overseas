import { useState } from 'react'
import {
  Banknote, CircleDollarSign, Clock3, DoorOpen, Gauge, Gavel, LogOut,
  Menu, Play, Radio, Scissors, Send, Settings2, ShieldAlert,
  Signal, SignalZero, Users, X, Zap, Binoculars, ArrowLeft, Crown,
} from 'lucide-react'
import type { Card, GameState, GateId, Player, RoomListItem, RoomRole, SeatId } from '../types'
import { sendAction } from '../services/socket'
import { MusicControl } from './MusicControl'
import { PlayingCard } from './PlayingCard'
import { Seat } from './Seat'

const gateNames: Record<GateId, string> = { heaven: '天门', exit: '初门', end: '末门' }
const phaseSteps = ['定庄', '接注', '切牌', '发牌', '出牌', '结算']
const phaseIndex: Record<GameState['phase'], number> = {
  waiting_start: -1, banker_signup: 0, set_limit: 0, betting: 1, cutting: 2, dealing: 3,
  banker_arrange: 4, gate_arrange: 4, revealing: 4, settled: 5, paused: -1,
}
const suggestedPairIndexes = [0, 1]
const MAX_REFILL_COUNT = 2
interface Props {
  state: GameState
  room: RoomListItem
  role: RoomRole
  toast: (message: string) => void
  onLeave: () => void | Promise<void>
  onDissolve: () => void | Promise<void>
  connected?: boolean
}

export function TableScreen({ state, room, role, toast, onLeave, onDissolve, connected = true }: Props) {
  const [sidebarOpen, setSidebarOpen] = useState(false)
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
  const isBanker = self?.id === state.bankerId
  const hasBet = Object.values(state.gates).some(g => g.bets.some(b => b.playerId === self?.id))
  const disconnected = state.players.filter(p => !p.online)
  const myBets = Object.values(state.gates).flatMap(g => g.bets).filter(b => b.playerId === self?.id)
  const canArrangeBanker = isBanker && (state.phase === 'banker_arrange' || (state.phase === 'gate_arrange' && state.dealMode === 'normal')) && state.bankerHand.cards.length === 4 && !state.bankerHand.locked
  const selectableGate = (gate: GateId) => state.gates[gate].pickerId === self?.id && state.gates[gate].hand.cards.length === 4 && !state.gates[gate].hand.locked
  const capacityPercent = state.limit ? Math.min(100, state.accepted / state.limit * 100) : 0
  const bankerNetLabel = `${state.bankerNet > 0 ? '+' : ''}${state.bankerNet.toLocaleString()} 豆`
  const refillRemaining = Math.max(0, MAX_REFILL_COUNT - state.refillCount)
  const canRequestRefill = !isSpectator && !isBanker && self?.beans === 0 && state.canRefill && state.refillCount < MAX_REFILL_COUNT

  async function act(type: Parameters<typeof sendAction>[0], payload?: Record<string, unknown>) {
    if (busy) return
    setBusy(type)
    try { await sendAction(type, payload) } catch (reason) { toast(reason instanceof Error ? reason.message : '操作失败') }
    finally { setBusy('') }
  }

  function openArrange(seat: SeatId, cards: Card[]) {
    setArranging({ seat, cards, selectedIds: suggestedPairIndexes.map(index => cards[index]?.id).filter((id): id is string => Boolean(id)) })
  }

  function toggleArrangeCard(cardId: string) {
    setArranging(current => {
      if (!current) return current
      if (current.selectedIds.includes(cardId)) return { ...current, selectedIds: current.selectedIds.filter(id => id !== cardId) }
      if (current.selectedIds.length >= 2) return { ...current, selectedIds: [current.selectedIds[1]!, cardId] }
      return { ...current, selectedIds: [...current.selectedIds, cardId] }
    })
  }

  return (
    <main className="game-shell">
      <header className="topbar">
        <div className="wordmark"><span className="small-seal">十</span><div><b>{room.name}</b><small>{isRoomHost ? '房主庄家 · ' : ''}{isSpectator ? '旁观模式' : '参与下注'}</small></div></div>
        <div className="round-phase">
          <span>第 {state.round} 局</span><i />
          <strong>{state.phaseLabel}</strong>
          {state.countdown !== null && <span className={state.countdown <= 5 ? 'urgent' : ''}><Clock3 size={16} />{state.countdown}s</span>}
        </div>
        <div className="top-actions"><span className={`room-role-pill ${isSpectator ? 'spectator' : ''}`}>{isSpectator ? <Binoculars size={13} /> : isRoomHost ? <Crown size={13} /> : <Users size={13} />}{isSpectator ? '旁观' : isRoomHost ? '房主' : '参与'}</span><span className={`connection-pill ${connected ? '' : 'offline'}`} role="status" aria-live="polite">{connected ? <Signal size={13} /> : <SignalZero size={13} />}<i />{connected ? '牌桌在线' : '正在重连'}</span><span className="beans"><CircleDollarSign size={18} />{self?.beans.toLocaleString() ?? 0}<small>欢乐豆</small></span><MusicControl inline /><button aria-label="打开牌桌玩家与动态" className="icon-btn mobile-only" onClick={() => setSidebarOpen(true)}><Menu /></button></div>
      </header>

      {state.phase === 'paused' && <div className="pause-banner"><ShieldAlert size={19} /><b>对局已暂停</b><span>{state.pausedReason ?? '参与者异常掉线，正在等待重连。所有状态与倒计时均已保留。'}</span></div>}

      <div className="content-grid">
        <aside className={`sidebar left-sidebar ${sidebarOpen ? 'open' : ''}`}>
          <button aria-label="关闭玩家面板" className="icon-btn close-sidebar" onClick={() => setSidebarOpen(false)}><X /></button>
          <section className="side-block roster">
            <header><span><Users size={17} />本桌玩家</span><em>{state.players.filter(p => p.online).length}/{state.players.length} 在线</em></header>
            <div className="player-list">{state.players.map(player => <div className="player-row" key={player.id}><span className={`avatar ${!player.online ? 'offline' : ''}`}>{player.name.slice(-1)}</span><div><b>{player.name}{player.isSelf || player.id === state.selfId ? '（我）' : ''}</b><small className={player.isBanker || player.id === state.bankerId ? (state.bankerNet > 0 ? 'positive' : state.bankerNet < 0 ? 'negative' : '') : ''}>{player.isBanker || player.id === state.bankerId ? `庄家盈亏 ${bankerNetLabel}` : player.role === 'spectator' ? '旁观中' : `${player.beans.toLocaleString()} 豆`}</small></div><i className={player.online ? 'online' : ''} title={player.online ? '在线' : '掉线'} /></div>)}</div>
          </section>
          {disconnected.length > 0 && <section className="reconnect-block"><Radio size={17} /><div><b>等待重连</b><span>{disconnected.map(p => p.name).join('、')} 掉线，牌局不会托管。</span></div></section>}
          <section className="side-block compact-log"><header><span><Radio size={17} />牌桌动态</span></header>{state.activity.slice(0, 4).map((line, i) => <p key={i}>{line}</p>)}</section>
        </aside>

        <section className="table-column">
          <div className="stepper">{phaseSteps.map((step, index) => <div key={step} className={index < phaseIndex[state.phase] ? 'done' : index === phaseIndex[state.phase] ? 'current' : ''}><i>{index + 1}</i><span>{step}</span></div>)}</div>
          <div className="table-frame">
            <div className="corner corner-tl" /><div className="corner corner-tr" /><div className="corner corner-bl" /><div className="corner corner-br" />
            <div className="felt">
              <Seat id="heaven" className="north-seat" hand={state.gates.heaven.hand} gate={state.gates.heaven} players={state.players} canPick={!isSpectator && connected && !busy && state.phase === 'gate_arrange' && hasBet && state.gates.heaven.bets.some(b => b.playerId === self?.id) && !state.gates.heaven.pickerId} onPick={() => act('CLAIM_GATE_PICK', { gate: 'heaven' })} />
              <Seat id="exit" className="west-seat" hand={state.gates.exit.hand} gate={state.gates.exit} players={state.players} canPick={!isSpectator && connected && !busy && state.phase === 'gate_arrange' && state.gates.exit.bets.some(b => b.playerId === self?.id) && !state.gates.exit.pickerId} onPick={() => act('CLAIM_GATE_PICK', { gate: 'exit' })} />
              <div className="table-center">
                <div className="center-mark"><span>推</span><i /><span>大十</span></div>
                <div className="deal-info"><small>切牌点数</small><b>{state.cutRank ?? '—'}</b><small>首发</small><strong>{state.firstSeat ? ({ heaven: '天门', exit: '初门', end: '末门', banker: '庄' } as Record<SeatId, string>)[state.firstSeat] : '待定'}</strong></div>
              </div>
              <Seat id="end" className="east-seat" hand={state.gates.end.hand} gate={state.gates.end} players={state.players} canPick={!isSpectator && connected && !busy && state.phase === 'gate_arrange' && state.gates.end.bets.some(b => b.playerId === self?.id) && !state.gates.end.pickerId} onPick={() => act('CLAIM_GATE_PICK', { gate: 'end' })} />
              <Seat id="banker" className="south-seat" hand={state.bankerHand} banker={banker} players={state.players} />
            </div>
          </div>

          <section className="action-dock">
            <div className="dock-context"><small>当前操作</small><b>{getInstruction(state, isBanker, hasBet, isRoomHost)}</b></div>
            <div className="dock-controls">
              {isSpectator && <div className="spectator-notice"><Binoculars size={17} />旁观模式仅可查看牌局，不参与本桌操作</div>}
              {!isSpectator && isRoomHost && state.phase === 'waiting_start' && <button disabled={Boolean(busy) || !connected} className="primary-btn start-game-btn" onClick={() => act('START_GAME')}><Play size={18} />开始游戏</button>}
              {!isSpectator && !isRoomHost && state.phase === 'waiting_start' && <div className="spectator-notice"><Clock3 size={17} />等待房主开始游戏</div>}
              {!isSpectator && state.phase === 'set_limit' && isBanker && <><label className="inline-input"><span>接注上限</span><input aria-label="本局接注上限" inputMode="numeric" type="number" min="1" value={limit === 0 ? '' : limit} onChange={e => setLimit(+e.target.value)} /></label><button disabled={Boolean(busy) || !connected || limit < 1} className="primary-btn" onClick={() => act('SET_LIMIT', { limit })}><Gauge size={17} />确认开注</button></>}
              {!isSpectator && state.phase === 'betting' && !isBanker && <><div className="gate-switch" role="group" aria-label="选择下注门位">{(['exit', 'heaven', 'end'] as GateId[]).map(g => <button aria-pressed={betGate === g} className={betGate === g ? 'active' : ''} key={g} onClick={() => setBetGate(g)}>{gateNames[g]}</button>)}</div><label className="inline-input amount"><Banknote size={17} /><input aria-label="下注欢乐豆数量" inputMode="numeric" type="number" min="1" max={Math.min(self?.beans ?? 0, state.limit - state.accepted)} value={betAmount} onChange={e => setBetAmount(+e.target.value)} /></label><button disabled={Boolean(busy) || !connected || betAmount < 1 || betAmount > Math.min(self?.beans ?? 0, state.limit - state.accepted)} className="primary-btn" onClick={() => act('PLACE_BET', { gate: betGate, amount: betAmount })}><Send size={17} />确认下注</button></>}
              {!isSpectator && state.phase === 'betting' && isBanker && <button disabled={Boolean(busy) || !connected || state.accepted <= 0} className="primary-btn" onClick={() => act('CLOSE_BETTING')}><Gavel size={17} />截止下注</button>}
              {!isSpectator && state.phase === 'cutting' && !isBanker && hasBet && !state.cutOwnerId && <button disabled={Boolean(busy) || !connected} className="primary-btn pulse" onClick={() => act('CLAIM_CUT')}><Scissors size={17} />抢切牌</button>}
              {!isSpectator && state.phase === 'cutting' && state.cutOwnerId === state.selfId && !state.cutRank && <div className="cut-control"><label><span>切牌位置 · 第 {cutIndex} 张</span><input aria-label="切牌位置" type="range" min="1" max="31" value={cutIndex} onChange={e => setCutIndex(+e.target.value)} /></label><button disabled={Boolean(busy) || !connected} className="primary-btn" onClick={() => act('EXECUTE_CUT', { cutIndex })}><Scissors size={17} />确认切牌</button></div>}
              {!isSpectator && state.phase === 'dealing' && isBanker && <><div className="deal-buttons">{[1,2,3,4].map(n => <button key={n} disabled={Boolean(busy) || !connected || n > state.remainingPerSeat} onClick={() => act('DEAL_ROUND', { count: n })}>每门发 {n} 张</button>)}</div>{(state.cutRank === 5 || state.cutRank === 9) && !state.dealMode && <button disabled={Boolean(busy) || !connected} className="danger-btn" onClick={() => act('SELECT_CANNON')}><Zap size={17} />打炮</button>}</>}
              {!isSpectator && canArrangeBanker && <button disabled={Boolean(busy) || !connected} className="primary-btn" onClick={() => openArrange('banker', state.bankerHand.cards)}><Settings2 size={17} />拆牌出庄</button>}
              {!isSpectator && (['heaven','exit','end'] as GateId[]).filter(selectableGate).map(g => <button disabled={Boolean(busy) || !connected} key={g} className="primary-btn" onClick={() => openArrange(g, state.gates[g].hand.cards)}><Settings2 size={17} />组合{gateNames[g]}</button>)}
              {canRequestRefill && <div className="refill-callout"><span><b>欢乐豆已用完</b><small>已补领 {state.refillCount} 次 · 剩余 {refillRemaining} 次 · 累计本金 {state.totalPrincipal.toLocaleString()} 豆</small></span><button disabled={Boolean(busy) || !connected} className="primary-btn refill-btn" onClick={() => act('REFILL_BEANS')}><CircleDollarSign size={17} />{busy === 'REFILL_BEANS' ? '正在申请…' : !connected ? '重连后可补领' : '申请 5000 豆'}</button></div>}
              {!isSpectator && state.phase === 'settled' && isBanker && <button disabled={Boolean(busy) || !connected} className="primary-btn" onClick={() => act('NEXT_ROUND')}>开启下一局</button>}
              <button disabled={Boolean(busy)} className="ghost-btn" onClick={() => { if (confirm(isSpectator ? '确定结束旁观并返回大厅？' : '主动离开不会撤销本局已生效的下注，确定返回大厅？')) void onLeave() }}><ArrowLeft size={16} />返回大厅</button>
              {isRoomHost && <button disabled={Boolean(busy) || !connected} className="ghost-btn danger-text" onClick={() => { if (confirm('结束房间会结算最终输赢并让所有人离桌，确定继续？')) void onDissolve() }}><DoorOpen size={16} />结束并解散</button>}
            </div>
          </section>
        </section>

        <aside className="sidebar right-sidebar">
          <section className="capacity-card"><header><span>本局接注</span><em>{capacityPercent.toFixed(0)}%</em></header><div className="capacity-main"><b>{state.accepted.toLocaleString()}</b><span>/ {state.limit.toLocaleString()} 豆</span></div><div className="progress"><i style={{ width: `${capacityPercent}%` }} /></div><footer><span>已接 {state.accepted.toLocaleString()}</span><span>剩余 {Math.max(0, state.limit-state.accepted).toLocaleString()}</span></footer><div className={`banker-net ${state.bankerNet > 0 ? 'positive' : state.bankerNet < 0 ? 'negative' : ''}`}><span>庄家累计盈亏</span><b>{bankerNetLabel}</b></div></section>
          <section className="my-bets"><header>我的下注</header>{(['heaven','exit','end'] as GateId[]).map(g => { const amount = myBets.filter(b => b.gate === g).reduce((s,b) => s+b.amount, 0); return <div key={g}><span>{gateNames[g]}</span><b>{amount ? `${amount.toLocaleString()} 豆` : '—'}</b></div> })}<div className="refill-stat"><span>补领进度</span><b>已领 {state.refillCount} · 剩余 {refillRemaining}</b></div><div className="refill-stat"><span>累计本金</span><b>{state.totalPrincipal.toLocaleString()} 豆</b></div></section>
          <button className="logout-link" onClick={() => void onLeave()}><ArrowLeft size={15} />返回大厅</button>
        </aside>
      </div>

      {arranging && <div className="modal-backdrop" role="presentation"><section className="arrange-modal" role="dialog" aria-modal="true" aria-labelledby="arrange-title"><button aria-label="关闭出牌窗口" className="modal-close" onClick={() => setArranging(null)}><X /></button><span className="panel-kicker">SELECT PAIR</span><h2 id="arrange-title">从四张牌中选择两张</h2><p>已为你预选一组推荐牌，仅供参考。点击任意牌可取消或重选；前端只提交所选两张牌，头尾由服务端按牌力确定。</p><div className="selection-status" aria-live="polite"><span>已选 {arranging.selectedIds.length}/2 张</span><button type="button" onClick={() => setArranging(current => current ? { ...current, selectedIds: suggestedPairIndexes.map(index => current.cards[index]?.id).filter((id): id is string => Boolean(id)) } : current)}>恢复推荐</button></div><div className="manual-card-picker">{arranging.cards.map(card => { const order = arranging.selectedIds.indexOf(card.id); return <PlayingCard key={card.id} card={card} selected={order >= 0} selectionOrder={order >= 0 ? order + 1 : undefined} onClick={() => toggleArrangeCard(card.id)} /> })}</div><p className="selection-help">选满两张即可提交；若已选满，再点未选牌会替换最早选中的一张。</p><div className="modal-actions"><button className="ghost-btn" onClick={() => setArranging(null)}>取消</button><button disabled={busy === 'ARRANGE_HAND' || arranging.selectedIds.length !== 2} className="primary-btn" onClick={async () => { await act('ARRANGE_HAND', { seat: arranging.seat, selectedCardIds: arranging.selectedIds }); setArranging(null) }}><Gavel size={17} />提交所选两张牌</button></div></section></div>}
    </main>
  )
}

function getInstruction(state: GameState, isBanker: boolean, hasBet: boolean, isRoomHost: boolean) {
  if (state.phase === 'paused') return '等待掉线玩家重连，对局状态已安全保留'
  const map: Record<GameState['phase'], string> = {
    waiting_start: isRoomHost
      ? (state.players.length > 1 ? '人员已入桌，可以开始游戏' : '等待更多玩家入桌，也可直接开始')
      : '房主尚未开始游戏，请稍候',
    banker_signup: '房主已固定为庄家，正在进入接注设置',
    set_limit: isBanker ? '请设置本局全桌累计接注上限' : '庄家正在设置接注上限',
    betting: isBanker ? '接注中，你可以随时截止下注' : '每个门都可多次下注，金额会累计',
    cutting: !isBanker && hasBet ? '抢到资格后完成切牌' : '等待有下注的闲家切牌',
    dealing: isBanker ? '选择本轮每个位置获得的张数' : '庄家正在决定本轮发牌张数',
    banker_arrange: isBanker ? '请从三种拆法中选择并锁定庄牌' : '庄家正在拆牌，牌面暂不公开',
    gate_arrange: isBanker && state.dealMode === 'normal' ? '请与闲家同步完成拆牌' : '有下注的玩家可争抢本门选牌权',
    revealing: '各门已出牌，正在统一公开庄牌',
    settled: '本局已结算，牌桌已标出各闲门输赢', paused: '',
  }
  return map[state.phase]
}
