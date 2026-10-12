import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Bug, CircleDot, Eye, RefreshCw, UsersRound } from 'lucide-react'
import { AdminRequestError, adminApi } from '../services/adminApi'
import type { AdminDebugCard, AdminRoomDetail, AdminRoomListItem } from '../types'

const positionOrder = ['banker', 'tian', 'chu', 'mo']
const suitSymbols: Record<string, string> = { spade: '♠', heart: '♥', club: '♣', diamond: '♦' }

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
      <section className="admin-debug-layout" aria-labelledby="room-debug-title">
        <div className="admin-debug-toolbar">
          <button className="ghost-btn" type="button" onClick={() => setSelected(null)}><ArrowLeft size={16} />返回房间列表</button>
          <span className="admin-live-indicator"><CircleDot size={14} />只读同步 · {formatTime(syncedAt)}</span>
          <button className="ghost-btn" type="button" onClick={() => void loadRoom(selected.roomId)} disabled={loading}><RefreshCw size={16} className={loading ? 'spinning' : ''} />立即同步</button>
        </div>

        {error && <div className="admin-error" role="alert">{error}<button type="button" onClick={() => void loadRoom(selected.roomId)}>重新加载</button></div>}

        <div className="admin-room-hero">
          <div><span>ROOM DEBUG VIEW</span><h2 id="room-debug-title">{selected.name}</h2><p><code>{selected.roomId}</code> · 第 {selected.round} 轮 · {selected.phaseLabel}</p></div>
          <div className="admin-debug-metrics"><Metric label="在线" value={selected.onlineCount} /><Metric label="下注" value={selected.totalBet} /><Metric label="状态" value={selected.status === 'playing' ? '运行中' : selected.phaseLabel} /></div>
        </div>

        <div className="admin-debug-note"><Bug size={17} /><span>开发调试只读视图：读取私有手牌与锁定牌型不会加入房间成员、刷新玩家在线状态或修改牌局。每次查看仅写入独立后台审计日志。</span></div>

        <div className="admin-debug-grid">
          <section className="admin-debug-card admin-debug-card-wide">
            <header><div><span>PRIVATE HANDS</span><h3>实时手牌与锁定牌型</h3></div><Eye size={20} /></header>
            <div className="admin-hand-grid">
              {positionOrder.map(position => selected.hands[position]).filter(Boolean).map(hand => (
                <article className="admin-hand" key={hand.position}>
                  <div className="admin-hand-title"><b>{hand.positionLabel}</b><span className={hand.locked ? 'is-locked' : ''}>{hand.locked ? `已锁定${hand.lockedByUserId ? ` · 用户 ${hand.lockedByUserId}` : ''}` : '未锁定'}</span></div>
                  <div className="admin-card-row">{hand.cards.length ? hand.cards.map(card => <DebugCard card={card} key={card.id} />) : <em>尚未发牌</em>}</div>
                  {hand.combination && <div className="admin-combination"><span>头：{hand.combination.head.label}</span><span>尾：{hand.combination.tail.label}</span></div>}
                </article>
              ))}
            </div>
          </section>

          <section className="admin-debug-card">
            <header><div><span>PLAYERS</span><h3>玩家列表</h3></div><UsersRound size={20} /></header>
            <div className="admin-player-list">
              {selected.players.map(player => <div className="admin-player-row" key={player.userId}><i className={player.online ? 'online' : ''} /><span><b>{player.username}</b><small>{roleLabel(player.role)} · ID {player.userId}</small></span><strong>{player.balance === null ? '—' : player.balance}</strong></div>)}
            </div>
          </section>

          <section className="admin-debug-card">
            <header><div><span>BETS</span><h3>本轮下注</h3></div><span className="admin-card-count">{selected.bets.length}</span></header>
            <div className="admin-bet-list">
              {selected.bets.length ? selected.bets.map((bet, index) => <div className="admin-bet-row" key={`${bet.userId}-${bet.gate}-${index}`}><span><b>{bet.username}</b><small>{bet.gateLabel}{bet.settled ? ' · 已结算' : ''}</small></span><strong>{bet.amount}</strong></div>) : <div className="admin-inline-empty">当前轮次暂无下注</div>}
            </div>
          </section>
        </div>
      </section>
    )
  }

  return (
    <section className="admin-content" aria-labelledby="rooms-title">
      <div className="admin-summary">
        <div><span>ACTIVE GAME ROOMS</span><h2 id="rooms-title">房间调试</h2><p>列出当前持久化房间。进入详情后每 2 秒只读同步轮次、玩家、下注、私有手牌与锁定牌型。</p></div>
        <div className="admin-summary-actions"><span className="admin-count"><b>{rooms.length}</b><small>全部房间</small></span><button className="ghost-btn" type="button" onClick={() => void loadRooms()} disabled={loading}><RefreshCw size={16} className={loading ? 'spinning' : ''} />{loading ? '刷新中…' : '刷新房间'}</button></div>
      </div>

      {error && <div className="admin-error" role="alert">{error}<button type="button" onClick={() => void loadRooms()}>重新加载</button></div>}

      <div className="admin-room-list">
        {rooms.map(room => (
          <button className="admin-room-item" type="button" key={room.roomId} onClick={() => void loadRoom(room.roomId)}>
            <span className={`admin-room-status ${room.status}`}><i />{room.phaseLabel}</span>
            <span className="admin-room-main"><b>{room.name}</b><code>{room.roomId}</code></span>
            <span className="admin-room-facts"><small>轮次</small><b>第 {room.round} 轮</b></span>
            <span className="admin-room-facts"><small>在线</small><b>{room.onlineCount} / {room.memberCount}</b></span>
            <span className="admin-room-facts"><small>本轮下注</small><b>{room.totalBet}</b></span>
            <Eye size={18} />
          </button>
        ))}
        {!loading && rooms.length === 0 && <div className="admin-empty"><UsersRound size={28} /><b>暂无持久化房间</b><span>创建房间后会显示在这里。</span></div>}
        {loading && rooms.length === 0 && <div className="admin-empty"><RefreshCw className="spinning" size={25} /><b>正在载入房间…</b></div>}
      </div>
      <p className="admin-sync-footnote">最近同步：{formatTime(syncedAt)}</p>
    </section>
  )
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return <span><small>{label}</small><b>{value}</b></span>
}

function DebugCard({ card }: { card: AdminDebugCard }) {
  const red = card.suit === 'heart' || card.suit === 'diamond'
  return <span className={`admin-playing-card ${red ? 'red' : ''}`}><b>{card.rank}</b><small>{suitSymbols[card.suit] ?? card.suit}</small></span>
}

function roleLabel(role: string) {
  return role === 'banker' ? '庄家' : role === 'spectator' ? '旁观' : '闲家'
}

function formatTime(value: number) {
  if (!value) return '尚未同步'
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value))
}
