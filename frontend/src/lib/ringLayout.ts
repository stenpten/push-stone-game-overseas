import type { Orientation } from './orientation'

export interface RingSeatCoord {
  x: number
  y: number
  side: 'top' | 'left' | 'right' | 'bottom'
}

type RingPoint = readonly [number, number, RingSeatCoord['side']]

// Clockwise from the Hero Dock. Each row reserves the space a revealed hand needs
// on the felt as well as space for the seat itself.
const portrait: readonly (readonly RingPoint[])[] = [
  [],
  [[50, 9, 'top']],
  [[31, 12, 'top'], [69, 12, 'top']],
  [[10, 47, 'left'], [50, 9, 'top'], [90, 47, 'right']],
  [[10, 49, 'left'], [30, 12, 'top'], [70, 12, 'top'], [90, 49, 'right']],
  [[9, 43, 'left'], [27, 10, 'top'], [50, 8, 'top'], [73, 10, 'top'], [91, 43, 'right']],
  [[24, 89, 'bottom'], [10, 44, 'left'], [30, 12, 'top'], [70, 12, 'top'], [90, 44, 'right'], [76, 89, 'bottom']],
  [[24, 89, 'bottom'], [10, 44, 'left'], [26, 12, 'top'], [50, 9, 'top'], [74, 12, 'top'], [90, 44, 'right'], [76, 89, 'bottom']],
  [[24, 91, 'bottom'], [8.5, 60, 'left'], [9, 41, 'left'], [30, 10, 'top'], [70, 10, 'top'], [91, 41, 'right'], [91.5, 60, 'right'], [76, 91, 'bottom']],
  [[24, 91, 'bottom'], [8.5, 60, 'left'], [9, 41, 'left'], [26, 10, 'top'], [50, 8, 'top'], [74, 10, 'top'], [91, 41, 'right'], [91.5, 60, 'right'], [76, 91, 'bottom']],
]

const landscape: readonly (readonly RingPoint[])[] = [
  [],
  [[50, 15, 'top']],
  [[34, 18, 'top'], [66, 18, 'top']],
  [[12, 62, 'left'], [50, 15, 'top'], [88, 62, 'right']],
  [[12, 62, 'left'], [34, 16, 'top'], [66, 16, 'top'], [88, 62, 'right']],
  [[8, 62, 'left'], [29, 19, 'top'], [50, 15, 'top'], [71, 19, 'top'], [92, 62, 'right']],
  [[8, 65, 'left'], [27.5, 21, 'top'], [42, 15, 'top'], [58, 15, 'top'], [72.5, 21, 'top'], [92, 65, 'right']],
  [[8, 65, 'left'], [27.5, 21, 'top'], [38.5, 17, 'top'], [50, 15, 'top'], [61.5, 17, 'top'], [72.5, 21, 'top'], [92, 65, 'right']],
  [[14, 80, 'left'], [8, 40, 'left'], [27.5, 21, 'top'], [42, 15, 'top'], [58, 15, 'top'], [72.5, 21, 'top'], [92, 40, 'right'], [86, 80, 'right']],
  [[14, 80, 'left'], [8, 40, 'left'], [27.5, 21, 'top'], [38.5, 17, 'top'], [50, 15, 'top'], [61.5, 17, 'top'], [72.5, 21, 'top'], [92, 40, 'right'], [86, 80, 'right']],
]

export function computeRingSeats(count: number, orientation: Orientation): RingSeatCoord[] {
  const layouts = orientation === 'portrait' ? portrait : landscape
  const total = Number.isFinite(count) ? Math.max(0, Math.min(9, Math.trunc(count))) : 0
  return layouts[total].map(([x, y, side]) => ({ x, y, side }))
}
