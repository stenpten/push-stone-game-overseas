import type { ReactNode } from 'react'
import { RotateCw, Smartphone } from 'lucide-react'

export function LandscapeGuard({ children, onLeave }: { children: ReactNode; onLeave: () => void }) {
  return (
    <div className="landscape-guard">
      <div className="landscape-content">{children}</div>
      <section className="landscape-prompt" aria-label="横屏提示">
        <div className="landscape-icon" aria-hidden="true"><Smartphone /><RotateCw /></div>
        <h2>请横握设备</h2>
        <p>旋转屏幕后进入横屏牌桌</p>
        <button type="button" className="secondary-capsule" onClick={onLeave}>返回大厅</button>
      </section>
    </div>
  )
}
