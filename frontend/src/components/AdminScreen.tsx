import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { ArrowLeft, DoorOpen, LogOut, RefreshCw, ShieldCheck, UserRound } from 'lucide-react'
import { AdminRequestError, adminApi } from '../services/adminApi'
import type { AdminUser } from '../types'
import { AdminRoomsPanel } from './AdminRoomsPanel'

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

export function AdminScreen() {
  const [authenticated, setAuthenticated] = useState(adminApi.hasToken())
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [users, setUsers] = useState<AdminUser[]>([])
  const [count, setCount] = useState(0)
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [section, setSection] = useState<'users' | 'rooms'>('rooms')

  const loadUsers = useCallback(async (quiet = false) => {
    if (!quiet) setRefreshing(true)
    setError('')
    try {
      const result = await adminApi.users()
      setUsers(result.users)
      setCount(result.count)
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '用户列表加载失败'
      setError(message)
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

  if (!authenticated) {
    return (
      <main className="admin-auth-screen">
        <div className="auth-grain" aria-hidden="true" />
        <a className="admin-back-link" href="/"><ArrowLeft size={16} />返回普通登录</a>
        <section className="admin-login-card" aria-labelledby="admin-login-title">
          <div className="admin-seal"><ShieldCheck size={25} /></div>
          <p className="panel-kicker">PRIVATE ADMINISTRATION</p>
          <h1 id="admin-login-title">开发者后台</h1>
          <p className="admin-intro">用于本地逻辑调试与账号查询。登录凭据不会保存在此设备的长期存储中。</p>
          <form onSubmit={submit}>
            <label htmlFor="admin-username">管理员账号
              <input id="admin-username" name="username" autoFocus autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} placeholder="请输入管理员账号" required />
            </label>
            <label htmlFor="admin-password">管理员密码
              <input id="admin-password" name="password" type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} placeholder="请输入管理员密码" required />
            </label>
            {error && <div className="form-error" role="alert">{error}</div>}
            <button className="primary-btn admin-login-submit" disabled={busy}>{busy ? '正在验证…' : '进入开发者后台'}</button>
          </form>
          <footer>管理入口 · 请妥善保管账号凭据</footer>
        </section>
      </main>
    )
  }

  return (
    <main className="admin-screen">
      <header className="admin-topbar">
        <a className="admin-wordmark" href="/" aria-label="返回推大十普通页面"><span className="small-seal">十</span><span><b>推大十</b><small>ADMIN CONSOLE</small></span></a>
        <div className="admin-heading"><p>开发者后台</p><h1>{section === 'rooms' ? '房间调试' : '注册用户'}</h1></div>
        <button className="ghost-btn admin-logout" type="button" onClick={() => void logout()} disabled={busy}><LogOut size={16} />退出</button>
      </header>

      <nav className="admin-nav" aria-label="管理员功能"><button type="button" className={section === 'rooms' ? 'active' : ''} onClick={() => setSection('rooms')}><DoorOpen size={16} />房间调试</button><button type="button" className={section === 'users' ? 'active' : ''} onClick={() => setSection('users')}><UserRound size={16} />注册用户</button></nav>

      {section === 'rooms' ? <AdminRoomsPanel onUnauthorized={unauthorized} /> : <section className="admin-content" aria-labelledby="users-title">
        <div className="admin-summary">
          <div><span>REGISTERED ACCOUNTS</span><h2 id="users-title">用户名册</h2><p>仅显示账号编号、账号名称与注册时间，不展示密码或其他敏感字段。</p></div>
          <div className="admin-summary-actions"><span className="admin-count"><b>{count}</b><small>注册用户</small></span><button className="ghost-btn" type="button" onClick={() => void loadUsers()} disabled={refreshing}><RefreshCw size={16} className={refreshing ? 'spinning' : ''} />{refreshing ? '刷新中…' : '刷新列表'}</button></div>
        </div>

        {error && <div className="admin-error" role="alert">{error}<button type="button" onClick={() => void loadUsers()}>重新加载</button></div>}

        <div className="admin-user-table-wrap">
          <table className="admin-user-table">
            <thead><tr><th scope="col">用户编号</th><th scope="col">账号名称</th><th scope="col">注册时间</th></tr></thead>
            <tbody>
              {users.map(user => <tr key={user.id}><td data-label="用户编号"><code>{user.id}</code></td><td data-label="账号名称"><span className="admin-user-name"><i><UserRound size={15} /></i>{user.username}</span></td><td data-label="注册时间"><time dateTime={user.createdAt}>{formatCreatedAt(user.createdAt)}</time></td></tr>)}
            </tbody>
          </table>
          {!refreshing && !error && users.length === 0 && <div className="admin-empty"><UserRound size={28} /><b>暂无注册用户</b><span>新用户注册后会显示在这里。</span></div>}
          {refreshing && users.length === 0 && <div className="admin-empty"><RefreshCw className="spinning" size={25} /><b>正在载入用户…</b></div>}
        </div>
      </section>}
    </main>
  )
}
