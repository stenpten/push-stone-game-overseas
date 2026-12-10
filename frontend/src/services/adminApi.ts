import type { AdminLoginResponse, AdminRoomDetailResponse, AdminRoomsResponse, AdminUsersResponse } from '../types'

const API_BASE = import.meta.env.VITE_API_BASE ?? '/api'
const ADMIN_TOKEN_KEY = 'push-stone-admin-token'
const ADMIN_EXPIRES_AT_KEY = 'push-stone-admin-expires-at'

function clearAdminSession() {
  sessionStorage.removeItem(ADMIN_TOKEN_KEY)
  sessionStorage.removeItem(ADMIN_EXPIRES_AT_KEY)
}

function readAdminToken() {
  const expiresAt = Number(sessionStorage.getItem(ADMIN_EXPIRES_AT_KEY))
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    clearAdminSession()
    return ''
  }
  return sessionStorage.getItem(ADMIN_TOKEN_KEY) ?? ''
}

export class AdminRequestError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'AdminRequestError'
    this.status = status
  }
}

async function adminRequest<T>(path: string, init: RequestInit = {}, authToken = ''): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: 'omit',
    headers: {
      'Content-Type': 'application/json',
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...init.headers,
    },
  })
  const data = await response.json().catch(() => ({})) as { error?: string; message?: string }
  if (!response.ok) throw new AdminRequestError(data.error ?? data.message ?? `请求失败（${response.status}）`, response.status)
  return data as T
}

export const adminApi = {
  hasToken: () => Boolean(readAdminToken()),
  getToken: readAdminToken,
  setToken(value: string, expiresAt: number) {
    sessionStorage.setItem(ADMIN_TOKEN_KEY, value)
    sessionStorage.setItem(ADMIN_EXPIRES_AT_KEY, String(expiresAt))
  },
  clearToken: clearAdminSession,
  login: (username: string, password: string) => adminRequest<AdminLoginResponse>('/admin/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  }),
  users: async () => {
    const response = await adminRequest<AdminUsersResponse & { total?: number }>('/admin/users', {}, readAdminToken())
    return { users: response.users, count: response.count ?? response.total ?? response.users.length, inviteCode: response.inviteCode }
  },
  rooms: () => adminRequest<AdminRoomsResponse>('/admin/rooms', {}, readAdminToken()),
  room: (roomId: string, audit = false) => adminRequest<AdminRoomDetailResponse>(`/admin/rooms/${encodeURIComponent(roomId)}${audit ? '' : '?audit=0'}`, {}, readAdminToken()),
  updateInviteCode: (inviteCode: string) => adminRequest<{ ok: boolean; inviteCode: string }>(
    '/admin/invite-code',
    { method: 'POST', body: JSON.stringify({ inviteCode }) },
    readAdminToken(),
  ),
  deleteRoom: (roomId: string) => adminRequest<{ ok: boolean; roomId: string }>(
    `/admin/rooms/${encodeURIComponent(roomId)}/delete`,
    { method: 'POST' },
    readAdminToken(),
  ),
  deleteUser: (userId: string) => adminRequest<{ ok: boolean; userId: string; username: string }>(
    `/admin/users/${encodeURIComponent(userId)}/delete`,
    { method: 'POST' },
    readAdminToken(),
  ),
  resetUserPassword: (userId: string, password: string) => adminRequest<void>(
    `/admin/users/${encodeURIComponent(userId)}/password`,
    { method: 'POST', body: JSON.stringify({ password }) },
    readAdminToken(),
  ),
  resetAllData: (inviteCode?: string) => adminRequest<{ ok: boolean; inviteCode: string; usersCount: number; roomsCount: number }>(
    '/admin/reset',
    { method: 'POST', body: JSON.stringify(inviteCode ? { inviteCode } : {}) },
    readAdminToken(),
  ),
  logout: () => adminRequest<void>('/admin/logout', { method: 'POST' }, readAdminToken()),
}
