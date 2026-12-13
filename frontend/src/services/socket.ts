import type { GameAction, GameState, GameAck, ServerMessage } from '../types'
import { ApiError, request, unpackState, type StateResponse } from './api'

type GameHandlers = {
  onState: (state: GameState) => void
  onError: (message: string) => void
  onToast: (message: string) => void
  onRoomDissolved?: (state: GameState) => void
  onSessionExpired?: () => void
  onPermissionLost?: () => void
  onRoomMissing?: () => void
  onConnectionChange?: (connected: boolean) => void
}


let connection: RoomConnection | undefined
let offset = 0
export const getServerNow = () => Date.now() + offset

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


class RoomConnection {
  private live = true
  private ready = false
  private calibrated = false
  private version = -1
  private failures = 0
  private retries = 0
  private interval = 1000
  private ws?: WebSocket
  private pollTimer?: number
  private retryTimer?: number
  private heartbeat?: number
  private watchdog?: number
  private poll?: AbortController
  private lifetime = new AbortController()
  private pending = new Map<string, (ack?: GameAck) => void>()
  private roomId: string
  private handlers: GameHandlers
  private token: string

  constructor(token: string, roomId: string, handlers: GameHandlers) {
    this.token = token
    this.roomId = roomId
    this.handlers = handlers
  }

  start(initial?: GameState) {
    offset = 0
    document.addEventListener('visibilitychange', this.visibility)
    window.addEventListener('online', this.resume)
    window.addEventListener('pageshow', this.resume)
    if (initial) this.accept(initial)
    this.open()
    this.schedule(initial ? this.interval : 0)
  }

  private accept(state: GameState) {
    if (!this.live || state.roomId !== this.roomId || (state.roomVersion ?? -1) < this.version) return
    this.version = state.roomVersion ?? -1
    if (!this.calibrated && state.serverNow !== undefined) offset = state.serverNow - Date.now()
    this.interval = ['waiting_start', 'waiting', 'settled', 'paused'].includes(state.phase) ? 1000 : 600
    this.failures = 0
    this.handlers.onConnectionChange?.(true)
    if (state.dissolved || state.phase === 'dissolved') {
      this.stop()
      this.handlers.onRoomDissolved?.(state)
    } else this.handlers.onState(state)
    return state
  }

  private failure(reason: unknown) {
    if (!this.live) return
    if (reason instanceof ApiError && reason.status >= 400 && reason.status < 500) {
      const frame = reason.frame
      if (frame?.state) this.accept(unpackState({ ...frame, state: frame.state }))
      if (!this.live) return
      if ([401, 403, 404, 410].includes(reason.status)) {
        this.stop()
        if (reason.status === 401) this.handlers.onSessionExpired?.()
        else if (reason.status === 403) this.handlers.onPermissionLost?.()
        else this.handlers.onRoomMissing?.()
      }
      return
    }
    if (!this.ready) {
      this.failures++
      this.handlers.onConnectionChange?.(false)
    }
  }

  private schedule(delay = Math.min(8000, this.interval * 2 ** Math.min(this.failures, 4))) {
    window.clearTimeout(this.pollTimer)
    if (!this.live || this.ready || document.hidden) return
    this.pollTimer = window.setTimeout(() => void this.refresh(), delay)
  }

  private async refresh() {
    if (!this.live || this.poll) return
    const controller = this.poll = new AbortController()
    try {
      const frame = await request<StateResponse>(
        '/game/state?roomId=' + encodeURIComponent(this.roomId), { signal: controller.signal })
      if (!controller.signal.aborted) this.accept(unpackState(frame))
    } catch (reason) {
      if (!controller.signal.aborted) this.failure(reason)
    } finally {
      if (this.poll === controller) {
        this.poll = undefined
        this.schedule()
      }
    }
  }

  private visibility = () => {
    if (!document.hidden) this.resume()
    else window.clearTimeout(this.pollTimer)
  }

  private resume = () => {
    if (!this.live || document.hidden) return
    this.poll?.abort()
    this.poll = undefined
    void this.refresh()
    if (this.ready) this.ping()
    else if (!this.ws) this.open()
  }

  private ping = () => {
    if (!this.ready) return
    window.clearTimeout(this.watchdog)
    this.watchdog = window.setTimeout(() => this.drop(), 6000)
    try { this.ws!.send(JSON.stringify({ type: 'ping', clientTs: Date.now() })) }
    catch { this.drop() }
  }

