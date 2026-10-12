import type {
  AuthResponse, GameState, ParticipantStat, RoomListItem, RoomResultSummary, RoomRole,
} from '../types'

type StateResponse = GameState | { state: GameState }

type CloudRoom = {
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
  bettorCount: number
  accepted: number
  limit: number
  joined: boolean
  canJoin: boolean
  createdAt: number | string
}

const API_BASE = import.meta.env.VITE_API_BASE ?? '/api'
const SESSION_MARKER = 'push-stone-session-active'
let token = localStorage.getItem('push-stone-token') ?? ''

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error ?? data.message ?? `请求失败（${response.status}）`)
  return data as T
}

function roomFromCloud(room: CloudRoom): RoomListItem {
  return {
    id: room.id,
    name: room.name,
    status: room.phase === 'waiting_start' ? 'open' : 'playing',
    host: { id: String(room.ownerId), name: room.bankerName },
    playerCount: room.playerCount,
    spectatorCount: room.spectatorCount,
    maxUsers: 20,
    round: room.round,
    createdAt: typeof room.createdAt === 'number' ? new Date(room.createdAt).toISOString() : room.createdAt,
    phase: room.phase,
    phaseLabel: room.phaseLabel,
    joined: room.joined,
    canJoin: room.canJoin,
  }
}

export function summaryFromState(state: GameState, room: RoomListItem): RoomResultSummary {
  const stats: ParticipantStat[] = state.participantStats ?? []
  return {
    roomId: state.roomId,
    roomName: room.name,
    rounds: state.round,
    finishedAt: new Date().toISOString(),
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
    frozen: state.phase === 'settled' && state.players.every(player => !player.online),
  }
}

export const api = {
  setToken(value: string) {
    token = value
    localStorage.setItem('push-stone-token', value)
  },
  clearToken() {
    token = ''
    localStorage.removeItem('push-stone-token')
    localStorage.removeItem(SESSION_MARKER)
  },
  markSession() { localStorage.setItem(SESSION_MARKER, '1') },
  hasToken: () => Boolean(token) || localStorage.getItem(SESSION_MARKER) === '1',
  getToken: () => token,
  login: (name: string, password: string) => request<AuthResponse>('/auth/login', {
    method: 'POST', body: JSON.stringify({ name, password }),
  }),
  register: (name: string, password: string, inviteCode: string) => request<AuthResponse>('/auth/register', {
    method: 'POST', body: JSON.stringify({ name, password, inviteCode }),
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
  createRoom: async (name: string) => {
    const response = await request<{ room: CloudRoom; state: GameState }>('/rooms', {
      method: 'POST', body: JSON.stringify({ name }),
    })
    return { room: roomFromCloud(response.room), state: response.state, role: 'player' as RoomRole }
  },
  joinRoom: async (room: RoomListItem, role: RoomRole) => {
    const response = await request<{ state: GameState }>('/game/join', {
      method: 'POST', body: JSON.stringify({ roomId: room.id, role }),
    })
    return { room, state: response.state }
  },
  state: async (roomId?: string) => {
    const query = roomId ? `?roomId=${encodeURIComponent(roomId)}` : ''
    const response = await request<StateResponse>(`/game/state${query}`)
    return 'state' in response ? response.state : response
  },
}
