import { unlockChipAudio } from '../lib/chipAudio'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { LoaderCircle, Plus, RefreshCw, UserRound, X } from 'lucide-react'
import { api, ApiError, ROOM_CLOSED_MESSAGE } from '../services/api'
import { createRequestId } from '../services/socket'
import type { AuthUser, GameState, GameType, RoomListItem, RoomResultSummary, RoomRole } from '../types'
import { gameLabels, gameTypes, roomRuleSummary } from '../lib/gameModes'
import { GameDialog } from './GameDialog'
import { MusicToggle } from './MusicControl'
import { readRoomSettings, RoomRuleFields } from './RoomRuleFields'
import { ThemeToggle, type Theme } from './ThemeToggle'

interface Props {
  user: AuthUser
  onEnter: (room: RoomListItem, role: RoomRole, state?: GameState) => void
  onRename: (name: string) => Promise<void>
  onLogout: () => void
  toast: (message: string) => void
  theme: Theme
  onToggleTheme: () => void
}

const statusLabels: Record<RoomListItem['status'], string> = { open: '开放入席', playing: '对局中', finished: '已结束' }

export function LobbyScreen({ user, onEnter, onRename, onLogout, toast, theme, onToggleTheme }: Props) {
  const [rooms, setRooms] = useState<RoomListItem[]>([])
  const [accountOpen, setAccountOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [newName, setNewName] = useState(user.name)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [createError, setCreateError] = useState('')
  const [dissolveTarget, setDissolveTarget] = useState<{ room: RoomListItem; requestId: string } | null>(null)
  const [dissolveError, setDissolveError] = useState('')
  const [gameType, setGameType] = useState<GameType>('push_stone')
  const [filter, setFilter] = useState<GameType | 'all'>('all')
  const [roomName, setRoomName] = useState(`${user.name}的牌桌`)
  const [busy, setBusy] = useState('')
  const roomRequestRef = useRef<Promise<void> | null>(null)
  const mountedRef = useRef(true)

  const loadRooms = useCallback((background = false) => {
    if (roomRequestRef.current) return roomRequestRef.current
    if (background && mountedRef.current) setRefreshing(true)
    const task = api.rooms()
      .then(nextRooms => {
        if (mountedRef.current && roomRequestRef.current === task) setRooms(nextRooms)
      })
      .catch(reason => {
        if (mountedRef.current && roomRequestRef.current === task) toast(reason instanceof Error ? reason.message : '大厅载入失败')
      })
      .finally(() => {
        if (roomRequestRef.current !== task) return
        roomRequestRef.current = null
        if (mountedRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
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

  const liveRooms = useMemo(() => rooms.filter(room => room.status !== 'finished' && (filter === 'all' || room.gameType === filter)), [rooms, filter])
  const finishedRooms = useMemo(() => rooms.filter(room => room.status === 'finished'), [rooms])

  async function createRoom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = roomName.trim()
    if (!name || busy) return
    const settings = readRoomSettings(gameType, event.currentTarget)
    setCreateError('')
    unlockChipAudio()
    setBusy('create')
    try {
      const result = await api.createRoom(name, settings)
      if (!mountedRef.current) return
      setCreateOpen(false)
      onEnter(result.room, result.role, result.state)
    } catch (reason) {
      if (mountedRef.current) setCreateError(reason instanceof Error ? reason.message : '创建房间失败')
    } finally {
      if (mountedRef.current) setBusy('')
    }
  }

  function closeAccount() {
    setAccountOpen(false)
    setRenaming(false)
  }

  async function renameAccount(event: FormEvent) {
    event.preventDefault()
    const name = newName.trim()
    if (!name || busy) return
    setBusy('rename')
    try {
      await onRename(name)
      if (!mountedRef.current) return
      closeAccount()
      setRoomName(current => (current === `${user.name}的牌桌` ? `${name}的牌桌` : current))
    } catch (reason) {
      if (mountedRef.current) toast(reason instanceof Error ? reason.message : '修改名称失败')
    } finally {
      if (mountedRef.current) setBusy('')
    }
  }

  async function join(room: RoomListItem, role: RoomRole) {
    unlockChipAudio()
    setBusy(`${room.id}-${role}`)
    try {
      const result = await api.joinRoom(room, role)
      if (mountedRef.current) onEnter(result.room, result.role, result.state)
    } catch (reason) {
      if (mountedRef.current) toast(reason instanceof ApiError && reason.status === 404 ? ROOM_CLOSED_MESSAGE
        : reason instanceof Error ? reason.message : '进入房间失败')
    } finally {
      if (mountedRef.current) setBusy('')
    }
  }

  async function dissolveRoom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!dissolveTarget || busy) return
    const { room, requestId } = dissolveTarget
    setDissolveError('')
    setBusy('dissolve')
    try {
      await api.dissolveRoom(room.id, requestId)
      if (!mountedRef.current) return
      setDissolveTarget(null)
      setRooms(current => current.filter(entry => entry.id !== room.id))
      // An earlier poll might still return a snapshot with the closed room.
      roomRequestRef.current = null
      toast('房间已解散')
      void loadRooms(true)
    } catch (reason) {
      if (mountedRef.current) setDissolveError(reason instanceof Error ? reason.message : '解散房间失败')
    } finally {
      if (mountedRef.current) setBusy('')
    }
  }

  return (
    <main className="lobby-screen">
      <header className="lobby-topbar">
        <div className="lobby-title">
          <h1>星空娱乐</h1>
          <small>好友大厅</small>
        </div>
        <div className="top-actions">
          <span className="beans-pill">{user.beans.toLocaleString()} 豆</span>
          <MusicToggle />
          <ThemeToggle theme={theme} onToggle={onToggleTheme} />
          <button
            type="button"
            className="glass-circle"
            aria-label="账号"
            onClick={() => { setNewName(user.name); setAccountOpen(true) }}
          >
            <UserRound />
          </button>
        </div>
      </header>

      <div className="lobby-body">
        <section className="glass-island create-island">
          <button type="button" className="primary-capsule" onClick={() => { setGameType('push_stone'); setCreateError(''); setCreateOpen(true) }}>
            <Plus />
            创建房间
          </button>
        </section>

        <section className="room-section">
          <header className="section-head">
            <h2>开放房间</h2>
            <button
              type="button"
              className="glass-circle"
              aria-label="刷新房间列表"
              disabled={refreshing}
              onClick={() => void loadRooms(true)}
            >
              <RefreshCw className={refreshing ? 'spinning' : ''} />
            </button>
          </header>

          <div className="room-filters" role="group" aria-label="筛选房间玩法">
            <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>全部</button>
            {gameTypes.map(type => (
              <button type="button" key={type} aria-pressed={filter === type} onClick={() => setFilter(type)}>{gameLabels[type]}</button>
            ))}
          </div>

          {loading ? (
            <div className="glass-island lobby-empty"><LoaderCircle className="spinning" /></div>
          ) : liveRooms.length === 0 ? (
            <div className="glass-island lobby-empty"><span>{filter === 'all' ? '暂无房间' : `暂无${gameLabels[filter]}房间`}</span></div>
          ) : (
            <div className="room-list">
              {liveRooms.map(room => (
                <article className="glass-island room-card" key={room.id}>
                  <header>
                    <div className="room-card-badges">
                      <span className="room-mode">{gameLabels[room.gameType]}</span>
                      <span className={`room-status ${room.status}`}>{statusLabels[room.status]}</span>
                    </div>
                    <small>第 {room.round} 局</small>
                  </header>
                  <h3>{room.name}</h3>
                  <p className="room-meta">
                    {room.gameType === 'push_stone' ? '庄家' : '房主'} · {room.host.name} · 参战 {room.playerCount}/{room.maxPlayers} · 旁观 {room.spectatorCount}
                  </p>
                  <p className="room-rule-summary">{roomRuleSummary(room).join(' · ')}</p>
                  <footer>
                    <button
                      type="button"
                      className="primary-capsule"
                      disabled={Boolean(busy) || (!room.joined && (room.canJoin === false || room.playerCount >= room.maxPlayers))}
                      onClick={() => void join(room, 'player')}
                    >
                      {room.gameType === 'push_stone' ? '参与下注' : '进入牌桌'}
                    </button>
                    <button
                      type="button"
                      className="secondary-capsule"
                      disabled={Boolean(busy) || (!room.joined && room.canSpectate === false)}
                      onClick={() => void join(room, 'spectator')}
                    >
                      旁观
                    </button>
                    {String(room.ownerId) === String(user.id) && (
                      <button
                        type="button"
                        className="secondary-capsule room-dissolve"
                        disabled={Boolean(busy)}
                        onClick={() => {
                          setDissolveError('')
                          setDissolveTarget({ room, requestId: createRequestId() })
                        }}
                      >
                        解散房间
                      </button>
                    )}
                  </footer>
                </article>
              ))}
            </div>
          )}
        </section>

        {finishedRooms.length > 0 && (
          <section className="room-section">
            <header className="section-head">
              <h2>最近结束</h2>
            </header>
            <div className="glass-island finished-list">
              {finishedRooms.slice(0, 8).map(room => (
                <div className="finished-row" key={room.id}>
                  <span>{room.name} · {room.host.name} · 共 {room.round} 局</span>
                  <em>已结束</em>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      {dissolveTarget && (
        <GameDialog titleId="dissolve-room-title" onClose={() => { if (!busy) setDissolveTarget(null) }}>
          <form className="bottom-sheet dissolve-room-sheet" onSubmit={dissolveRoom}>
            <div className="sheet-grabber" />
            <header className="sheet-head">
              <h2 id="dissolve-room-title">解散房间</h2>
            </header>
            <p>确认解散「{dissolveTarget.room.name}」？解散后将结算并关闭该房间。</p>
            {dissolveError && <p className="mode-form-error" role="alert">{dissolveError}</p>}
            <div className="dissolve-room-actions">
              <button type="button" autoFocus className="secondary-capsule" disabled={Boolean(busy)} onClick={() => setDissolveTarget(null)}>取消</button>
              <button type="submit" className="danger-capsule" disabled={Boolean(busy)}>
                {busy === 'dissolve' ? '正在解散…' : '确认解散'}
              </button>
            </div>
          </form>
        </GameDialog>
      )}

      {createOpen && (
        <GameDialog titleId="create-room-title" onClose={() => setCreateOpen(false)}>
          <form className="bottom-sheet create-room-sheet" onSubmit={createRoom}>
            <div className="sheet-grabber" />
            <header className="sheet-head">
              <h2 id="create-room-title">创建房间</h2>
              <button type="button" className="glass-circle" aria-label="关闭" onClick={() => setCreateOpen(false)}><X /></button>
            </header>
            <fieldset className="game-mode-picker">
              <legend>选择玩法</legend>
              <div>
                {gameTypes.map(type => (
                  <label key={type}>
                    <input type="radio" name="gameType" checked={gameType === type} onChange={() => setGameType(type)} />
                    <span>{gameLabels[type]}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="field">
              <span>房间名称</span>
              <input
                autoFocus
                minLength={2}
                maxLength={24}
                value={roomName}
                onChange={event => setRoomName(event.target.value)}
                placeholder="例如：周末好友局"
                required
              />
            </label>
            <RoomRuleFields key={gameType} gameType={gameType} />
            {createError && <p className="mode-form-error" role="alert">{createError}</p>}
            <button type="submit" className="primary-capsule" disabled={busy === 'create'}>
              {busy === 'create' ? '正在创建…' : '创建并入桌'}
            </button>
          </form>
        </GameDialog>
      )}

      {accountOpen && (
        <div className="sheet-scrim" role="presentation" onClick={closeAccount}>
          {renaming ? (
            <form className="bottom-sheet" onSubmit={renameAccount} onClick={event => event.stopPropagation()}>
              <div className="sheet-grabber" />
              <header className="sheet-head">
                <h2>修改名字</h2>
                <button type="button" className="glass-circle" aria-label="关闭" onClick={closeAccount}><X /></button>
              </header>
              <label className="field">
                <span>账号名称</span>
                <input
                  autoFocus
                  value={newName}
                  onChange={event => setNewName(event.target.value)}
                  minLength={2}
                  maxLength={20}
                  pattern="[\u3400-\u9FFFA-Za-z0-9_-]{2,20}"
                  title="请输入 2–20 位中文、字母、数字、下划线或短横线"
                  required
                />
              </label>
              <button type="submit" className="primary-capsule" disabled={busy === 'rename'}>
                {busy === 'rename' ? '正在保存…' : '保存新名称'}
              </button>
              <button type="button" className="secondary-capsule" onClick={() => setRenaming(false)}>返回</button>
            </form>
          ) : (
            <section className="bottom-sheet account-sheet" role="dialog" aria-modal="true" aria-labelledby="account-title" onClick={event => event.stopPropagation()}>
              <div className="sheet-grabber" />
              <header className="sheet-head">
                <h2 id="account-title">账号</h2>
                <button type="button" className="glass-circle" aria-label="关闭" onClick={closeAccount}><X /></button>
              </header>
              <div className="account-identity">
                <span className="account-avatar"><UserRound /></span>
                <b>{user.name}</b>
              </div>
              <button type="button" className="primary-capsule" onClick={() => { setNewName(user.name); setRenaming(true) }}>修改名字</button>
              <button type="button" className="danger-capsule" onClick={onLogout}>退出登录</button>
            </section>
          )}
        </div>
      )}
    </main>
  )
}

export function ResultSummary({ summary, onClose }: { summary: RoomResultSummary; onClose: () => void }) {
  const sorted = [...summary.entries].sort((a, b) => b.net - a.net)
  return (
    <div className="sheet-scrim result-scrim" role="presentation">
      <section className="bottom-sheet result-sheet" role="dialog" aria-modal="true" aria-labelledby="result-title">
        <div className="sheet-grabber" />
        <header className="sheet-head">
          <h2 id="result-title">{summary.roomName}</h2>
          <button type="button" className="glass-circle" aria-label="关闭统计" onClick={onClose}><X /></button>
        </header>
        <p className="result-sub">共 {summary.rounds} 局</p>
        <div className="result-table" role="table" aria-label="全员最终输赢">
          <div className="result-table-body" role="rowgroup">
            {sorted.map((entry, index) => (
              <div className="result-row" role="row" key={entry.userId}>
                <span className="result-player" role="cell">
                  <i>{index + 1}</i>
                  <span className="result-player-copy">
                    <b>{entry.userName}</b>
                    <small>
                      {entry.role === 'spectator' ? '旁观' : '参与'} {entry.roundsPlayed} 局
                      {summary.balanceMode !== 'ledger-zero' && ` · 本金 ${entry.totalPrincipal.toLocaleString()} · 余额 ${entry.finalBalance.toLocaleString()} · 补领 ${entry.refillCount} 次`}
                    </small>
                  </span>
                </span>
                <span className="result-net" role="cell">
                  <strong className={entry.net > 0 ? 'positive' : entry.net < 0 ? 'negative' : ''}>
                    {entry.net > 0 ? '+' : ''}{entry.net.toLocaleString()} <small>豆</small>
                  </strong>
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="result-foot">
          <span>全桌校验</span>
          <b className={summary.totalNet > 0 ? 'positive' : summary.totalNet < 0 ? 'negative' : ''}>{summary.totalNet > 0 ? '+' : ''}{summary.totalNet.toLocaleString()} 豆</b>
        </div>
        <button type="button" className="primary-capsule" onClick={onClose}>返回大厅</button>
      </section>
    </div>
  )
}
