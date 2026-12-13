import { preferences } from '../lib/storage'
import { useEffect, useState } from 'react'
import { Moon, Sparkles, Sun } from 'lucide-react'

export type Theme = 'light' | 'dark' | 'emerald'

const STORAGE_KEY = 'push-stone-theme'

/** 循环顺序：空间雾面浅色 → 午夜钛黑 → 永利翡翠金 → 回到浅色。 */
const NEXT_THEME: Record<Theme, Theme> = { light: 'dark', dark: 'emerald', emerald: 'light' }

const THEME_COLORS: Record<Theme, string> = { light: '#EEF2F7', dark: '#080A0F', emerald: '#061812' }

const NEXT_LABELS: Record<Theme, string> = {
  light: '切换到午夜钛黑主题',
  dark: '切换到永利翡翠金主题',
  emerald: '切换到空间雾面浅色主题',
}

function readStoredTheme(): Theme {
  try {
    const stored = preferences.getItem(STORAGE_KEY)
    return stored === 'dark' || stored === 'emerald' ? stored : 'light'
  } catch {
    return 'light'
  }
}

/** 三套主题：C 空间雾面（light，默认）/ B 午夜钛黑（dark）/ 永利翡翠金丝绒（emerald），持久化到 localStorage。 */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(readStoredTheme)

  useEffect(() => {
    try {
      preferences.setItem(STORAGE_KEY, theme)
    } catch {
      // 隐私模式下写入失败时仅影响本次会话
    }
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', THEME_COLORS[theme])
  }, [theme])

  return { theme, toggleTheme: () => setTheme(current => NEXT_THEME[current]) }
}

export function ThemeToggle({ theme, onToggle, showLabel = false }: { theme: Theme; onToggle: () => void; showLabel?: boolean }) {
  const label = NEXT_LABELS[theme]

  return (
    <button type="button" className="glass-circle theme-toggle" aria-label={label} title={label} onClick={onToggle}>
      {theme === 'light' ? <Moon /> : theme === 'dark' ? <Sparkles /> : <Sun />}
      {showLabel && <span className="control-label" aria-hidden="true">主题</span>}
    </button>
  )
}
