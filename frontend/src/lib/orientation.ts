import { useEffect, useState } from 'react'

export type Orientation = 'portrait' | 'landscape'

const QUERY = '(orientation: landscape)'

/** 竖屏 / 横屏判定：竖屏走 3-3-3 弧形牌桌，横屏走 5-2-2 宽屏牌桌。 */
export function useOrientation(): Orientation {
  const [orientation, setOrientation] = useState<Orientation>(() =>
    typeof window !== 'undefined' && window.matchMedia(QUERY).matches ? 'landscape' : 'portrait')

  useEffect(() => {
    const media = window.matchMedia(QUERY)
    const update = () => setOrientation(media.matches ? 'landscape' : 'portrait')
    update()
    if (media.addEventListener) media.addEventListener('change', update)
    else media.addListener(update)
    window.visualViewport?.addEventListener('resize', update)
    return () => {
      if (media.removeEventListener) media.removeEventListener('change', update)
      else media.removeListener(update)
      window.visualViewport?.removeEventListener('resize', update)
    }
  }, [])

  return orientation
}

export interface SeatDistribution {
  top: number
  left: number
  right: number
  capacity: number
}

/**
 * 把「除自己以外的座位」分配到 顶部 / 左侧 / 右侧。
 * 竖屏：上 3 + 左 3 + 右 3；横屏：上 5 + 左 2 + 右 2。两者容量都是 9，10 人满座零溢出。
 */
export function distributeSeats(count: number, orientation: Orientation): SeatDistribution {
  const topCap = orientation === 'landscape' ? 5 : 3
  const sideCap = orientation === 'landscape' ? 2 : 3
  const capacity = topCap + sideCap * 2
  const total = Math.max(0, Math.min(count, capacity))
  const top = Math.min(topCap, total)
  const rest = total - top
  const left = Math.min(sideCap, Math.ceil(rest / 2))
  return { top, left, right: rest - left, capacity }
}
