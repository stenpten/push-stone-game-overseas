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
  [[24, 91, 'bottom'], [9, 60, 'left'], [9, 40, 'left'], [30, 9, 'top'], [70, 9, 'top'], [91, 40, 'right'], [91, 60, 'right'], [76, 91, 'bottom']],
  [[24, 91, 'bottom'], [9, 60, 'left'], [9, 40, 'left'], [22, 9, 'top'], [50, 9, 'top'], [78, 9, 'top'], [91, 40, 'right'], [91, 60, 'right'], [76, 91, 'bottom']],
  [[50, 91, 'bottom'], [22, 91, 'bottom'], [9, 60, 'left'], [9, 40, 'left'], [22, 9, 'top'], [50, 9, 'top'], [78, 9, 'top'], [91, 40, 'right'], [91, 60, 'right'], [78, 91, 'bottom']],
]

// Leave a gap between the bottom pairs for the pile in short landscape views.
function landscapeSeats(count: number): RingPoint[] {
  const top = count === 10 ? 6 : count >= 8 ? count - 4 : count > 4 ? count - 2 : count
  const lower = count - top
  const seats: RingPoint[] = []
  if (lower === 4) seats.push([26, 81, 'bottom'])
  if (lower) seats.push([9, 81, 'bottom'])
  for (let i = 0; i < top; i++) seats.push([50 + (i - (top - 1) / 2) * Math.min(24, 100 / top), 21, 'top'])
  if (lower) seats.push([91, 81, 'bottom'])
  if (lower === 4) seats.push([74, 81, 'bottom'])
  return seats
}

export function computeRingSeats(count: number, orientation: Orientation): RingSeatCoord[] {
  const total = Number.isFinite(count) ? Math.max(0, Math.min(10, Math.trunc(count))) : 0
  const points = orientation === 'portrait' ? portrait[total] : landscapeSeats(total)
  return points.map(([x, y, side]) => ({ x, y, side }))
}
