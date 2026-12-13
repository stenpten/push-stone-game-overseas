import { useEffect, useMemo, useReducer } from 'react'
import { getServerNow } from '../services/socket'
import type { GameState } from '../types'

export function useCountdown(state: GameState) {
  const [, tick] = useReducer(n => n + 1, 0)
  const deadline = useMemo(() => {
    if (state.phaseDeadline !== undefined) return state.phaseDeadline
    const ms = 'remainingMs' in state ? state.remainingMs : state.countdown === null ? null : state.countdown * 1000
    return ms === null ? null : getServerNow() + ms
  }, [state])
  useEffect(() => {
    if (deadline == null) return
    const timer = window.setInterval(tick, 100)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [deadline])
  return deadline == null ? null : Math.max(0, deadline - getServerNow())
}
