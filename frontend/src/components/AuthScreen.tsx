import { useState, type FormEvent } from 'react'
import { CircleHelp, KeyRound, LogIn, UserRoundPlus } from 'lucide-react'
import { api } from '../services/api'
import type { AuthUser } from '../types'

export function AuthScreen({ onAuthenticated }: { onAuthenticated: (user: AuthUser) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('')
    try {
      const result = mode === 'login'
        ? await api.login(name.trim(), password)
        : await api.register(name.trim(), password, inviteCode.trim())
      if (result.token) api.setToken(result.token)
      api.markSession()
      onAuthenticated(result.user)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '请稍后重试')
    } finally { setBusy(false) }
  }

  return (
    <main className="auth-screen">
      <div className="auth-grain" />
      <section className="brand-panel">
        <div className="cover-copy">
          <h1>推大十</h1>
          <p className="brand-copy">一桌旧友，三门对庄。</p>
        </div>
        <div className="cover-fan" aria-hidden="true">
          <span className="cover-card"><b>A</b><i>♠</i></span>
          <span className="cover-card red"><b>K</b><i>♥</i></span>
          <span className="cover-card"><b>10</b><i>♠</i></span>
          <span className="cover-card back" />
        </div>
      </section>
      <section className="auth-panel-wrap">
        <div className="auth-panel">
          <header>
            <span className="panel-kicker">ENTER THE LOBBY</span>
            <h2>{mode === 'login' ? '进入大厅' : '登记新席'}</h2>
            <p>{mode === 'login' ? '请用你的好友账号查看开放房间' : '仅限收到邀请码的朋友注册'}</p>
          </header>
          <div className="auth-tabs" role="tablist">
            <button className={mode === 'login' ? 'active' : ''} onClick={() => { setMode('login'); setError('') }}><LogIn size={16} />登录</button>
            <button className={mode === 'register' ? 'active' : ''} onClick={() => { setMode('register'); setError('') }}><UserRoundPlus size={16} />注册</button>
          </div>
          <form onSubmit={submit}>
            <label htmlFor="account-name">账号名称<input id="account-name" name="username" autoFocus autoComplete="username" value={name} onChange={e => setName(e.target.value)} placeholder="输入 2–20 个字符" minLength={2} maxLength={20} pattern="[\u3400-\u9FFFA-Za-z0-9_-]{2,20}" title="请输入 2–20 位中文、字母、数字、下划线或短横线" required /></label>
            {mode === 'register' && <p className="name-hint"><CircleHelp size={15} />账号名称可使用中文、字母、数字、下划线或短横线；使用熟悉的名字更方便朋友认出你。</p>}
            <label htmlFor="account-password">密码<input id="account-password" name="password" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={e => setPassword(e.target.value)} placeholder="至少 8 个字符" minLength={8} required /></label>
            {mode === 'register' && <label htmlFor="invite-code">好友邀请码（必填）<div className="input-icon"><KeyRound size={17} aria-hidden="true" /><input id="invite-code" name="inviteCode" autoComplete="off" value={inviteCode} onChange={e => setInviteCode(e.target.value)} placeholder="请输入邀请码" required /></div></label>}
            {error && <div className="form-error" role="alert">{error}</div>}
            <button className="primary-btn auth-submit" disabled={busy}>{busy ? '正在验证…' : mode === 'login' ? '进入房间大厅' : '完成注册并进入大厅'}</button>
          </form>
          <footer>私用牌桌 · 欢乐豆仅作游戏记分<span aria-hidden="true"> · </span><a className="admin-entry-link" href="/admin">管理员查询</a></footer>
        </div>
      </section>
    </main>
  )
}
