import type { GameAction, GameState } from '../types'
import { ApiError, request } from './api'

type GameHandlers = {
  onState: (state: GameState) => void
  onError: (message: string) => void
  onToast: (message: string) => void
  onRoomDissolved?: (state: GameState) => void
  onRoomMissing?: () => void
  onConnectionChange?: (connected: boolean) => void
}

type StateResponse = GameState | { state: GameState }
type ActionResponse = { ok: boolean; state?: GameState; error?: string }
type PollMode = 'fast' | 'active' | 'idle'

type Connection = {
  active: boolean
  roomId: string
  mode: PollMode
  failures: number
  timer: number | null
  controller: AbortController
  pollController: AbortController | null
  pollGeneration: number
  requestSequence: number
  polling: boolean
  actionsInFlight: number
  handlers: GameHandlers
}

/** 炸金花下注 / 抢庄牛牛抢庄·下注·亮牌：700ms。 */
const FAST_POLL_INTERVAL = 700
/** 推大十活跃阶段：1500ms。 */
const ACTIVE_POLL_INTERVAL = 1500
/** 等待准备 / 结算：2200ms。 */
const IDLE_POLL_INTERVAL = 2200
/** 页面切后台：15000ms。 */
const HIDDEN_POLL_INTERVAL = 15_000
const MAX_BACKOFF_INTERVAL = 8_000
const IDLE_PHASES = ['waiting_start', 'settled', 'paused', 'dissolved', 'waiting']
let connection: Connection | null = null
let fallbackRequestIdSequence = 0

export function createRequestId(): string {
  const browserGlobal = typeof globalThis === 'undefined' ? window : globalThis

  try {
    const uuid = browserGlobal.crypto?.randomUUID?.()
    if (uuid) return uuid
  } catch {
    // Some WebViews expose the method but reject calls to it.
  }

  try {
    const bytes = browserGlobal.crypto?.getRandomValues?.(new Uint8Array(16))
    if (bytes) {
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    }
  } catch {
    // Continue without Web Crypto if it is blocked or unavailable.
  }

  return `${Date.now()}-${++fallbackRequestIdSequence}-${Math.random().toString(36)}`
}

function gameStateFromResponse(response: StateResponse): GameState {
  return 'state' in response ? response.state : response
}

function pollModeOf(state: GameState): PollMode {
  if (state.gameType === 'zhajinhua') return state.phase === 'betting_turn' ? 'fast' : 'idle'
  if (state.gameType === 'niuniu') return ['grab_banker', 'player_bet', 'show_cards'].includes(state.phase) ? 'fast' : 'idle'
  return IDLE_PHASES.includes(state.phase) ? 'idle' : 'active'
}

function deliverState(current: Connection, state: GameState) {
  if (state.roomId !== current.roomId) return
  current.mode = pollModeOf(state)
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
  if (document.hidden) return HIDDEN_POLL_INTERVAL
  const base = current.mode === 'fast' ? FAST_POLL_INTERVAL
    : current.mode === 'active' ? ACTIVE_POLL_INTERVAL : IDLE_POLL_INTERVAL
  if (current.failures === 0) return base
  return Math.min(base * 2 ** Math.min(current.failures, 3), MAX_BACKOFF_INTERVAL)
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
    current.failures = 0
    setConnectionStatus(current, true)
    deliverState(current, gameStateFromResponse(response))
  } catch (reason) {
    if (!current.active || current.actionsInFlight > 0 || generation !== current.pollGeneration || sequence !== current.requestSequence || controller.signal.aborted) return
    if (reason instanceof ApiError && reason.status === 404) {
      setConnectionStatus(current, false)
      disconnectGame()
      current.handlers.onRoomMissing?.()
      return
    }
    // 弱网时轻量退避，避免失败请求挤占带宽。
    current.failures += 1
    setConnectionStatus(current, false)
  } finally {
    if (current.pollController === controller) {
      current.pollController = null
      current.polling = false
    }
    if (current.active && current.actionsInFlight === 0 && generation === current.pollGeneration && sequence === current.requestSequence) schedulePoll(current)
  }
}

/**
 * @param initialState 建房 / 入房接口已返回的牌桌状态。传入时直接复用，
 *                     不再紧接着补发一次 GET /api/game/state，按正常间隔安排下一次轮询。
 */
export function connectGame(_token: string, roomId: string, handlers: GameHandlers, initialState?: GameState) {
  disconnectGame()

  const current: Connection = {
    active: true,
    roomId,
    mode: 'idle',
    failures: 0,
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

  if (initialState && initialState.roomId === roomId) {
    deliverState(current, initialState)
    schedulePoll(current)
  } else {
    schedulePoll(current, 0)
  }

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
      body: JSON.stringify({ roomId: current.roomId, type, payload, requestId: createRequestId() }),
      signal: current.controller.signal,
    })
    if (!current.active) throw new Error('牌桌连接已关闭')
    current.failures = 0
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
