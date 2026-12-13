import { useCallback, useEffect, useRef, useState } from 'react'
import { AdminScreen } from './components/AdminScreen'
import { AuthScreen } from './components/AuthScreen'
import { LobbyScreen, ResultSummary } from './components/LobbyScreen'
import { NiuniuTable } from './components/NiuniuTable'
import { ZhajinhuaTable } from './components/ZhajinhuaTable'
import { TableScreen } from './components/TableScreen'
import { useTheme } from './components/ThemeToggle'
import { demoState } from './demo'
import { api, ApiError, ROOM_CLOSED_MESSAGE, summaryFromState } from './services/api'
import { connectGame, sendAction } from './services/socket'
import type { AuthUser, GameState, RoomListItem, RoomResultSummary, RoomRole } from './types'

interface ActiveRoom { room: RoomListItem; role: RoomRole }

export default function App() {
  if (window.location.pathname.replace(/\/+$/, '') === '/admin') return <AdminApp />

  return <GameApp />
}

function AdminApp() {
  const { theme, toggleTheme } = useTheme()

  useEffect(() => { document.title = '星空娱乐 · 开发者后台' }, [])

  return (
    <div className="player-ui" data-theme={theme}>
      <AdminScreen theme={theme} onToggleTheme={toggleTheme} />
    </div>
  )
}

