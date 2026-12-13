import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { chipSoundEnabled, playChipSweep, playChipToss, setChipAudioVoiceActive, setChipSoundEnabled, unlockChipAudio } from '../lib/chipAudio'
import { chipScatter, decomposeAmountToChips, type ChipSpec } from '../lib/chipPhysics'
import { distributeChips, newWagers, roundWagers, tableChipTotal, type Wager } from '../lib/wagers'
import type { NiuniuState, ZhajinhuaState } from '../types'

type PokerState = ZhajinhuaState | NiuniuState
type Point = { x: number; y: number }


interface Props {
  state: PokerState
  voiceActive: boolean
}

interface Flight {
  id: number
  chip: ChipSpec
  frames: Keyframe[]
  delay: number
  duration: number
}
interface Volley {
  id: number
  flights: Flight[]
  incoming: Wager[]
  heldPot: number
}

const palettes: Record<ChipSpec['color'], [string, string, string]> = {
  ivory: ['#efe8d9', '#a99b82', '#42392e'],
  blue: ['#3266b7', '#19396c', '#f2f6ff'],
  red: ['#c2444e', '#702732', '#fff2df'],
  green: ['#25896d', '#115747', '#f5ffe7'],
  gold: ['#dfb25d', '#916530', '#39250e'],
  black: ['#3b4047', '#14161a', '#f8ead5'],
  purple: ['#754ba4', '#412763', '#ffe5ac'],
}


function Chip({ chip }: { chip: ChipSpec }) {
  const [face, edge, ink] = palettes[chip.color]
  return (
    <svg className="tbl-chip" viewBox="0 0 36 30" aria-hidden="true">
      <ellipse cx="18" cy="16" rx="16.5" ry="12" fill={edge} />
      <ellipse cx="18" cy="13" rx="16.5" ry="12" fill={face} stroke={edge} strokeWidth=".8" />
      <ellipse cx="18" cy="13" rx="14" ry="10" fill="none" stroke={ink} strokeWidth="2" strokeDasharray="3.8 4" />
      <ellipse cx="18" cy="13" rx="10.1" ry="7.7" fill={edge} fillOpacity=".35" stroke={ink} strokeOpacity=".63" strokeWidth=".7" />
      <text x="18" y="13.5" fill={ink} textAnchor="middle" dominantBaseline="central"
        fontFamily="system-ui, sans-serif" fontWeight="800" fontSize={chip.value === 1000 ? 6.8 : 8.5}>{chip.value}</text>
    </svg>
  )
}

export function ChipSoundToggle() {
  const [enabled, setEnabled] = useState(chipSoundEnabled)
  return (
    <button className="tbl-chip-sound" type="button" role="switch" aria-checked={enabled} aria-label="筹码音效"
      onClick={() => {
        setChipSoundEnabled(!enabled)
        setEnabled(!enabled)
        if (!enabled) unlockChipAudio()
      }}>
      <span>筹码音效</span><span className="tbl-chip-sound-state">{enabled ? '开' : '关'}</span>
    </button>
  )
}

function pileChips(state: PokerState, total: number, incoming: Wager[] = []): ChipSpec[] {
  if (total <= 0) return []
  const pending = new Set(incoming.map(wager => wager.key))
  const chips: ChipSpec[] = []
  let rest = total - incoming.reduce((sum, wager) => sum + wager.amount, 0)
  // Preserve the individual wagers in the pile so adding a bet adds pieces,
  // even when the combined amount could be exchanged for a single chip.
  for (const wager of roundWagers(state)) {
    if (pending.has(wager.key)) continue
    const amount = Math.min(rest, wager.amount)
    chips.push(...decomposeAmountToChips(amount, Math.min(4, 16 - chips.length)))
    rest -= amount
    if (rest <= 0 || chips.length >= 16) break
  }
  return [...chips, ...decomposeAmountToChips(rest, 16 - chips.length)]
}

