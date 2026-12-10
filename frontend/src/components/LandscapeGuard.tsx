import type { ReactNode } from 'react'

/**
 * 响应式牌桌外壳：只负责撑满可视区并避让灵动岛 / 手势条，
 * 不再在竖屏下弹出「请旋转手机」遮挡页面。
 */
export function LandscapeGuard({ children }: { children: ReactNode }) {
  return <div className="table-shell">{children}</div>
}
