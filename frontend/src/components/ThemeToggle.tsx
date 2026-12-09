import { useEffect, useState } from 'react'
import { Moon, Sun } from 'lucide-react'

export type Theme = 'dark' | 'light'

const STORAGE_KEY = 'push-stone-theme'

function readStoredTheme(): Theme {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

/** B 午夜钛黑（dark）与 C 空间雾面（light）双主题，持久化到 localStorage。 */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(readStoredTheme)

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, theme)
    } catch {
      // 隐私模式下写入失败时仅影响本次会话
    }
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#000000' : '#EEF3F9')
  }, [theme])

  return { theme, toggleTheme: () => setTheme(current => (current === 'dark' ? 'light' : 'dark')) }
}

export function ThemeToggle({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
  return (
    <button
      type="button"
      className="glass-circle theme-toggle"
      aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
      onClick={onToggle}
    >
      {theme === 'dark' ? <Sun /> : <Moon />}
    </button>
  )
}