function flightFrames(from: Point, to: Point, rotation: number, height: number, sweep: boolean): Keyframe[] {
  const lift = Math.min(height * .24, 51, Math.min(from.y, to.y) + 16)
  return Array.from({ length: 13 }, (_, step) => {
    const time = step / 12
    const x = from.x + (to.x - from.x) * time
    const y = from.y + (to.y - from.y) * time - 4 * lift * time * (1 - time)
    return {
      transform: `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%) rotate(${rotation * time}deg) scale(${1 + .14 * Math.sin(time * Math.PI)})`,
      opacity: sweep ? Math.min(1, (1 - time) * 6) : Math.min(1, time * 9),
    }
  })
}

function FlyingChip({ flight }: { flight: Flight }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const animation = ref.current?.animate?.(flight.frames, {
      delay: flight.delay, duration: flight.duration, fill: 'both',
    })
    return () => animation?.cancel()
  }, [flight])

  return <span className="tbl-chip-flight" ref={ref}><Chip chip={flight.chip} /></span>
}

function RoomChips({ state, voiceActive }: Props) {
  const layer = useRef<HTMLDivElement>(null)
  const pile = useRef<HTMLDivElement>(null)
  const snapshot = useRef(state)
  const serial = useRef(0)
  const timers = useRef(new Map<number, number>())
  const [volleys, setVolleys] = useState<Volley[]>([])

  useEffect(() => {
    window.addEventListener('pointerdown', unlockChipAudio, { passive: true })
    window.addEventListener('touchend', unlockChipAudio, { passive: true })
    window.addEventListener('click', unlockChipAudio)
    window.addEventListener('keydown', unlockChipAudio)
    const pending = timers.current
    return () => {
      window.removeEventListener('pointerdown', unlockChipAudio)
      window.removeEventListener('touchend', unlockChipAudio)
      window.removeEventListener('click', unlockChipAudio)
      window.removeEventListener('keydown', unlockChipAudio)
      pending.forEach(timer => window.clearTimeout(timer))
      pending.clear()
    }
  }, [])
  useEffect(() => {
    setChipAudioVoiceActive(voiceActive)
    return () => setChipAudioVoiceActive(false)
  }, [voiceActive])

  useLayoutEffect(() => {
    const board = layer.current
    if (!board) return
    let size = board.getBoundingClientRect()
    const cancelOnResize = () => {
      const next = board.getBoundingClientRect()
      if (size.width === next.width && size.height === next.height) return
      size = next
      timers.current.forEach(timer => window.clearTimeout(timer))
      timers.current.clear()
      setVolleys([])
    }
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(cancelOnResize) : undefined
    observer?.observe(board)
    window.addEventListener('resize', cancelOnResize)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', cancelOnResize)
    }
  }, [])

  useLayoutEffect(() => {
    const previous = snapshot.current
    snapshot.current = state
    if (previous === state) return
    const sweep = state.phase === 'settled' && (previous.phase !== 'settled' || state.round !== previous.round)
    const wagers = newWagers(state, previous)
    const reset = sweep || state.round !== previous.round || state.phase === 'waiting' || state.phase === 'dissolved'
    if (reset) {
      timers.current.forEach(timer => window.clearTimeout(timer))
      timers.current.clear()
      setVolleys(current => current.length ? [] : current)
    }
    const destinations = !sweep ? [] : (state.roundResults ?? []).map(row => ({
      id: row.userId, weight: 'potAward' in row ? Number(row.potAward) : row.net,
    })).filter(row => row.weight > 0)
    const bounds = layer.current?.getBoundingClientRect()
    const pileBounds = pile.current?.getBoundingClientRect()
    if ((!wagers.length && !destinations.length) || !bounds || !pileBounds || !bounds.width || !bounds.height) return

    const center = { x: pileBounds.left - bounds.left, y: pileBounds.top - bounds.top }
    const pointFor = (id: string) => {
      const table = layer.current?.closest('.tbl')
      const seat = id === state.selfId ? table?.querySelector('.tbl-dock')
        : Array.from(table?.querySelectorAll<HTMLElement>('[data-player-id]') ?? []).find(el => el.dataset.playerId === id)
      const rect = (seat?.querySelector('.tbl-avatar') ?? seat)?.getBoundingClientRect()
      return rect && { x: rect.left + rect.width / 2 - bounds.left, y: rect.top + rect.height / 2 - bounds.top }
    }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches || typeof Element.prototype.animate !== 'function'
    const sweptAmount = sweep ? tableChipTotal(state) || (previous.round === state.round ? tableChipTotal(previous) : 0) : 0

    function enqueue(flights: Flight[], incoming: Wager[] = [], heldPot = 0, after?: () => void) {
      const id = serial.current++
      setVolleys(current => [...current, { id, flights, incoming, heldPot }])
      timers.current.set(id, window.setTimeout(() => {
        timers.current.delete(id)
        setVolleys(current => current.filter(volley => volley.id !== id))
        after?.()
      }, Math.max(...flights.map(f => f.delay + f.duration))))
    }

    function collect() {
      const targets = destinations.flatMap(({ id, weight }) => {
        const point = pointFor(id)
        return point ? [{ point, weight }] : []
      })
      const chips = pileChips(state, sweptAmount)
      if (!targets.length || !chips.length) return
      // Give each winner a visible chip even when the display uses one high denomination.
      const count = Math.max(chips.length, targets.length * 2)
      const counts = distributeChips(targets.map(t => t.weight), count)
      const points = targets.flatMap((t, i) => Array<Point>(counts[i]).fill(t.point))
      playChipSweep()
      if (reduced) return
      const flights = Array.from({ length: count }, (_, index) => {
        const { offsetX, offsetY, rotateDeg } = chipScatter(index, state.round)
        const from = { x: center.x + offsetX, y: center.y + offsetY }
        const to = points[index]
        return { id: serial.current++, chip: chips[index % chips.length], delay: index % 6 * 10, duration: 380,
          frames: flightFrames(from, to, rotateDeg, height, true) }
      })
      enqueue(flights)
    }

    const height = bounds.height
    const flights: Flight[] = []
    const incoming: Wager[] = []
    for (const wager of wagers) {
      const from = pointFor(wager.id)
      if (!from) continue
      const chips = decomposeAmountToChips(wager.amount, 4)
      if (!chips.length) continue
      incoming.push(wager)
      chips.forEach((chip, index) => {
        const { offsetX, offsetY, rotateDeg } = chipScatter(flights.length % 16, state.round)
        const to = { x: center.x + offsetX, y: center.y + offsetY }
        flights.push({ id: serial.current++, chip, delay: index * 12, duration: 300,
          frames: flightFrames(from, to, rotateDeg, height, false) })
      })
    }
    if (flights.length) playChipToss(flights.length, reduced ? 0 : .28)
    if (flights.length && !reduced) enqueue(flights, incoming, sweptAmount, sweep ? collect : undefined)
    else if (sweep) collect()
  }, [state])

  const active = state.phase !== 'waiting' && state.phase !== 'settled' && state.phase !== 'dissolved'
  const total = active ? tableChipTotal(state) : state.phase === 'settled' ? Math.max(0, ...volleys.map(volley => volley.heldPot)) : 0
  const chips = pileChips(state, total, volleys.flatMap(volley => volley.incoming))
  return (
    <div className="tbl-chip-layer" aria-hidden="true" ref={layer}>
      <div className="tbl-chip-pile" ref={pile}>
        {chips.map((chip, index) => {
          const { offsetX, offsetY, rotateDeg } = chipScatter(index, state.round)
          const style = { '--chip-x': offsetX + 'px', '--chip-y': offsetY + 'px', '--chip-angle': rotateDeg + 'deg' } as CSSProperties
          return <span key={index} style={style}><Chip chip={chip} /></span>
        })}
      </div>
      {volleys.flatMap(volley => volley.flights.map(flight => <FlyingChip key={flight.id} flight={flight} />))}
    </div>
  )
}

export function PokerChips(props: Props) {
  return <RoomChips key={props.state.roomId} {...props} />
}
