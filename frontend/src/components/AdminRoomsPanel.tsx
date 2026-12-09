import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, CircleDot, RefreshCw, UsersRound } from 'lucide-react'
import { AdminRequestError, adminApi } from '../services/adminApi'
import type { AdminDebugCard, AdminRoomDetail, AdminRoomListItem, Suit } from '../types'
import { PlayingCard } from './PlayingCard'

const positionOrder = ['banker', 'tian', 'chu', 'mo']
const suits: Suit[] = ['spade', 'heart', 'club', 'diamond']

function toCard(card: AdminDebugCard) {
  return { id: card.id, rank: card.rank, suit: suits.includes(card.suit as Suit) ? (card.suit as Suit) : 'spade' }
}

interface Props {
  onUnauthorized: () => void
}

export function AdminRoomsPanel({ onUnauthorized }: Props) {
  const [rooms, setRooms] = useState<AdminRoomListItem[]>([])
  const [selected, setSelected] = useState<AdminRoomDetail | null>(null)
  const [syncedAt, setSyncedAt] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const roomRequestRef = useRef(0)

  const handleError = useCallback((reason: unknown, fallback: string) => {
    setError(reason instanceof Error ? reason.message : fallback)
    if (reason instanceof AdminRequestError && reason.status === 401) onUnauthorized()
  }, [onUnauthorized])

  const loadRooms = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    setError('')
    try {
      const result = await adminApi.rooms()
      setRooms(result.rooms)
      setSyncedAt(result.syncedAt)
    } catch (reason) {
      handleError(reason, '房间列表加载失败')
    } finally {
      if (!quiet) setLoading(false)
    }
  }, [handleError])

  const loadRoom = useCallback(async (roomId: string, quiet = false) => {
    const requestId = roomRequestRef.current + 1
    roomRequestRef.current = requestId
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
      if (!quiet && requestId === roomRequestRef.current) setLoading(false)
    }
  }, [handleError])

  useEffect(() => {
    void loadRooms(true)
  }, [loadRooms])

  useEffect(() => {
    if (!selected) return
    const roomId = selected.roomId
    const timer = window.setInterval(() => void loadRoom(roomId, true), 2000)
    return () => window.clearInterval(timer)
  }, [selected?.roomId, loadRoom])

  if (selected) {
    return (
      <section className="admin-content" aria-labelledby="room-debug-title">
        <header className="section-head">
          <div className="admin-head-actions">
            <button type="button" className="glass-circle" aria-label="返回房间列表" onClick={() => setSelected(null)}><ArrowLeft /></button>
            <h2 id="room-debug-title">{selected.name}</h2>
          </div>
          <div className="admin-head-actions">
            <span className="admin-live"><CircleDot />只读同步 · {formatTime(syncedAt)}</span>
            <button type="button" className="glass-circle" aria-label="立即同步" disabled={loading} onClick={() => void loadRoom(selected.roomId)}>
              <RefreshCw className={loading ? 'spinning' : ''} />
            </button>
          </div>
        </header>

        {error && (
          <div className="form-error admin-error" role="alert">
            <span>{error}</span>
            <button type="button" className="text-action" onClick={() => void loadRoom(selected.roomId)}>重新加载</button>
          </div>
        )}

        <section className="glass-island admin-room-hero">
          <div className="admin-room-hero-copy">
            <b>第 {selected.round} 轮 · {selected.phaseLabel}</b>
            <code>{selected.roomId}</code>
          </div>
          <div className="admin-metrics">
            <Metric label="在线" value={`${selected.onlineCount} / ${selected.memberCount}`} />
            <Metric label="下注" value={selected.totalBet} />
            <Metric label="状态" value={selected.status === 'playing' ? '运行中' : selected.phaseLabel} />
          </div>
        </section>

        <div className="admin-debug-grid">
          <section className="glass-island admin-block admin-block-wide">
            <header className="admin-block-head"><h3>实时手牌与锁定牌型</h3></header>
            <div className="admin-hand-grid">
              {positionOrder.map(position => selected.hands[position]).filter(Boolean).map(hand => (
                <article className="admin-hand" key={hand.position}>
                  <div className="admin-hand-title">
                    <b>{hand.positionLabel}</b>
                    <span className={hand.locked ? 'is-locked' : ''}>
                      {hand.locked ? `已锁定${hand.lockedByUserId ? ` · ${hand.lockedByUserId}` : ''}` : '未锁定'}
                    </span>
                  </div>
                  <div className="admin-card-row">
                    {hand.cards.length
                      ? hand.cards.map(card => <PlayingCard card={toCard(card)} compact key={card.id} />)
                      : <em>尚未发牌</em>}
                  </div>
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
            <header className="admin-block-head"><h3>玩家列表</h3><UsersRound /></header>
            <div className="admin-rows">
              {selected.players.map(player => (
                <div className="admin-row" key={player.userId}>
                  <i className={player.online ? 'online-dot' : 'online-dot offline'} />
                  <span><b>{player.username}</b><small>{roleLabel(player.role)} · {player.userId}</small></span>
                  <strong>{player.balance === null ? '—' : player.balance}</strong>
                </div>
              ))}
            </div>
          </section>

          <section className="glass-island admin-block">
            <header className="admin-block-head"><h3>本轮下注</h3><span className="seat-badge">{selected.bets.length}</span></header>
            <div className="admin-rows">
              {selected.bets.length ? selected.bets.map((bet, index) => (
                <div className="admin-row" key={`${bet.userId}-${bet.gate}-${index}`}>
                  <span><b>{bet.username}</b><small>{bet.gateLabel}{bet.settled ? ' · 已结算' : ''}</small></span>
                  <strong>{bet.amount}</strong>
                </div>
              )) : <div className="admin-inline-empty">当前轮次暂无下注</div>}
            </div>
          </section>
        </div>
      </section>
    )
  }

  return (
    <section className="admin-content" aria-labelledby="rooms-title">
      <header className="section-head">
        <h2 id="rooms-title">房间调试</h2>
        <div className="admin-head-actions">
          <span className="beans-pill">{rooms.length} 间</span>
          <button type="button" className="glass-circle" aria-label="刷新房间列表" disabled={loading} onClick={() => void loadRooms()}>
            <RefreshCw className={loading ? 'spinning' : ''} />
          </button>
        </div>
      </header>

      {error && (
        <div className="form-error admin-error" role="alert">
          <span>{error}</span>
          <button type="button" className="text-action" onClick={() => void loadRooms()}>重新加载</button>
        </div>
      )}

      {loading && rooms.length === 0 ? (
        <div className="glass-island admin-empty"><RefreshCw className="spinning" /><span>正在载入房间…</span></div>
      ) : !error && rooms.length === 0 ? (
        <div className="glass-island admin-empty"><UsersRound /><span>暂无持久化房间</span></div>
      ) : (
        <div className="admin-room-list">
          {rooms.map(room => (
            <button type="button" className="glass-island admin-room-item" key={room.roomId} onClick={() => void loadRoom(room.roomId)}>
              <span className={`room-status ${room.status === 'playing' ? 'playing' : ''}`}>{room.phaseLabel}</span>
              <span className="admin-room-main"><b>{room.name}</b><code>{room.roomId}</code></span>
              <span className="admin-room-facts"><small>轮次</small><b>第 {room.round} 轮</b></span>
              <span className="admin-room-facts"><small>在线</small><b>{room.onlineCount} / {room.memberCount}</b></span>
              <span className="admin-room-facts"><small>本轮下注</small><b>{room.totalBet}</b></span>
              <ChevronRight className="admin-room-chevron" />
            </button>
          ))}
        </div>
      )}
      <p className="admin-sync-footnote">最近同步：{formatTime(syncedAt)}</p>
    </section>
  )
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return <span><small>{label}</small><b>{value}</b></span>
}

function roleLabel(role: string) {
  return role === 'banker' ? '庄家' : role === 'spectator' ? '旁观' : '闲家'
}

function formatTime(value: number) {
  if (!value) return '尚未同步'
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value))
}
