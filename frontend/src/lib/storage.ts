// A restricted WebView may throw even when reading window.localStorage.
function safeStorage(key: 'localStorage' | 'sessionStorage') {
  const memory = new Map<string, string | null>()
  return {
    getItem(name: string) {
      if (memory.has(name)) return memory.get(name) ?? null
      try { return window[key].getItem(name) } catch { return null }
    },
    setItem(name: string, value: string) {
      try { window[key].setItem(name, value); memory.delete(name) }
      catch { memory.set(name, value) }
    },
    removeItem(name: string) {
      try { window[key].removeItem(name); memory.delete(name) }
      catch { memory.set(name, null) }
    },
  }
}

export const preferences = safeStorage('localStorage')
export const session = safeStorage('sessionStorage')
