import { useEffect, useState } from 'react'
import { Maximize2, Minimize2 } from 'lucide-react'

type FullscreenDocument = Document & {
  webkitFullscreenEnabled?: boolean
  webkitFullscreenElement?: Element | null
  webkitExitFullscreen?: () => Promise<void> | void
}
type FullscreenElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void }

const wechat = () => /MicroMessenger/i.test(navigator.userAgent)
const doc = () => document as FullscreenDocument

/** 仅在浏览器支持 Fullscreen API 时渲染；iOS Safari 非 standalone 下不显示，避免挤占顶栏。 */
export function FullscreenButton({ className = '' }: { className?: string }) {
  const [supported, setSupported] = useState(false)
  const [active, setActive] = useState(false)

  useEffect(() => {
    const current = doc()
    setSupported(!wechat() && Boolean(current.fullscreenEnabled ?? current.webkitFullscreenEnabled))
    const sync = () => setActive(Boolean(current.fullscreenElement ?? current.webkitFullscreenElement))
    sync()
    document.addEventListener('fullscreenchange', sync)
    document.addEventListener('webkitfullscreenchange', sync)
    return () => {
      document.removeEventListener('fullscreenchange', sync)
      document.removeEventListener('webkitfullscreenchange', sync)
    }
  }, [])

  if (!supported) return null

  async function toggle() {
    const current = doc()
    try {
      if (current.fullscreenElement ?? current.webkitFullscreenElement) {
        await (current.exitFullscreen ?? current.webkitExitFullscreen)?.call(current)
        return
      }
      const root = document.documentElement as FullscreenElement
      await (root.requestFullscreen ?? root.webkitRequestFullscreen)?.call(root)
    } catch {
      // Embedded browsers can deny fullscreen even when they expose the API.
    }
  }

  return (
    <button
      type="button"
      className={`glass-circle fullscreen-toggle ${className}`}
      aria-label={active ? '退出全屏' : '全屏'}
      onClick={toggle}
    >
      {active ? <Minimize2 /> : <Maximize2 />}
    </button>
  )
}

/** iOS Safari 非 standalone 时给一行克制提示；其他环境不渲染。 */
export function PwaHint({ className = '' }: { className?: string }) {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const standalone = window.matchMedia('(display-mode: standalone)').matches
      || (navigator as Navigator & { standalone?: boolean }).standalone === true
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    setVisible((ios || wechat()) && !standalone)
  }, [])

  if (!visible) return null
  return <p className={`pwa-hint ${className}`}>{wechat() ? '点右上角 ··· → 在 Safari 中打开，再点分享 → 添加到主屏幕' : 'Safari 点分享 → 添加到主屏幕，可全屏隐藏地址栏'}</p>
}
