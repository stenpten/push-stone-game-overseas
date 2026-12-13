import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, CircleDot, RefreshCw, Trash2, UsersRound, X } from 'lucide-react'
import { gameLabels, gameTypes } from '../lib/gameModes'
import { AdminRequestError, adminApi } from '../services/adminApi'
import type {
  AdminDebugCard, AdminNiuniuRoom, AdminPushStoneRoom, AdminRoomDetail, AdminRoomListItem, AdminZhajinhuaRoom, GameType, Suit,
} from '../types'
import { PlayingCard } from './PlayingCard'

const positionOrder = ['banker', 'tian', 'chu', 'mo']
const suits: Suit[] = ['spade', 'heart', 'club', 'diamond']
const filters = ['all', ...gameTypes] as const
const number = new Intl.NumberFormat('zh-CN')

/** 后台不展示原始英文技术值，统一映射为中文。 */
const balanceLabels: Record<string, string> = {
  'ledger-zero': '0 豆零和',
  'room-v1': '10,000 豆补豆',
  'room-v2': '10,000 豆补豆',
  'global-v1': '账号余额',
}

function balanceLabel(mode: string) {
  return balanceLabels[mode] ?? mode
}

function toCard(card: AdminDebugCard) {
  return { id: card.id, rank: card.rank, suit: suits.includes(card.suit as Suit) ? (card.suit as Suit) : 'spade' }
}

interface Props {
  onUnauthorized: () => void
  refreshKey?: number
}

