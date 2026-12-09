import { useState, type FormEvent } from 'react'
import { api } from '../services/api'
import type { AuthUser, Card } from '../types'
import { MusicToggle } from './MusicControl'
import { PlayingCard } from './PlayingCard'
import { ThemeToggle, type Theme } from './ThemeToggle'

const fanCards: Card[] = [
  { id: 'club-3', rank: 3, suit: 'club' },
  { id: 'spade-9', rank: 9, suit: 'spade' },
  { id: 'heart-6', rank: 6, suit: 'heart' },
  { id: 'diamond-6', rank: 6, suit: 'diamond' },
]

export function AuthScreen({
  onAuthenticated,
  theme,
  onToggleTheme,
}: {
  onAuthenticated: (user: AuthUser) => void
  theme: Theme
  onToggleTheme: () => void
}) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const result = mode === 'login'
        ? await api.login(name.trim(), password)
        : await api.register(name.trim(), password, inviteCode.trim())
      if (result.token) api.setToken(result.token)
      api.markSession()
      onAuthenticated(result.user)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '请稍后重试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="auth-screen">
      <div className="floating-tools">
        <ThemeToggle theme={theme} onToggle={onToggleTheme} />
        <MusicToggle />
      </div>

      <div className="auth-column">
        <div className="cover-fan" aria-hidden="true">
          {fanCards.map(card => (
            <div className="fan-card" key={card.id}>
              <PlayingCard card={card} />
            </div>
          ))}
        </div>

        <h1 className="brand-title">推大十</h1>

        <section className="glass-island auth-panel">
          <div className="segmented auth-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'active' : ''} onClick={() => { setMode('login'); setError('') }}>登录</button>
            <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'active' : ''} onClick={() => { setMode('register'); setError('') }}>注册</button>
          </div>

          <form onSubmit={submit}>
            <label className="field">
              <span>账号名称</span>
              <input
                id="account-name"
                name="username"
                autoFocus
                autoComplete="username"
                value={name}
                onChange={event => setName(event.target.value)}
                placeholder="输入你的好友昵称"
                minLength={2}
                maxLength={20}
                pattern="[\u3400-\u9FFFA-Za-z0-9_-]{2,20}"
                title="请输入 2–20 位中文、字母、数字、下划线或短横线"
                required
              />
            </label>
            <label className="field">
              <span>密码</span>
              <input
                id="account-password"
                name="password"
                type="password"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={event => setPassword(event.target.value)}
                placeholder="至少 8 个字符"
                minLength={8}
                required
              />
            </label>
            {mode === 'register' && (
              <label className="field">
                <span>好友邀请码</span>
                <input
                  id="invite-code"
                  name="inviteCode"
                  autoComplete="off"
                  value={inviteCode}
                  onChange={event => setInviteCode(event.target.value)}
                  placeholder="请输入邀请码"
                  required
                />
              </label>
            )}
            {error && <div className="form-error" role="alert">{error}</div>}
            <button type="submit" className="primary-capsule" disabled={busy}>
              {busy ? '正在验证…' : mode === 'login' ? '进入房间大厅' : '完成注册并进入大厅'}
            </button>
          </form>
        </section>

        <a className="admin-entry-link" href="/admin">管理员查询</a>
      </div>
    </main>
  )
}
