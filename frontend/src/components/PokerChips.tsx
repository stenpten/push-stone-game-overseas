import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { chipSoundEnabled, playChipSweep, playChipToss, setChipAudioVoiceActive, setChipSoundEnabled, unlockChipAudio } from '../lib/chipAudio'
import { chipScatter, decomposeAmountToChips, type ChipSpec } from '../lib/chipPhysics'
import type { RingSeatCoord } from '../lib/ringLayout'
import type { NiuniuState, ZhajinhuaState } from '../types'

type PokerState = ZhajinhuaState | NiuniuState
type Point = Pick<RingSeatCoord, 'x' | 'y'>
type Wager = { key: string; id: string; amount: number }

interface Props {
  state: PokerState
  seats: ReadonlyMap<string, Point>
  voiceActive: boolean
}

interface Flight {
  id: number
  chip: ChipSpec
  frames: Keyframe[]
  delay: number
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

const heroPoint = { x: 50, y: 96 }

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

function niuniuWagers(state: NiuniuState): Wager[] {
  return state.seats.flatMap(seat => seat.inRound && seat.playerId !== state.bankerId && seat.betMultiplier
    ? [{ key: seat.playerId, id: seat.playerId, amount: state.config.baseScore * seat.betMultiplier * (state.bankerMultiplier ?? 1) }]
    : [])
}

export function tableChipTotal(state: PokerState) {
  if (state.gameType === 'zhajinhua') return state.pot
  return niuniuWagers(state).reduce((total, wager) => total + wager.amount, 0)
}

function roundWagers(state: PokerState): Wager[] {
  if (state.gameType === 'niuniu') return niuniuWagers(state)
  const antes = state.seats.filter(seat => seat.inRound).map(seat => ({
    key: 'ante:' + seat.playerId, id: seat.playerId, amount: state.config.baseScore,
  }))
  const actions = state.actions.flatMap((action, index) =>
    (action.type === 'call' || action.type === 'raise' || action.type === 'compare') && action.amount && action.amount > 0
      ? [{ key: 'action:' + index, id: action.playerId, amount: action.amount }]
      : [])
  return [...antes, ...actions]
}

function newWagers(state: PokerState, previous: PokerState): Wager[] {
  const sameRound = state.round === previous.round
  const finalAction = state.phase === 'settled' && sameRound &&
    (previous.phase === 'betting_turn' || previous.phase === 'player_bet')
  // A final wager may be delivered in the first reveal or settlement snapshot.
  if (!finalAction && state.phase !== 'betting_turn' && state.phase !== 'player_bet' && state.phase !== 'show_cards') return []
  const continuing = sameRound && previous.phase !== 'waiting' && previous.phase !== 'settled'
  const existing = new Set(continuing ? roundWagers(previous).map(wager => wager.key) : [])
  return roundWagers(state).filter(wager => !existing.has(wager.key))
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
      delay: flight.delay, duration: 620, fill: 'both',
    })
    return () => animation?.cancel()
  }, [flight])

  return <span className="tbl-chip-flight" ref={ref}><Chip chip={flight.chip} /></span>
}

function RoomChips({ state, seats, voiceActive }: Props) {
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
    const destinations = !sweep ? [] : state.gameType === 'zhajinhua' ? state.winnerIds ?? []
      : (state.roundResults ?? []).filter(result => result.net > 0).map(result => result.userId)
    const bounds = layer.current?.getBoundingClientRect()
    const pileBounds = pile.current?.getBoundingClientRect()
    if ((!wagers.length && !destinations.length) || !bounds || !pileBounds || !bounds.width || !bounds.height) return

    const center = { x: pileBounds.left - bounds.left, y: pileBounds.top - bounds.top }
    const pointFor = (id: string) => {
      const point = id === state.selfId ? heroPoint : seats.get(id)
      return point && { x: point.x * bounds.width / 100, y: point.y * bounds.height / 100 }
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
      }, 745))
    }

    function collect() {
      const targets = destinations.map(pointFor).filter((point): point is Point => point !== undefined)
      const chips = pileChips(state, sweptAmount)
      if (!targets.length || !chips.length) return
      // Give each winner a visible chip even when the display uses one high denomination.
      const count = Math.max(chips.length, targets.length)
      playChipSweep()
      if (reduced) return
      const flights = Array.from({ length: count }, (_, index) => {
        const { offsetX, offsetY, rotateDeg } = chipScatter(index, state.round)
        const from = { x: center.x + offsetX, y: center.y + offsetY }
        const to = targets[index % targets.length]
        return { id: serial.current++, chip: chips[index % chips.length], delay: index % 6 * 19,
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
        flights.push({ id: serial.current++, chip, delay: index * 32,
          frames: flightFrames(from, to, rotateDeg, height, false) })
      })
    }
    if (flights.length) playChipToss(flights.length, reduced ? 0 : .57)
    if (flights.length && !reduced) enqueue(flights, incoming, sweptAmount, sweep ? collect : undefined)
    else if (sweep) collect()
  }, [state, seats])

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
