import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { ArrowLeft, KeyRound, LogOut, Pencil, RefreshCw, Trash2, UserRound, X } from 'lucide-react'
import { AdminRequestError, adminApi } from '../services/adminApi'
import type { AdminUser } from '../types'
import { AdminRoomsPanel } from './AdminRoomsPanel'
import { ThemeToggle, type Theme } from './ThemeToggle'

const INVITE_CODE = '520saima'

function formatCreatedAt(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value || '—'
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

interface Props {
  theme: Theme
  onToggleTheme: () => void
}

export function AdminScreen({ theme, onToggleTheme }: Props) {
  const [authenticated, setAuthenticated] = useState(adminApi.hasToken())
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [users, setUsers] = useState<AdminUser[]>([])
  const [count, setCount] = useState(0)
  const [inviteCode, setInviteCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [section, setSection] = useState<'users' | 'rooms'>('rooms')
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null)
  const [resetPassword, setResetPassword] = useState('')
  const [resetBusy, setResetBusy] = useState(false)
  const [resetError, setResetError] = useState('')
  const [wipeOpen, setWipeOpen] = useState(false)
  const [wipeBusy, setWipeBusy] = useState(false)
  const [wipeError, setWipeError] = useState('')
  const [inviteEditing, setInviteEditing] = useState(false)
  const [inviteDraft, setInviteDraft] = useState('')
  const [inviteBusy, setInviteBusy] = useState(false)
  const [inviteError, setInviteError] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<AdminUser | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [roomsRefreshKey, setRoomsRefreshKey] = useState(0)

  const showToast = useCallback((text: string) => {
    setMessage(text)
    window.setTimeout(() => setMessage(current => (current === text ? '' : current)), 3200)
  }, [])

  const loadUsers = useCallback(async (quiet = false) => {
    if (!quiet) setRefreshing(true)
    setError('')
    try {
      const result = await adminApi.users()
      setUsers(result.users)
      setCount(result.count)
      setInviteCode(result.inviteCode ?? '')
    } catch (reason) {
      const text = reason instanceof Error ? reason.message : '用户列表加载失败'
      setError(text)
      if (reason instanceof AdminRequestError && reason.status === 401) {
        adminApi.clearToken()
        setAuthenticated(false)
        setUsers([])
        setCount(0)
      }
    } finally {
      if (!quiet) setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    if (authenticated && section === 'users') void loadUsers(true)
  }, [authenticated, section, loadUsers])

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const result = await adminApi.login(username.trim(), password)
      adminApi.setToken(result.token, result.expiresAt)
      setPassword('')
      setAuthenticated(true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '管理员登录失败，请稍后重试')
    } finally {
      setBusy(false)
    }
  }

  const unauthorized = useCallback(() => {
    adminApi.clearToken()
    setAuthenticated(false)
    setUsers([])
    setCount(0)
    setError('管理员会话已失效，请重新登录')
  }, [])

  async function logout() {
    setBusy(true)
    try {
      await adminApi.logout()
    } catch {
      // A local logout must still succeed if the server session has expired.
    } finally {
      adminApi.clearToken()
      setAuthenticated(false)
      setUsers([])
      setCount(0)
      setPassword('')
      setError('')
      setBusy(false)
    }
  }

  function openReset(user: AdminUser) {
    setResetTarget(user)
    setResetPassword('')
    setResetError('')
  }

  async function submitReset(event: FormEvent) {
    event.preventDefault()
    if (!resetTarget || resetBusy) return
    setResetBusy(true)
    setResetError('')
    try {
      await adminApi.resetUserPassword(resetTarget.id, resetPassword)
      setUsers(current => current.map(item => (item.id === resetTarget.id ? { ...item, password: resetPassword } : item)))
      setResetTarget(null)
      setResetPassword('')
      showToast(`已重置「${resetTarget.username}」的密码`)
    } catch (reason) {
      setResetError(reason instanceof Error ? reason.message : '重置密码失败，请稍后重试')
    } finally {
      setResetBusy(false)
    }
  }

  function openInviteEdit() {
    setInviteDraft(inviteCode || INVITE_CODE)
    setInviteError('')
    setInviteEditing(true)
  }

  async function submitInvite(event: FormEvent) {
    event.preventDefault()
    if (inviteBusy) return
    setInviteBusy(true)
    setInviteError('')
    try {
      const result = await adminApi.updateInviteCode(inviteDraft)
      setInviteCode(result.inviteCode)
      setInviteEditing(false)
      showToast(`邀请码已更新为「${result.inviteCode}」`)
    } catch (reason) {
      setInviteError(reason instanceof Error ? reason.message : '修改邀请码失败，请稍后重试')
    } finally {
      setInviteBusy(false)
    }
  }

  function openDeleteUser(user: AdminUser) {
    setDeleteTarget(user)
    setDeleteError('')
  }

  async function submitDeleteUser() {
    if (!deleteTarget || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError('')
    try {
      const result = await adminApi.deleteUser(deleteTarget.id)
      setDeleteTarget(null)
      await loadUsers(true)
      setRoomsRefreshKey(key => key + 1)
      showToast(`已清除「${result.username || deleteTarget.username}」，该账号已强制下线`)
    } catch (reason) {
      setDeleteError(reason instanceof Error ? reason.message : '清除用户失败，请稍后重试')
    } finally {
      setDeleteBusy(false)
    }
  }

  function openWipe() {
    setWipeError('')
    setWipeOpen(true)
  }

  async function submitWipe() {
    if (wipeBusy) return
    setWipeBusy(true)
    setWipeError('')
    try {
      const result = await adminApi.resetAllData(INVITE_CODE)
      setWipeOpen(false)
      await loadUsers(true)
      showToast(`已清空全部数据（用户 ${result.usersCount} · 房间 ${result.roomsCount}）`)
    } catch (reason) {
      setWipeError(reason instanceof Error ? reason.message : '清空数据失败，请稍后重试')
    } finally {
      setWipeBusy(false)
    }
  }

  if (!authenticated) {
    return (
      <main className="admin-auth-screen">
        <a className="glass-circle admin-back" href="/" aria-label="返回主站"><ArrowLeft /></a>
        <div className="floating-tools">
          <ThemeToggle theme={theme} onToggle={onToggleTheme} />
        </div>

        <div className="admin-auth-column">
          <h1 className="brand-title">开发者后台</h1>

          <section className="glass-island admin-login-card" aria-labelledby="admin-login-title">
            <h2 id="admin-login-title">管理员登录</h2>
            <form onSubmit={submit}>
              <label className="field">
                <span>管理员账号</span>
                <input
                  id="admin-username"
                  name="username"
                  autoFocus
                  autoComplete="username"
                  value={username}
                  onChange={event => setUsername(event.target.value)}
                  placeholder="请输入管理员账号"
                  required
                />
              </label>
              <label className="field">
                <span>管理员密码</span>
                <input
                  id="admin-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={event => setPassword(event.target.value)}
                  placeholder="请输入管理员密码"
                  required
                />
              </label>
              {error && <div className="form-error" role="alert">{error}</div>}
              <button type="submit" className="primary-capsule" disabled={busy}>
                {busy ? '正在验证…' : '进入开发者后台'}
              </button>
            </form>
          </section>
        </div>
      </main>
    )
  }

  return (
    <main className="admin-screen">
      <header className="admin-topbar">
        <a className="glass-circle" href="/" aria-label="返回主站"><ArrowLeft /></a>
        <div className="admin-title"><b>开发者后台</b></div>
        <div className="top-actions">
          <ThemeToggle theme={theme} onToggle={onToggleTheme} />
          <button type="button" className="secondary-capsule admin-logout" onClick={() => void logout()} disabled={busy}>
            <LogOut />
            退出
          </button>
        </div>
      </header>

      <nav className="segmented admin-segments" role="tablist" aria-label="管理员功能">
        <button type="button" role="tab" aria-selected={section === 'rooms'} className={section === 'rooms' ? 'active' : ''} onClick={() => setSection('rooms')}>房间调试</button>
        <button type="button" role="tab" aria-selected={section === 'users'} className={section === 'users' ? 'active' : ''} onClick={() => setSection('users')}>注册用户</button>
      </nav>

      {section === 'rooms' ? (
        <AdminRoomsPanel onUnauthorized={unauthorized} refreshKey={roomsRefreshKey} />
      ) : (
        <section className="admin-content" aria-labelledby="users-title">
          <header className="section-head">
            <h2 id="users-title">注册用户</h2>
            <div className="admin-head-actions">
              <span className="beans-pill">{count} 位</span>
              <button type="button" className="glass-circle" aria-label="刷新用户列表" disabled={refreshing} onClick={() => void loadUsers()}>
                <RefreshCw className={refreshing ? 'spinning' : ''} />
              </button>
            </div>
          </header>

          {error && (
            <div className="form-error admin-error" role="alert">
              <span>{error}</span>
              <button type="button" className="text-action" onClick={() => void loadUsers()}>重新加载</button>
            </div>
          )}

          <section className="glass-island admin-invite-card" aria-label="注册邀请码">
            {inviteEditing ? (
              <form className="admin-invite-edit" onSubmit={submitInvite}>
                <label className="field">
                  <span>邀请码</span>
                  <input
                    autoFocus
                    value={inviteDraft}
                    onChange={event => setInviteDraft(event.target.value)}
                    maxLength={64}
                    required
                  />
                </label>
                {inviteError && <div className="form-error" role="alert">{inviteError}</div>}
                <div className="admin-invite-actions">
                  <button type="submit" className="primary-capsule" disabled={inviteBusy}>
                    {inviteBusy ? '正在保存…' : '保存邀请码'}
                  </button>
                  <button type="button" className="secondary-capsule" disabled={inviteBusy} onClick={() => setInviteEditing(false)}>取消</button>
                  <button type="button" className="admin-danger-outline" onClick={openWipe} disabled={wipeBusy}>
                    <Trash2 />
                    清空全部数据
                  </button>
                </div>
              </form>
            ) : (
              <>
                <span className="admin-invite-pill">邀请码 · <b>{inviteCode || INVITE_CODE}</b></span>
                <div className="admin-invite-actions">
                  <button type="button" className="secondary-capsule" onClick={openInviteEdit}>
                    <Pencil />
                    修改邀请码
                  </button>
                  <button type="button" className="admin-danger-outline" onClick={openWipe} disabled={wipeBusy}>
                    <Trash2 />
                    清空全部数据
                  </button>
                </div>
              </>
            )}
          </section>

          {refreshing && users.length === 0 ? (
            <div className="glass-island admin-empty"><RefreshCw className="spinning" /><span>正在载入用户…</span></div>
          ) : !error && users.length === 0 ? (
            <div className="glass-island admin-empty"><UserRound /><span>暂无注册用户</span></div>
          ) : (
            <div className="admin-user-list">
              {users.map(user => (
                <article className="glass-island admin-user-card" key={user.id}>
                  <div className="admin-user-field admin-user-id">
                    <span>用户编号</span>
                    <code>{user.id}</code>
                  </div>
                  <div className="admin-user-field admin-user-name">
                    <span>账号名称</span>
                    <b><i><UserRound /></i>{user.username}</b>
                  </div>
                  <div className="admin-user-field admin-user-password">
                    <span>密码</span>
                    {user.password ? <code>{user.password}</code> : <em>历史加密，重登或重置后可见</em>}
                  </div>
                  <div className="admin-user-field admin-user-created">
                    <span>注册时间</span>
                    <time dateTime={user.createdAt}>{formatCreatedAt(user.createdAt)}</time>
                  </div>
                  <div className="admin-user-action">
                    <button type="button" className="secondary-capsule admin-reset-btn" onClick={() => openReset(user)}>
                      <KeyRound />
                      重置密码
                    </button>
                    <button type="button" className="admin-delete-btn" onClick={() => openDeleteUser(user)}>
                      <Trash2 />
                      清除用户
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {resetTarget && (
        <div className="sheet-scrim" role="presentation" onClick={() => setResetTarget(null)}>
          <form className="bottom-sheet" onSubmit={submitReset} onClick={event => event.stopPropagation()}>
            <div className="sheet-grabber" />
            <header className="sheet-head">
              <h2>重置密码</h2>
              <button type="button" className="glass-circle" aria-label="关闭" onClick={() => setResetTarget(null)}><X /></button>
            </header>
            <p className="admin-reset-target">{resetTarget.username}</p>
            <label className="field">
              <span>新密码</span>
              <input
                autoFocus
                type="text"
                autoComplete="new-password"
                value={resetPassword}
                onChange={event => setResetPassword(event.target.value)}
                placeholder="至少 8 个字符"
                minLength={8}
                required
              />
            </label>
            {resetError && <div className="form-error" role="alert">{resetError}</div>}
            <button type="submit" className="primary-capsule" disabled={resetBusy}>
              {resetBusy ? '正在保存…' : '保存新密码'}
            </button>
            <button type="button" className="secondary-capsule" onClick={() => setResetTarget(null)}>取消</button>
          </form>
        </div>
      )}

      {deleteTarget && (
        <div className="sheet-scrim" role="presentation" onClick={() => !deleteBusy && setDeleteTarget(null)}>
          <div className="bottom-sheet" role="alertdialog" aria-modal="true" aria-labelledby="delete-user-title" onClick={event => event.stopPropagation()}>
            <div className="sheet-grabber" />
            <header className="sheet-head">
              <h2 id="delete-user-title">清除用户</h2>
              <button type="button" className="glass-circle" aria-label="关闭" disabled={deleteBusy} onClick={() => setDeleteTarget(null)}><X /></button>
            </header>
            <p className="admin-wipe-note">
              确认清除用户「<b>{deleteTarget.username}</b>」（编号 {deleteTarget.id}）？清除后该账号将被移除并强制下线，所有会话立即失效，且无法再登录（不可恢复）。
            </p>
            {deleteError && <div className="form-error" role="alert">{deleteError}</div>}
            <button type="button" className="danger-capsule" disabled={deleteBusy} onClick={() => void submitDeleteUser()}>
              {deleteBusy ? '正在清除…' : '确认清除用户'}
            </button>
            <button type="button" className="secondary-capsule" disabled={deleteBusy} onClick={() => setDeleteTarget(null)}>取消</button>
          </div>
        </div>
      )}

      {wipeOpen && (
        <div className="sheet-scrim" role="presentation" onClick={() => !wipeBusy && setWipeOpen(false)}>
          <div className="bottom-sheet" role="alertdialog" aria-modal="true" aria-labelledby="wipe-title" onClick={event => event.stopPropagation()}>
            <div className="sheet-grabber" />
            <header className="sheet-head">
              <h2 id="wipe-title">清空全部数据</h2>
              <button type="button" className="glass-circle" aria-label="关闭" disabled={wipeBusy} onClick={() => setWipeOpen(false)}><X /></button>
            </header>
            <p className="admin-wipe-note">
              将清空所有注册用户、房间、对局与流水记录（不可恢复），大厅恢复为空白，注册邀请码将保持为 <code>{INVITE_CODE}</code>。
            </p>
            {wipeError && <div className="form-error" role="alert">{wipeError}</div>}
            <button type="button" className="danger-capsule" disabled={wipeBusy} onClick={() => void submitWipe()}>
              {wipeBusy ? '正在清空…' : '确认清空全部数据'}
            </button>
            <button type="button" className="secondary-capsule" disabled={wipeBusy} onClick={() => setWipeOpen(false)}>取消</button>
          </div>
        </div>
      )}

      {message && <div className="toast" role="status" aria-live="polite">{message}</div>}
    </main>
  )
}