export function AdminRoomsPanel({ onUnauthorized, refreshKey = 0 }: Props) {
  const [rooms, setRooms] = useState<AdminRoomListItem[]>([])
  const [filter, setFilter] = useState<(typeof filters)[number]>('all')
  const [selected, setSelected] = useState<AdminRoomDetail | null>(null)
  const [syncedAt, setSyncedAt] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<{ roomId: string; name: string } | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const roomRequestRef = useRef(0)
  const detailPending = useRef(false)

  const handleError = useCallback((reason: unknown, fallback: string) => {
    setError(reason instanceof Error ? reason.message : fallback)
    if (reason instanceof AdminRequestError && reason.status === 401) onUnauthorized()
  }, [onUnauthorized])

  const loadRooms = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const result = await adminApi.rooms()
      setRooms(result.rooms)
      setSyncedAt(result.syncedAt)
    } catch (reason) {
      handleError(reason, '房间列表加载失败')
    } finally {
      setLoading(false)
    }
  }, [handleError])

  const loadRoom = useCallback(async (roomId: string, quiet = false) => {
    if (quiet && detailPending.current) return
    const requestId = roomRequestRef.current + 1
    roomRequestRef.current = requestId
    detailPending.current = true
    if (!quiet) setLoading(true)
    setError('')
    try {
      const result = await adminApi.room(roomId, !quiet)
      if (requestId !== roomRequestRef.current) return
      setSelected(result.room)
      setSyncedAt(result.syncedAt)
    } catch (reason) {
      if (requestId !== roomRequestRef.current) return
      handleError(reason, '房间调试信息加载失败')
    } finally {
      if (requestId === roomRequestRef.current) {
        detailPending.current = false
        if (!quiet) setLoading(false)
      }
    }
  }, [handleError])

  useEffect(() => {
    void loadRooms()
  }, [loadRooms, refreshKey])

  const selectedId = selected?.roomId
  useEffect(() => {
    if (!selectedId) return
    let timer: number | undefined
    function sync() {
      window.clearInterval(timer)
      if (!document.hidden && selectedId) {
        void loadRoom(selectedId, true)
        timer = window.setInterval(() => void loadRoom(selectedId, true), 2000)
      }
    }
    if (!document.hidden) timer = window.setInterval(() => void loadRoom(selectedId, true), 2000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [selectedId, loadRoom])

  function backToRooms() {
    roomRequestRef.current++
    detailPending.current = false
    setSelected(null)
    void loadRooms()
  }

  function openDelete(roomId: string, name: string) {
    setDeleteTarget({ roomId, name })
    setDeleteError('')
  }

  async function submitDelete() {
    if (!deleteTarget || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError('')
    try {
      await adminApi.deleteRoom(deleteTarget.roomId)
      if (selected?.roomId === deleteTarget.roomId) {
        roomRequestRef.current++
        detailPending.current = false
        setSelected(null)
      }
      setDeleteTarget(null)
      await loadRooms()
    } catch (reason) {
      handleError(reason, '删除对局失败')
      if (reason instanceof AdminRequestError && reason.status === 404) setDeleteTarget(null)
      else setDeleteError(reason instanceof Error ? reason.message : '删除对局失败')
    } finally {
      setDeleteBusy(false)
    }
  }

  if (selected) {
    return (
      <section className="admin-content" aria-labelledby="room-debug-title">
        <header className="glass-island admin-room-head">
          <div className="admin-room-head-top">
            <button type="button" className="glass-circle" aria-label="返回房间列表" onClick={backToRooms}><ArrowLeft /></button>
            <h2 id="room-debug-title" title={selected.name}>{selected.name}</h2>
            <button type="button" className="glass-circle" aria-label="立即同步" disabled={loading} onClick={() => void loadRoom(selected.roomId)}>
              <RefreshCw className={loading ? 'spinning' : ''} />
            </button>
            <button type="button" className="admin-delete-btn" onClick={() => openDelete(selected.roomId, selected.name)}>
              <Trash2 />
              删除
            </button>
          </div>
          <div className="admin-room-head-meta">
            <GameBadge gameType={selected.gameType} label={selected.gameLabel} />
            <span className="admin-live"><CircleDot />实时同步 · {formatTime(syncedAt)}</span>
          </div>
        </header>

        {error && (
          <div className="form-error admin-error" role="alert">
            <span>{error}</span>
            <button type="button" className="text-action" onClick={() => void loadRoom(selected.roomId)}>重新加载</button>
          </div>
        )}

        <section className="glass-island admin-room-hero">
          <div className="admin-room-hero-top">
            <b>第 {selected.round} 轮 · {selected.phaseLabel}</b>
            <span className="admin-room-mode">{balanceLabel(selected.balanceMode)} · {selected.roomId}</span>
          </div>
          <p className="admin-room-rules">{selected.configSummary.join(' · ')}</p>
          <div className="admin-metrics">
            <Metric label="参战人数" value={`${selected.playerCount} / ${selected.maxPlayers}`} />
            <Metric label="在线人数" value={`${selected.onlineCount} / ${selected.memberCount}`} />
            {selected.gameType === 'push_stone' && <>
              <Metric label="本轮下注" value={number.format(selected.totalBet)} />
              <Metric label="下注人数" value={selected.bettorCount} />
              <Metric label="接注上限" value={number.format(selected.limit)} />
              <Metric label="账本模式" value={balanceLabel(selected.balanceMode)} />
            </>}
            {selected.gameType === 'zhajinhua' && <>
              <Metric label="当前底池" value={number.format(selected.zhajinhua.pot)} />
              <Metric label="基础闷注" value={number.format(selected.zhajinhua.currentUnit)} />
              <Metric label="下注轮数" value={`${selected.zhajinhua.bettingRound} / ${selected.zhajinhua.maxRounds ?? '不限'}`} />
              <Metric label="有喜喜钱" value={selected.config.bonusAmount > 0 ? `${number.format(selected.config.bonusAmount)} 豆` : '已关闭'} />
            </>}
            {selected.gameType === 'niuniu' && <>
              <Metric label="庄家倍率" value={multiplier(selected.niuniu.bankerMultiplier)} />
              <Metric label="底分" value={number.format(selected.config.baseScore)} />
              <Metric label="最高抢庄" value={`${selected.config.maxGrabMultiplier}×`} />
              <Metric label="特殊牌型" value={selected.config.enableSpecialHands ? '开启' : '关闭'} />
            </>}
          </div>
        </section>

        <div className="admin-debug-grid">
          {selected.gameType === 'push_stone' && <PushStoneHands room={selected} />}
          {selected.gameType === 'zhajinhua' && <ZhajinhuaDetail room={selected} />}
          {selected.gameType === 'niuniu' && <NiuniuDetail room={selected} />}
          <LedgerDetail room={selected} />
          <section className={`glass-island admin-block${selected.gameType === 'niuniu' ? '' : ' admin-block-wide'}`}>
            <header className="admin-block-head"><h3>玩家列表</h3><UsersRound /></header>
            <div className="admin-rows">
              {selected.players.map(player => (
                <div className="admin-row" key={player.userId}>
                  <i className={player.online ? 'online-dot' : 'online-dot offline'} />
                  <span><b>{player.username}</b><small>{roleLabel(player.role, selected.gameType)} · {player.userId}
                    {player.userId === selected.ownerId && ' · 房主'}
                    {player.ready && selected.status !== 'playing' && ' · 已准备'}
                  </small></span>
                  <strong>{player.balance === null ? '—' : number.format(player.balance)}</strong>
                </div>
              ))}
            </div>
          </section>

        </div>
        {deleteTarget && <DeleteRoomSheet target={deleteTarget} busy={deleteBusy} error={deleteError}
          onCancel={() => !deleteBusy && setDeleteTarget(null)} onConfirm={() => void submitDelete()} />}
      </section>
    )
  }

  const filteredRooms = filter === 'all' ? rooms : rooms.filter(room => room.gameType === filter)
  return (
    <section className="admin-content" aria-labelledby="rooms-title">
      <header className="section-head">
        <h2 id="rooms-title">房间调试</h2>
        <div className="admin-head-actions">
          <span className="beans-pill">{filteredRooms.length} 间</span>
          <button type="button" className="glass-circle" aria-label="刷新房间列表" disabled={loading} onClick={() => void loadRooms()}>
            <RefreshCw className={loading ? 'spinning' : ''} />
          </button>
        </div>
      </header>

      <div className="admin-game-filters" role="group" aria-label="按玩法筛选">
        {filters.map(gameType => (
          <button key={gameType} type="button" aria-pressed={gameType === filter} onClick={() => setFilter(gameType)}>
            {gameType === 'all' ? '全部' : gameLabels[gameType]}
          </button>
        ))}
      </div>

      {error && (
        <div className="form-error admin-error" role="alert">
          <span>{error}</span>
          <button type="button" className="text-action" onClick={() => void loadRooms()}>重新加载</button>
        </div>
      )}

      {loading && rooms.length === 0 ? (
        <div className="glass-island admin-empty"><RefreshCw className="spinning" /><span>正在载入房间…</span></div>
      ) : !error && filteredRooms.length === 0 ? (
        <div className="glass-island admin-empty"><UsersRound /><span>{filter === 'all' ? '暂无持久化房间' : `暂无${gameLabels[filter]}房间`}</span></div>
      ) : (
        <div className="admin-room-list">
          {filteredRooms.map(room => (
            <button type="button" className="glass-island admin-room-item" key={room.roomId} onClick={() => void loadRoom(room.roomId)}>
              <span className="admin-room-main">
                <span className="admin-room-name"><GameBadge gameType={room.gameType} label={room.gameLabel} /><b>{room.name}</b></span>
                <code>{room.roomId}</code>
                <span className="admin-room-rules">{room.configSummary.join(' · ')}</span>
              </span>
              <span className="admin-room-facts"><small>第 {room.round} 轮</small><b>{room.phaseLabel}</b></span>
              <span className="admin-room-facts"><small>参战</small><b>{room.playerCount} / {room.maxPlayers}</b></span>
              <span className="admin-room-facts"><small>账本模式</small><b>{balanceLabel(room.balanceMode)}</b></span>
              <ChevronRight className="admin-room-chevron" />
            </button>
          ))}
        </div>
      )}
      <p className="admin-sync-footnote">最近同步：{formatTime(syncedAt)}</p>
    </section>
  )
}

function GameBadge({ gameType, label }: { gameType: GameType; label: string }) {
  return <span className="admin-game-badge" data-game={gameType}>{label}</span>
}

function DeleteRoomSheet({ target, busy, error, onCancel, onConfirm }: {
  target: { roomId: string; name: string }; busy: boolean; error: string; onCancel: () => void; onConfirm: () => void
}) {
  return (
    <div className="sheet-scrim" role="presentation" onClick={onCancel}>
      <div className="bottom-sheet" role="alertdialog" aria-modal="true" aria-labelledby="delete-room-title" onClick={event => event.stopPropagation()}>
        <div className="sheet-grabber" />
        <header className="sheet-head">
          <h2 id="delete-room-title">删除对局</h2>
          <button type="button" className="glass-circle" aria-label="关闭" disabled={busy} onClick={onCancel}><X /></button>
        </header>
        <p className="admin-wipe-note">
          确认删除房间「<b>{target.name}</b>」（{target.roomId}）？房间、对局与流水记录将一并移除（不可恢复）。
        </p>
        {error && <div className="form-error" role="alert">{error}</div>}
        <button type="button" className="danger-capsule" disabled={busy} onClick={onConfirm}>
          {busy ? '正在删除…' : '确认删除'}
        </button>
        <button type="button" className="secondary-capsule" disabled={busy} onClick={onCancel}>取消</button>
      </div>
    </div>
  )
}

function Cards({ cards, fifthLabel }: { cards: AdminDebugCard[]; fifthLabel?: string }) {
  return (
    <div className="admin-card-row">
      {!cards.length && <em>尚未发牌</em>}
      {cards.map((card, index) => index === 4 && fifthLabel ? (
        <span className="admin-fifth-card" key={card.id}>
          <PlayingCard card={toCard(card)} compact />
          <small>{fifthLabel}</small>
        </span>
      ) : <PlayingCard card={toCard(card)} compact key={card.id} />)}
    </div>
  )
}

function PushStoneHands({ room }: { room: AdminPushStoneRoom }) {
  return (
    <>
      <section className="glass-island admin-block admin-block-wide">
        <header className="admin-block-head"><h3>实时手牌与锁定牌型</h3></header>
        <div className="admin-hand-grid">
          {positionOrder.map(position => room.hands[position]).filter(Boolean).map(hand => (
            <article className="admin-hand" key={hand.position}>
              <div className="admin-hand-title">
                <b>{hand.positionLabel}</b>
                <span className={hand.locked ? 'is-locked' : ''}>
                  {hand.locked ? `已锁定${hand.lockedByUserId ? ` · ${hand.lockedByUserId}` : ''}` : '未锁定'}
                </span>
              </div>
              <Cards cards={hand.cards} />
              {hand.combination && (
                <div className="admin-combination">
                  <span className="pair-pill"><b>头</b>{hand.combination.head.label}</span>
                  <span className="pair-pill"><b>尾</b>{hand.combination.tail.label}</span>
                </div>
              )}
            </article>
          ))}
        </div>
      </section>
      <section className="glass-island admin-block">
        <header className="admin-block-head"><h3>本轮下注</h3><span className="seat-badge">{room.bets.length}</span></header>
        <div className="admin-rows">
          {room.bets.length ? room.bets.map((bet, index) => (
            <div className="admin-row admin-row-amount" key={`${bet.userId}-${bet.gate}-${index}`}>
              <span><b>{bet.username}</b><small>{bet.gateLabel}{bet.settled ? ' · 已结算' : ''}</small></span>
              <strong>{bet.amount}</strong>
            </div>
          )) : <div className="admin-inline-empty">当前轮次暂无下注</div>}
        </div>
      </section>
    </>
  )
}

const zjhStatus = { active: '在局', folded: '已弃牌', compared_out: '比牌出局' }

function ZhajinhuaDetail({ room }: { room: AdminZhajinhuaRoom }) {
  const round = room.zhajinhua
  return (
    <>
      <section className="glass-island admin-block admin-block-wide">
        <header className="admin-block-head">
          <h3>参战手牌与牌型</h3>
          {!round.seats.length && <span className="admin-block-tag">待发牌</span>}
        </header>
        {round.seats.length ? <div className="admin-hand-grid">
          {round.seats.map(seat => (
            <article className="admin-hand" key={seat.userId}>
              <div className="admin-hand-title"><b>{playerName(room, seat.userId)}</b><span>{seat.hand.label}</span></div>
              <Cards cards={seat.cards} />
              <div className="admin-hand-facts">
                <span>{round.winnerIds.includes(seat.userId) ? '赢家' : zjhStatus[seat.status]}</span>
                <span>{seat.hasLooked ? '已看牌' : '闷牌'}</span>
                <span>{seat.firstRoundBlind === null ? '首轮状态待定' : seat.firstRoundBlind ? '首轮闷牌' : '首轮明牌'}</span>
                <span>已投 {seat.contribution} 豆</span>
                {round.turnPlayerId === seat.userId && <span>当前行动</span>}
              </div>
            </article>
          ))}
        </div> : <div className="admin-inline-empty">全员点击准备后自动发牌，此处实时透视真实手牌与喜钱</div>}
      </section>
      <section className="glass-island admin-block">
        <header className="admin-block-head"><h3>本局有喜</h3></header>
        {round.bonusDetails.length ? <div className="admin-rows">
          {round.bonusDetails.map(entry => (
            <div className="admin-row admin-row-amount" key={entry.userId}>
              <span><b>{playerName(room, entry.userId)}{round.bonusIds.includes(entry.userId) && ' · 有喜'}</b>
                <small>收 {entry.received} · 付 {entry.paid}</small></span>
              <SignedAmount value={entry.net} />
            </div>
          ))}
        </div> : <div className="admin-inline-empty">{room.config.bonusAmount > 0 ? '本局暂无喜钱，结算后在此显示' : '本房有喜已关闭'}</div>}
      </section>
    </>
  )
}

function NiuniuDetail({ room }: { room: AdminNiuniuRoom }) {
  return (
    <section className="glass-island admin-block admin-block-wide">
      <header className="admin-block-head">
        <h3>参战手牌与牛型</h3>
        {room.niuniu.visibilityNote && <span className="admin-block-tag">{room.niuniu.visibilityNote}</span>}
        {!room.niuniu.seats.length && <span className="admin-block-tag">待发牌</span>}
      </header>
      {room.niuniu.seats.length ? <div className="admin-hand-grid">
        {room.niuniu.seats.map(seat => (
          <article className="admin-hand" key={seat.userId}>
            <div className="admin-hand-title">
              <b>{playerName(room, seat.userId)}{seat.isBanker && ' · 庄家'}</b>
              <span>{seat.hand ? `${seat.hand.label} · ${multiplier(seat.hand.multiplier)}` : '—'}</span>
            </div>
            <Cards cards={seat.cards} fifthLabel={seat.fifthDealt ? '第 5 张' : '底牌'} />
            <div className="admin-hand-facts">
              <span>抢庄 {multiplier(seat.grabMultiplier)}</span>
              {seat.bankerCandidate && <span>定庄候选</span>}
              {!seat.isBanker && <span>下注 {multiplier(seat.betMultiplier)}</span>}
              <span>{seat.shown ? '已亮牌' : '未亮牌'}</span>
            </div>
          </article>
        ))}
      </div> : <div className="admin-inline-empty">全员点击准备后自动发牌，此处实时透视真实手牌与牛型</div>}
    </section>
  )
}

const transactionNames: Record<string, string> = {
  refill_principal: '补豆', bet_locked: '锁定下注', bet_return_and_win: '返还本金及赢豆',
  banker_loss: '庄家输豆', banker_win: '庄家赢豆', bet_return_draw: '和局返还本金',
}

function LedgerDetail({ room }: { room: AdminRoomDetail }) {
  const ledger = room.ledger
  const showPrincipal = room.balanceMode === 'room-v1' || room.balanceMode === 'room-v2'
  return (
    <section className="glass-island admin-block">
      <header className="admin-block-head">
        <h3>房间账本</h3>
        <span className={ledger.zeroSum ? 'admin-gain' : 'admin-loss'}>
          {ledger.zeroSum ? (ledger.escrow > 0 ? '零和（含待结算）' : '零和') : '账本失衡'}
        </span>
      </header>
      <p className="admin-ledger-summary">
        <span>累计盈亏 <SignedAmount value={ledger.netTotal} /></span>
        {ledger.escrow > 0 && <span>{room.gameType === 'zhajinhua' ? '在池' : '待结算下注'} {ledger.escrow}</span>}
        {ledger.roundNetTotal !== null && <span>本局净额 <SignedAmount value={ledger.roundNetTotal} /></span>}
      </p>
      {ledger.entries.length ? <div className="admin-rows">
        {ledger.entries.map(entry => (
          <div className="admin-row admin-row-amount" key={entry.userId}>
            <span>
              <b>{entry.name}</b>
              <small>
                {entry.roundNet !== null && <>本局 {signed(entry.roundNet)} · </>}
                {showPrincipal && entry.userId !== room.ownerId ? `余额 ${entry.balance} · 本金 ${entry.totalPrincipal} · 补豆 ${entry.refillCount} / 2` : `已记账 ${entry.roundsPlayed} 局`}
              </small>
            </span>
            <SignedAmount value={entry.net} />
          </div>
        ))}
      </div> : <div className="admin-inline-empty">暂无账本记录</div>}
      {room.gameType === 'push_stone' && room.ledger.transactions.length > 0 && (
        <details className="admin-transactions">
          <summary>本轮账本流水 · {room.ledger.transactions.length} 笔</summary>
          <div className="admin-rows">
            {room.ledger.transactions.map((entry, index) => (
              <div className="admin-row admin-row-amount" key={`${entry.userId}-${index}`}>
                <span><b>{playerName(room, entry.userId)}</b>
                  <small>{transactionNames[entry.type] ?? entry.type}{entry.gateLabel && ` · ${entry.gateLabel}`} · 余额 {entry.balanceAfter}</small></span>
                <SignedAmount value={entry.amount} />
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  )
}

function playerName(room: AdminRoomDetail, id: string) {
  return room.players.find(player => player.userId === id)?.username ?? id
}

function multiplier(value: number | null) {
  return value === null ? '—' : `${value}×`
}

function signed(value: number) {
  return value > 0 ? `+${value}` : String(value)
}

function SignedAmount({ value }: { value: number }) {
  return <strong className={value > 0 ? 'admin-gain' : value < 0 ? 'admin-loss' : ''}>{signed(value)}</strong>
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return <span><small>{label}</small><b>{value}</b></span>
}

function roleLabel(role: string, gameType: GameType) {
  if (role === 'banker') return '庄家'
  if (role === 'spectator') return '旁观'
  if (gameType === 'push_stone') return '闲家'
  return gameType === 'zhajinhua' ? '参战' : '玩家'
}

function formatTime(value: number) {
  if (!value) return '尚未同步'
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value))
}
