import type { GameAction, GameState } from '../types'
import { request } from './api'

type GameHandlers = {
  onState: (state: GameState) => void
  onError: (message: string) => void
  onToast: (message: string) => void
  onRoomDissolved?: (state: GameState) => void
  onConnectionChange?: (connected: boolean) => void
}

type StateResponse = GameState | { state: GameState }
type ActionResponse = { ok: boolean; state?: GameState; error?: string }

type Connection = {
  active: boolean
  roomId: string
  fastPolling: boolean
  timer: number | null
  controller: AbortController
  pollController: AbortController | null
  pollGeneration: number
  requestSequence: number
  polling: boolean
  actionsInFlight: number
  handlers: GameHandlers
}

const VISIBLE_POLL_INTERVAL = 3000
const ACTIVE_MODE_POLL_INTERVAL = 1500
const HIDDEN_POLL_INTERVAL = 15000
let connection: Connection | null = null

function gameStateFromResponse(response: StateResponse): GameState {
  return 'state' in response ? response.state : response
}

function deliverState(current: Connection, state: GameState) {
  if (state.roomId !== current.roomId) return
  current.fastPolling = state.gameType === 'zhajinhua' && state.phase === 'betting_turn'
    || state.gameType === 'niuniu' && ['grab_banker', 'player_bet', 'show_cards'].includes(state.phase)
  if (state.dissolved || state.phase === 'dissolved' ||
    (state.phase === 'settled' && state.participantStats?.length && state.players.every(player => !player.online))) {
    current.handlers.onRoomDissolved?.(state)
    return
  }
  current.handlers.onState(state)
}

function setConnectionStatus(current: Connection, connected: boolean) {
  if (current.active) current.handlers.onConnectionChange?.(connected)
}

function pollInterval(current: Connection) {
  return document.hidden ? HIDDEN_POLL_INTERVAL : current.fastPolling ? ACTIVE_MODE_POLL_INTERVAL : VISIBLE_POLL_INTERVAL
}

function schedulePoll(current: Connection, delay = pollInterval(current)) {
  if (!current.active || current.actionsInFlight > 0) return
  if (current.timer !== null) window.clearTimeout(current.timer)
  current.timer = window.setTimeout(() => void pollState(current), delay)
}

async function pollState(current: Connection) {
  if (!current.active || current.polling || current.actionsInFlight > 0) return
  current.timer = null
  current.polling = true
  const generation = current.pollGeneration
  const sequence = ++current.requestSequence
  const controller = new AbortController()
  current.pollController = controller
  try {
    const response = await request<StateResponse>(`/game/state?roomId=${encodeURIComponent(current.roomId)}`, { signal: controller.signal })
    if (!current.active || current.actionsInFlight > 0 || generation !== current.pollGeneration || sequence !== current.requestSequence) return
    setConnectionStatus(current, true)
    deliverState(current, gameStateFromResponse(response))
  } catch (reason) {
    if (!current.active || current.actionsInFlight > 0 || generation !== current.pollGeneration || sequence !== current.requestSequence || controller.signal.aborted) return
    setConnectionStatus(current, false)
  } finally {
    if (current.pollController === controller) {
      current.pollController = null
      current.polling = false
    }
    if (current.active && current.actionsInFlight === 0 && generation === current.pollGeneration && sequence === current.requestSequence) schedulePoll(current)
  }
}

export function connectGame(_token: string, roomId: string, handlers: GameHandlers) {
  disconnectGame()

  const current: Connection = {
    active: true,
    roomId,
    fastPolling: false,
    timer: null,
    controller: new AbortController(),
    pollController: null,
    pollGeneration: 0,
    requestSequence: 0,
    polling: false,
    actionsInFlight: 0,
    handlers,
  }
  connection = current
  setConnectionStatus(current, true)

  const onVisibilityChange = () => {
    if (!current.polling && current.actionsInFlight === 0) schedulePoll(current, document.hidden ? HIDDEN_POLL_INTERVAL : 0)
  }
  document.addEventListener('visibilitychange', onVisibilityChange)

  schedulePoll(current, 0)

  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    if (connection === current) disconnectGame()
    else stopConnection(current)
  }
}

export async function sendAction(type: GameAction['type'], payload?: Record<string, unknown>) {
  const current = connection
  if (!current?.active) throw new Error('牌桌连接尚未就绪')

  current.actionsInFlight += 1
  current.pollGeneration += 1
  current.requestSequence += 1
  if (current.timer !== null) window.clearTimeout(current.timer)
  current.timer = null
  current.pollController?.abort()
  current.pollController = null
  current.polling = false
  const actionSequence = ++current.requestSequence

  try {
    const result = await request<ActionResponse>('/game/action', {
      method: 'POST',
      body: JSON.stringify({ roomId: current.roomId, type, payload, requestId: crypto.randomUUID() }),
      signal: current.controller.signal,
    })
    if (!current.active) throw new Error('牌桌连接已关闭')
    setConnectionStatus(current, true)
    if (!result.ok) throw new Error(result.error ?? '操作未成功')
    if (result.state && actionSequence === current.requestSequence) deliverState(current, result.state)
    return result.state
  } catch (reason) {
    if (current.active && actionSequence === current.requestSequence && !current.controller.signal.aborted) setConnectionStatus(current, false)
    throw reason
  } finally {
    current.actionsInFlight = Math.max(0, current.actionsInFlight - 1)
    if (current.active && current.actionsInFlight === 0) schedulePoll(current)
  }
}

function stopConnection(current: Connection) {
  current.active = false
  current.pollGeneration += 1
  current.requestSequence += 1
  current.controller.abort()
  current.pollController?.abort()
  current.pollController = null
  current.polling = false
  if (current.timer !== null) window.clearTimeout(current.timer)
  current.timer = null
}

function disconnectGame() {
  if (!connection) return
  stopConnection(connection)
  connection = null
}
