import { preferences } from '../lib/storage'
import type {
  AuthResponse, BalanceMode, FrameTiming, GameAck, GameSettings, GameState, ParticipantStat, RoomListItem, RoomResultSummary, RoomRole,
} from '../types'

export type StateResponse = GameState | (FrameTiming & { state: GameState })

export function unpackState(frame: StateResponse): GameState {
  if (!('state' in frame)) return frame
  const { roomVersion, serverNow, phaseDeadline } = frame
  return { ...frame.state, roomVersion, serverNow, phaseDeadline }
}

type CloudRoom = (GameSettings | { gameType?: undefined; config?: undefined }) & {
  id: string
  name: string
  ownerId: string
  bankerId: string
  bankerName: string
  phase: GameState['phase']
  phaseLabel: string
  round: number
  playerCount: number
  spectatorCount: number
  maxPlayers?: number
  balanceMode?: BalanceMode
  bettorCount: number
  accepted: number
  limit: number
  joined: boolean
  canJoin: boolean
  canSpectate?: boolean
  createdAt: number | string
}

const API_BASE = import.meta.env?.VITE_API_BASE ?? '/api'
const SESSION_MARKER = 'push-stone-session-active'
const REQUEST_TIMEOUT_MS = 10_000
let token = preferences.getItem('push-stone-token') ?? ''

export class ApiError extends Error {
  constructor(public status: number, message: string, public frame?: GameAck) { super(message) }
}

export const ROOM_CLOSED_MESSAGE = '房间已因长时间无人在线自动关闭'

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const controller = new AbortController()
  const external = init.signal
  const abortFromExternal = () => controller.abort(external?.reason)
  if (external?.aborted) abortFromExternal()
  else external?.addEventListener('abort', abortFromExternal, { once: true })
  const timer = window.setTimeout(() => controller.abort(new DOMException('请求超时', 'TimeoutError')), REQUEST_TIMEOUT_MS)

  try {
    const response = await fetch(`${API_BASE}${path}`, {
      ...init,
      signal: controller.signal,
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    })
    const data = await response.json().catch(error => {
      if (response.ok || controller.signal.aborted) throw error
      return {}
    })
    if (!response.ok) throw new ApiError(response.status, data.error ?? data.message ?? `请求失败（${response.status}）`, data)
    return data as T
  } catch (reason) {
    if (controller.signal.aborted && !external?.aborted) throw new Error('请求超时，请检查网络后重试')
    throw reason
  } finally {
    window.clearTimeout(timer)
    external?.removeEventListener('abort', abortFromExternal)
  }
}

function roomFromCloud(room: CloudRoom): RoomListItem {
  const settings: GameSettings = room.gameType ? room : { gameType: 'push_stone', config: {} }
  return {
    ...settings,
    id: room.id,
    ownerId: String(room.ownerId),
    name: room.name,
    status: room.phase === 'dissolved' ? 'finished'
      : room.phase === 'waiting_start' || room.phase === 'waiting' || (room.phase === 'settled' && settings.gameType !== 'push_stone') ? 'open' : 'playing',
    host: { id: String(room.ownerId), name: room.bankerName },
    playerCount: room.playerCount,
    spectatorCount: room.spectatorCount,
    maxPlayers: room.maxPlayers ?? (settings.gameType === 'push_stone' ? 20 : 10),
    balanceMode: room.balanceMode ?? (settings.gameType === 'push_stone' ? 'room-v2' : 'ledger-zero'),
    round: room.round,
    createdAt: typeof room.createdAt === 'number' ? new Date(room.createdAt).toISOString() : room.createdAt,
    phase: room.phase,
    phaseLabel: room.phaseLabel,
    joined: room.joined,
    canJoin: room.canJoin,
    canSpectate: room.canSpectate,
  }
}

export function summaryFromState(state: GameState, room: RoomListItem): RoomResultSummary {
  if (state.gameType !== 'push_stone' && state.summary) return state.summary
  const stats: ParticipantStat[] = state.participantStats ?? []
  return {
    roomId: state.roomId,
    roomName: room.name,
    rounds: state.gameType === 'push_stone' ? state.round : state.completedRounds,
    finishedAt: new Date().toISOString(),
    balanceMode: state.balanceMode,
    entries: stats.map(entry => ({
      userId: entry.userId,
      userName: entry.name,
      role: entry.role === 'banker' ? 'player' : entry.role,
      roundsPlayed: entry.roundsPlayed,
      totalBet: entry.totalBet,
      net: entry.net,
      finalBalance: entry.finalBalance ?? entry.balance,
      totalPrincipal: entry.totalPrincipal,
      refillCount: entry.refillCount,
    })),
    totalNet: stats.reduce((sum, entry) => sum + entry.net, 0),
    frozen: state.dissolved || state.phase === 'dissolved' || (state.phase === 'settled' && state.players.every(player => !player.online)),
  }
}

export const api = {
  setToken(value: string) {
    token = value
    preferences.setItem('push-stone-token', value)
  },
  clearToken() {
    token = ''
    preferences.removeItem('push-stone-token')
    preferences.removeItem(SESSION_MARKER)
  },
  markSession() { preferences.setItem(SESSION_MARKER, '1') },
  hasToken: () => Boolean(token) || preferences.getItem(SESSION_MARKER) === '1',
  getToken: () => token,
  login: (name: string, password: string) => request<AuthResponse>('/auth/login', {
    method: 'POST', body: JSON.stringify({ name, password }),
  }),
  register: (name: string, password: string, inviteCode: string, confirmPassword: string) => request<AuthResponse>('/auth/register', {
    method: 'POST', body: JSON.stringify({ name, password, inviteCode, confirmPassword }),
  }),
  logout: () => request<void>('/auth/logout', { method: 'POST' }),
  me: () => request<{ user: AuthResponse['user'] }>('/auth/me'),
  updateProfile: (name: string) => request<{ user: AuthResponse['user'] }>('/auth/profile', {
    method: 'PATCH', body: JSON.stringify({ name }),
  }),
  rooms: async () => {
    const response = await request<{ rooms: CloudRoom[] }>('/rooms')
    return response.rooms.map(roomFromCloud)
  },
  createRoom: async (name: string, settings: GameSettings) => {
    const response = await request<{ room: CloudRoom; state: GameState; role?: RoomRole }>('/rooms', {
      method: 'POST', body: JSON.stringify({ name, ...settings }),
    })
    return { room: roomFromCloud(response.room), state: unpackState(response), role: response.role ?? 'player' as const }
  },
  joinRoom: async (room: RoomListItem, role: RoomRole) => {
    const response = await request<{ state: GameState; role?: RoomRole }>('/game/join', {
      method: 'POST', body: JSON.stringify({ roomId: room.id, role }),
    })
    return { room, state: unpackState(response), role: response.role ?? role }
  },
  dissolveRoom: (roomId: string, requestId: string) => request<{ ok: true }>('/game/action', {
    method: 'POST', body: JSON.stringify({ roomId, type: 'DISSOLVE_ROOM', requestId }),
  }),
  state: async (roomId?: string) => {
    const query = roomId ? `?roomId=${encodeURIComponent(roomId)}` : ''
    const response = await request<StateResponse>(`/game/state${query}`)
    return unpackState(response)
  },
}