  private open() {
    if (!this.live || this.ws || document.hidden) return
    window.clearTimeout(this.retryTimer)
    try {
      const url = new URL('/api/game/ws', window.location.href)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      url.searchParams.set('roomId', this.roomId)
      if (this.token) url.searchParams.set('token', this.token)
      const socket = this.ws = new WebSocket(url.href)
      this.watchdog = window.setTimeout(() => this.drop(), 4500)
      socket.onclose = socket.onerror = () => { if (this.ws === socket) this.drop() }
      socket.onmessage = event => {
        if (this.ws !== socket || !this.live) return
        let msg: ServerMessage
        try { msg = JSON.parse(event.data) } catch { return }
        if (msg?.type === 'pong') {
          window.clearTimeout(this.watchdog)
          offset = msg.serverNow - (msg.clientTs + Date.now()) / 2
          this.calibrated = true
        } else if (msg?.type === 'ack') {
          this.pending.get(msg.requestId)?.(msg)
        } else if (msg?.type === 'state' && msg.state?.roomId === this.roomId) {
          if (!this.ready) {
            this.ready = true
            this.retries = 0
            this.calibrated = false
            window.clearTimeout(this.pollTimer)
            this.poll?.abort()
            this.poll = undefined
            this.heartbeat = window.setInterval(this.ping, 20000)
            this.ping()
          }
          this.accept(unpackState({ ...msg, state: msg.state }))
        }
      }
    } catch { this.drop() }
  }

  private drop() {
    const socket = this.ws
    this.ws = undefined
    this.ready = false
    window.clearTimeout(this.watchdog)
    window.clearInterval(this.heartbeat)
    socket?.close()
    for (const settle of this.pending.values()) settle()
    if (!this.live) return
    this.schedule(0)
    this.retryTimer = window.setTimeout(() => this.open(), 500 * 2 ** Math.min(this.retries++, 3))
  }

  private viaSocket(action: GameAction): Promise<GameAck | undefined> {
    return new Promise(resolve => {
      const { requestId, type: actionType, payload } = action
      const timeout = window.setTimeout(() => this.drop(), actionType === 'LEAVE_ROOM' ? 1400 : 4500)
      this.pending.set(requestId, ack => {
        window.clearTimeout(timeout)
        this.pending.delete(requestId)
        resolve(ack)
      })
      try { this.ws!.send(JSON.stringify({ type: 'action', requestId, actionType, payload })) }
      catch { this.drop() }
    })
  }

  async send(action: GameAction) {
    try {
      let result = this.ready ? await this.viaSocket(action) : undefined
      if (!this.live) throw new Error('牌桌连接已关闭')
      result ??= await request<GameAck>('/game/action', {
        method: 'POST', signal: this.lifetime.signal, body: JSON.stringify({ roomId: this.roomId, ...action }),
      })
      if (!result.ok) throw new ApiError(result.status ?? 400, result.error ?? '操作未成功', result)
      if (result.state) return this.accept(unpackState({ ...result, state: result.state }))
    } catch (reason) {
      this.failure(reason)
      throw reason
    }
  }

  stop() {
    if (!this.live) return
    this.live = false
    if (connection === this) connection = undefined
    document.removeEventListener('visibilitychange', this.visibility)
    window.removeEventListener('online', this.resume)
    window.removeEventListener('pageshow', this.resume)
    window.clearTimeout(this.pollTimer)
    window.clearTimeout(this.retryTimer)
    this.poll?.abort()
    this.lifetime.abort()
    this.drop()
  }
}

export function connectGame(token: string, roomId: string, handlers: GameHandlers, initial?: GameState) {
  connection?.stop()
  const current = connection = new RoomConnection(token, roomId, handlers)
  current.start(initial)
  return () => current.stop()
}

export async function sendAction(type: GameAction['type'], payload?: GameAction['payload']) {
  const current = connection
  if (!current) throw new Error('牌桌连接尚未就绪')
  const result = current.send({ type, payload, requestId: createRequestId() })
  if (type !== 'LEAVE_ROOM') return result
  let timer: number | undefined
  try {
    return await Promise.race([result, new Promise<undefined>(resolve => {
      timer = window.setTimeout(() => resolve(undefined), 2500)
    })])
  } finally {
    window.clearTimeout(timer)
    current.stop()
  }
}
