import { useEffect, useState } from 'react'
import { AdminScreen } from './components/AdminScreen'
import { AuthScreen } from './components/AuthScreen'
import { LobbyScreen, ResultSummary } from './components/LobbyScreen'
import { MusicControl } from './components/MusicControl'
import { TableScreen } from './components/TableScreen'
import { demoState } from './demo'
import { api, summaryFromState } from './services/api'
import { connectGame, sendAction } from './services/socket'
import type { AuthUser, GameState, RoomListItem, RoomResultSummary, RoomRole } from './types'

interface ActiveRoom { room: RoomListItem; role: RoomRole }

export default function App() {
  if (window.location.pathname.replace(/\/+$/, '') === '/admin') return <AdminScreen />

  return <GameApp />
}

function GameApp() {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [activeRoom, setActiveRoom] = useState<ActiveRoom | null>(null)
  const [state, setState] = useState<GameState | null>(null)
  const [summary, setSummary] = useState<RoomResultSummary | null>(null)
  const [message, setMessage] = useState('')
  const [connected, setConnected] = useState(false)
  const [loading, setLoading] = useState(api.hasToken())

  useEffect(() => {
    if (!api.hasToken()) return
    api.me().then(result => setUser(result.user)).catch(() => api.clearToken()).finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    if (!user || !activeRoom || !api.hasToken()) return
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
      onConnectionChange: setConnected,
    })
  }, [user, activeRoom?.room.id])

  function showToast(text: string) { setMessage(text); window.setTimeout(() => setMessage(''), 3200) }

  function authenticated(currentUser: AuthUser) {
    setUser(currentUser)
  }

  async function enterRoom(room: RoomListItem, role: RoomRole, initialState?: GameState) {
    setActiveRoom({ room, role })
    if (initialState) {
      setState(initialState)
      return
    }
    setLoading(true)
    try {
      setState(await api.state(room.id))
    } catch {
      if (import.meta.env.DEV && import.meta.env.VITE_DEMO_MODE === 'true') setState({ ...demoState, roomId: room.id, selfId: user?.id ?? demoState.selfId })
      else {
        setActiveRoom(null)
        showToast('已加入房间，但暂时无法载入牌桌')
      }
    } finally { setLoading(false) }
  }

  async function leaveTable() {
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
    setConnected(false)
    setUser(null)
    setState(null)
    setActiveRoom(null)
    setSummary(null)
  }

  if (loading) return <div className="player-ui"><MusicControl /><div className="loading-screen"><span className="seal">石</span><p>正在载入…</p></div></div>

  return <div className="player-ui">
    {!(activeRoom && state) && <MusicControl />}
    {!user ? <AuthScreen onAuthenticated={authenticated} /> : activeRoom && state ? (
      <TableScreen
        state={state}
        room={activeRoom.room}
        role={activeRoom.role}
        toast={showToast}
        onLeave={leaveTable}
        onDissolve={dissolveTable}
        connected={connected}
      />
    ) : <LobbyScreen user={user} onEnter={(room, role, initialState) => void enterRoom(room, role, initialState)} onRename={renameAccount} onLogout={logout} toast={showToast} />}
    {summary && <ResultSummary summary={summary} onClose={() => setSummary(null)} />}
    {message && <div className="toast" role="status" aria-live="polite">{message}</div>}
  </div>
}
