import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  Binoculars, CircleDollarSign, Crown, DoorOpen, LoaderCircle, LogOut, Plus, RefreshCw,
  Sparkles, Users, X, Pencil,
} from 'lucide-react'
import { api } from '../services/api'
import type { AuthUser, RoomListItem, RoomResultSummary, RoomRole } from '../types'

interface Props {
  user: AuthUser
  onEnter: (room: RoomListItem, role: RoomRole, state?: import('../types').GameState) => void
  onRename: (name: string) => Promise<void>
  onLogout: () => void
  toast: (message: string) => void
}

const statusLabels: Record<RoomListItem['status'], string> = { open: '开放入席', playing: '对局中', finished: '已结束' }

export function LobbyScreen({ user, onEnter, onRename, onLogout, toast }: Props) {
  const [rooms, setRooms] = useState<RoomListItem[]>([])
  const [renameOpen, setRenameOpen] = useState(false)
  const [newName, setNewName] = useState(user.name)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [roomName, setRoomName] = useState(`${user.name}的牌桌`)
  const [busy, setBusy] = useState('')
  const roomRequestRef = useRef<Promise<void> | null>(null)
  const mountedRef = useRef(true)

  const loadRooms = useCallback((background = false) => {
    if (roomRequestRef.current) return roomRequestRef.current
    if (background && mountedRef.current) setRefreshing(true)
    const task = api.rooms()
      .then(nextRooms => {
        if (mountedRef.current) setRooms(nextRooms)
      })
      .catch(reason => {
        if (mountedRef.current) toast(reason instanceof Error ? reason.message : '大厅载入失败')
      })
      .finally(() => {
        if (mountedRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
        if (roomRequestRef.current === task) roomRequestRef.current = null
      })
    roomRequestRef.current = task
    return task
  }, [toast])

  useEffect(() => {
    mountedRef.current = true
    let timer: number | null = null
    let active = true
    let scheduleGeneration = 0

    const schedule = (generation: number, delay: number) => {
      if (!active || generation !== scheduleGeneration) return
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => void poll(generation, true), delay)
    }
    const poll = async (generation: number, background: boolean) => {
      timer = null
      await loadRooms(background)
      if (active && generation === scheduleGeneration) {
        schedule(generation, document.hidden ? 30000 : 8000)
      }
    }
    const onVisibilityChange = () => {
      scheduleGeneration += 1
      if (timer !== null) window.clearTimeout(timer)
      timer = null
      const generation = scheduleGeneration
      if (document.hidden) schedule(generation, 30000)
      else void poll(generation, true)
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    void poll(scheduleGeneration, false)
    return () => {
      active = false
      mountedRef.current = false
      scheduleGeneration += 1
      if (timer !== null) window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [loadRooms])

  const liveRooms = useMemo(() => rooms.filter(room => room.status !== 'finished'), [rooms])
  const finishedRooms = useMemo(() => rooms.filter(room => room.status === 'finished'), [rooms])

  async function createRoom(event: FormEvent) {
    event.preventDefault()
    const name = roomName.trim()
    if (!name || busy) return
    setBusy('create')
    try {
      const result = await api.createRoom(name)
      if (!mountedRef.current) return
      setCreateOpen(false)
      onEnter(result.room, 'player', result.state)
    } catch (reason) {
      if (mountedRef.current) toast(reason instanceof Error ? reason.message : '创建房间失败')
    } finally {
      if (mountedRef.current) setBusy('')
    }
  }

  async function renameAccount(event: FormEvent) {
    event.preventDefault()
    const name = newName.trim()
    if (!name || busy) return
    setBusy('rename')
    try {
      await onRename(name)
      if (!mountedRef.current) return
      setRenameOpen(false)
      setRoomName(current => current === `${user.name}的牌桌` ? `${name}的牌桌` : current)
    } catch (reason) {
      if (mountedRef.current) toast(reason instanceof Error ? reason.message : '修改名称失败')
    } finally {
      if (mountedRef.current) setBusy('')
    }
  }

  async function join(room: RoomListItem, role: RoomRole) {
    setBusy(`${room.id}-${role}`)
    try {
      const result = await api.joinRoom(room, role)
      if (mountedRef.current) onEnter(result.room, role, result.state)
    } catch (reason) {
      if (mountedRef.current) toast(reason instanceof Error ? reason.message : '进入房间失败')
    } finally {
      if (mountedRef.current) setBusy('')
    }
  }

  return (
    <main className="lobby-screen">
      <header className="lobby-topbar">
        <div className="wordmark"><span className="small-seal">十</span><div><b>推大十</b><small>线上好友大厅</small></div></div>
        <div className="lobby-user"><span><CircleDollarSign size={17} />{user.beans.toLocaleString()} 豆</span><b>{user.name}</b><button onClick={() => { setNewName(user.name); setRenameOpen(true) }}><Pencil size={15} />改名</button><button onClick={onLogout}><LogOut size={16} />退出</button></div>
      </header>

      <section className="lobby-hero">
        <div><span className="panel-kicker">OPEN ROOMS</span><h1>挑一桌好友，<br />坐下慢慢玩。</h1><p>开放房间对所有已登录用户可见。你可以参与下注，也可以安静旁观。</p></div>
        <div className="hero-fan" aria-hidden="true"><span /><span><i /></span><span /></div>
        <button className="create-room-btn" onClick={() => setCreateOpen(true)}><Plus /><span><b>创建房间</b><small>创建者自动成为庄家</small></span></button>
      </section>

      <section className="lobby-content">
        <header className="section-heading"><div><span>ROOM LIST</span><h2>开放房间</h2></div><button className="refresh-btn" disabled={refreshing} onClick={() => void loadRooms(true)}><RefreshCw className={refreshing ? 'spinning' : ''} />刷新</button></header>
        {loading ? <div className="lobby-empty"><LoaderCircle className="spinning" /><b>正在查看开放牌桌…</b></div> : liveRooms.length === 0 ? <div className="lobby-empty"><Sparkles /><b>大厅暂时很安静</b><span>创建第一间房，朋友们会在这里看到它。</span><button className="primary-btn" onClick={() => setCreateOpen(true)}>创建房间</button></div> : <div className="room-grid">{liveRooms.map(room => <article className="room-card" key={room.id}>
          <header><span className={`room-status ${room.status}`}>{statusLabels[room.status]}</span><small>第 {room.round} 局</small></header>
          <h3>{room.name}</h3>
          <div className="host-line"><span>{room.host.name.slice(-1)}</span><div><small>房主 · 庄家</small><b><Crown size={14} />{room.host.name}</b></div></div>
          <div className="room-counts"><span><Users />参与 {room.playerCount}/{room.maxUsers}</span><span><Binoculars />旁观 {room.spectatorCount}</span></div>
          <footer><button disabled={Boolean(busy) || room.status === 'finished' || room.playerCount >= room.maxUsers} className="primary-btn" onClick={() => void join(room, 'player')}>参与下注</button><button disabled={Boolean(busy) || room.status === 'finished'} className="ghost-btn" onClick={() => void join(room, 'spectator')}>旁观</button></footer>
        </article>)}</div>}

        {finishedRooms.length > 0 && <section className="finished-section"><header><div><span>RECENT RESULTS</span><h2>最近结束</h2></div><small>已结束房间不再开放加入</small></header><div className="finished-list">{finishedRooms.slice(0, 8).map(room => <button key={room.id} disabled><span><b>{room.name}</b><small>{room.host.name} · 共 {room.round} 局</small></span><em>已结束</em></button>)}</div></section>}
      </section>

      {renameOpen && <div className="modal-backdrop"><form className="create-room-modal" onSubmit={renameAccount}><button type="button" className="modal-close" aria-label="关闭" onClick={() => setRenameOpen(false)}><X /></button><span className="panel-kicker">ACCOUNT NAME</span><h2>修改账号名称</h2><p>新名称会同步显示到大厅、牌桌、下注记录和对局统计中。</p><label>账号名称<input autoFocus value={newName} onChange={event => setNewName(event.target.value)} minLength={2} maxLength={20} pattern="[\u3400-\u9FFFA-Za-z0-9_-]{2,20}" title="请输入 2–20 位中文、字母、数字、下划线或短横线" required /></label><div className="modal-actions"><button type="button" className="ghost-btn" onClick={() => setRenameOpen(false)}>取消</button><button className="primary-btn" disabled={busy === 'rename'}>{busy === 'rename' ? '正在保存…' : '保存新名称'}</button></div></form></div>}

      {createOpen && <div className="modal-backdrop"><form className="create-room-modal" onSubmit={createRoom}><button type="button" className="modal-close" aria-label="关闭" onClick={() => setCreateOpen(false)}><X /></button><span className="panel-kicker">NEW ROOM</span><h2>创建线上房间</h2><p>房间创建后立即出现在大厅，你将作为房主庄家管理本桌。</p><label>房间名称<input autoFocus maxLength={20} value={roomName} onChange={event => setRoomName(event.target.value)} placeholder="例如：周末好友局" required /></label><div className="room-rule"><DoorOpen /><span><b>最多 20 人</b><small>参与者和旁观者列表均可滚动查看</small></span></div><div className="modal-actions"><button type="button" className="ghost-btn" onClick={() => setCreateOpen(false)}>取消</button><button className="primary-btn" disabled={busy === 'create'}>{busy === 'create' ? '正在创建…' : '创建并入桌'}</button></div></form></div>}

    </main>
  )
}

export function ResultSummary({ summary, onClose }: { summary: RoomResultSummary; onClose: () => void }) {
  const sorted = [...summary.entries].sort((a, b) => b.net - a.net)
  return (
    <div className="modal-backdrop result-backdrop">
      <section className="result-modal" role="dialog" aria-modal="true" aria-labelledby="result-title">
        <button className="modal-close" onClick={onClose} aria-label="关闭统计"><X /></button>
        <header className="result-heading">
          <span className="panel-kicker">FINAL RESULT</span>
          <h2 id="result-title">{summary.roomName}</h2>
          <p>房间已结束 · 共 {summary.rounds} 局 · 以下为每位用户的累计输赢</p>
        </header>
        <div className="result-table" role="table" aria-label="全员最终输赢">
          <header role="row">
            <span role="columnheader">用户</span>
            <span className="result-desktop-column" role="columnheader">累计本金</span>
            <span className="result-desktop-column" role="columnheader">最终余额</span>
            <span className="result-desktop-column" role="columnheader">补领</span>
            <span role="columnheader">净输赢</span>
          </header>
          <div className="result-table-body" role="rowgroup">
            {sorted.map((entry, index) => (
              <div className="result-row" role="row" key={entry.userId}>
                <span className="result-player" role="cell">
                  <i>{index + 1}</i>
                  <span className="result-player-copy">
                    <b>{entry.userName}</b>
                    <small>{entry.role === 'spectator' ? '旁观' : '参与者'} · 参与 {entry.roundsPlayed} 局</small>
                  </span>
                </span>
                <span className="result-desktop-column" role="cell">{entry.totalPrincipal.toLocaleString()} 豆</span>
                <span className="result-desktop-column" role="cell">{entry.finalBalance.toLocaleString()} 豆</span>
                <span className="result-desktop-column" role="cell">{entry.refillCount} 次</span>
                <span className="result-net" role="cell">
                  <strong className={entry.net > 0 ? 'positive' : entry.net < 0 ? 'negative' : ''}>
                    {entry.net > 0 ? '+' : ''}{entry.net.toLocaleString()} <small>豆</small>
                  </strong>
                  <small className="result-mobile-details">本金 {entry.totalPrincipal.toLocaleString()} · 余额 {entry.finalBalance.toLocaleString()} · 补领 {entry.refillCount} 次</small>
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="result-actions">
          <footer><span>全桌统计校验</span><b>{summary.totalNet > 0 ? '+' : ''}{summary.totalNet.toLocaleString()} 豆</b></footer>
          <button className="primary-btn close-result" onClick={onClose}>返回大厅</button>
        </div>
      </section>
    </div>
  )
}