function GameApp() {
  const { theme, toggleTheme } = useTheme()
  const [user, setUser] = useState<AuthUser | null>(null)
  const [activeRoom, setActiveRoom] = useState<ActiveRoom | null>(null)
  const [state, setState] = useState<GameState | null>(null)
  const [summary, setSummary] = useState<RoomResultSummary | null>(null)
  const [message, setMessage] = useState('')
  const [connected, setConnected] = useState(false)
  const [loading, setLoading] = useState(api.hasToken())
  const [restoreFailed, setRestoreFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const initialStateRef = useRef<GameState | null>(null)
  const toastTimer = useRef<number | undefined>(undefined)
  const showToast = useCallback((text: string) => {
    window.clearTimeout(toastTimer.current)
    setMessage(text)
    toastTimer.current = window.setTimeout(() => setMessage(''), 3200)
  }, [])

  useEffect(() => () => window.clearTimeout(toastTimer.current), [])

  useEffect(() => {
    if (!api.hasToken()) return
    let current = true
    api.me().then(result => { if (current) setUser(result.user) }).catch(reason => {
      if (!current) return
      if (reason instanceof ApiError && reason.status === 401) api.clearToken()
      else setRestoreFailed(true)
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [attempt])

  useEffect(() => {
    if (!user || !activeRoom || !api.hasToken()) return
    const initialState = initialStateRef.current
    initialStateRef.current = null
    return connectGame(api.getToken(), activeRoom.room.id, {
      onState: setState,
      onError: showToast,
      onToast: showToast,
      onRoomDissolved: finalState => {
        setSummary(summaryFromState(finalState, activeRoom.room))
        setConnected(false)
        setState(null)
        setActiveRoom(null)
      },
      onSessionExpired: () => {
        api.clearToken()
        setUser(null)
        setState(null)
        setActiveRoom(null)
        showToast('登录已失效，请重新登录')
      },
      onPermissionLost: () => {
        setState(null)
        setActiveRoom(null)
        showToast('已失去房间权限，已返回大厅')
      },
      onRoomMissing: () => {
        initialStateRef.current = null
        setState(null)
        setActiveRoom(null)
        showToast(ROOM_CLOSED_MESSAGE)
      },
      onConnectionChange: setConnected,
    }, initialState ?? undefined)
  }, [user, activeRoom?.room.id])

  function authenticated(currentUser: AuthUser) {
    setUser(currentUser)
  }

  async function enterRoom(room: RoomListItem, role: RoomRole, initialState?: GameState) {
    setActiveRoom({ room, role })
    if (initialState) {
      // 建房 / 入房已返回牌桌状态：直接复用，不再补发一次 GET /api/game/state。
      initialStateRef.current = initialState
      setState(initialState)
      return
    }
    initialStateRef.current = null
    setLoading(true)
    try {
      setState(await api.state(room.id))
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 404) {
        setActiveRoom(null)
        setConnected(false)
        showToast(ROOM_CLOSED_MESSAGE)
      } else if (import.meta.env.DEV && import.meta.env.VITE_DEMO_MODE === 'true' && room.gameType === 'push_stone' && role === 'player') {
        setState({ ...demoState, roomId: room.id, selfId: user?.id ?? demoState.selfId })
      }
      else {
        setActiveRoom(null)
        showToast('已加入房间，但暂时无法载入牌桌')
      }
    } finally { setLoading(false) }
  }

  async function leaveTable() {
    // 离桌请求由连接层限时，房间仍可拒绝释放正在结算的座位。
    if (state) {
      await sendAction('LEAVE_ROOM').catch(() => undefined)
    }
    initialStateRef.current = null
    setConnected(false)
    setState(null)
    setActiveRoom(null)
  }

  async function dissolveTable() {
    if (!activeRoom) return
    try {
      const result = await sendAction('DISSOLVE_ROOM')
      const finalState = result ?? state
      if (finalState) setSummary(summaryFromState(finalState, activeRoom.room))
      setConnected(false)
      setState(null)
      setActiveRoom(null)
    } catch (reason) {
      // 409 from the cloud is shown verbatim and the user remains in the room.
      showToast(reason instanceof Error ? reason.message : '解散房间失败')
    }
  }

  async function renameAccount(name: string) {
    const result = await api.updateProfile(name)
    setUser(result.user)
    showToast('账号名称已更新')
  }

  function logout() {
    void api.logout().catch(() => undefined)
    api.clearToken()
    initialStateRef.current = null
    setConnected(false)
    setUser(null)
    setState(null)
    setActiveRoom(null)
    setSummary(null)
  }

  if (restoreFailed) return (
    <div className="player-ui" data-theme={theme}>
      <div className="loading-screen">
        <div role="alert"><p>暂时无法恢复登录，请检查网络后重试</p>
          <button className="primary-capsule" onClick={() => {
            setRestoreFailed(false)
            setLoading(true)
            setAttempt(n => n + 1)
          }}>重新连接</button>
        </div>
      </div>
    </div>
  )

  if (loading) {
    return (
      <div className="player-ui" data-theme={theme}>
        <div className="loading-screen"><span className="loading-ring" /></div>
      </div>
    )
  }

  return (
    <div className="player-ui" data-theme={theme}>
      {!user ? (
        <AuthScreen onAuthenticated={authenticated} theme={theme} onToggleTheme={toggleTheme} />
      ) : activeRoom && state ? (
        state.gameType === 'push_stone' ? <TableScreen
          state={state}
          room={activeRoom.room}
          role={state.players.find(player => player.isSelf)?.role === 'spectator' ? 'spectator' : activeRoom.role}
          toast={showToast}
          onLeave={leaveTable}
          onDissolve={dissolveTable}
          connected={connected}
          theme={theme}
          onToggleTheme={toggleTheme}
        /> : state.gameType === 'niuniu' ? <NiuniuTable
          state={state}
          theme={theme}
          onToggleTheme={toggleTheme}
          onLeave={() => void leaveTable()}
          onDissolve={() => void dissolveTable()}
          connected={connected}
          toast={showToast}
        /> : <ZhajinhuaTable
          state={state}
          onLeave={() => void leaveTable()}
          onDissolve={() => void dissolveTable()}
          theme={theme}
          onToggleTheme={toggleTheme}
          connected={connected}
          toast={showToast}
        />
      ) : (
        <LobbyScreen
          user={user}
          onEnter={(room, role, initialState) => void enterRoom(room, role, initialState)}
          onRename={renameAccount}
          onLogout={logout}
          toast={showToast}
          theme={theme}
          onToggleTheme={toggleTheme}
        />
      )}
      {summary && <ResultSummary summary={summary} onClose={() => setSummary(null)} />}
      {message && <div className="toast" role="status" aria-live="polite">{message}</div>}
    </div>
  )
}
