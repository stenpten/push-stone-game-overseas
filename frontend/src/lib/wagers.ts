import type { NiuniuState, ZhajinhuaState } from '../types'

type PokerState = ZhajinhuaState | NiuniuState
export type Wager = { key: string; id: string; amount: number }

function niuniuWagers(state: NiuniuState): Wager[] {
  return state.seats.flatMap(seat => seat.inRound && seat.playerId !== state.bankerId && seat.betMultiplier
    ? [{ key: seat.playerId, id: seat.playerId, amount: state.config.baseScore * seat.betMultiplier * (state.bankerMultiplier ?? 1) }]
    : [])
}

export function tableChipTotal(state: PokerState) {
  if (state.gameType === 'zhajinhua') return state.pot
  return niuniuWagers(state).reduce((total, wager) => total + wager.amount, 0)
}

export function roundWagers(state: PokerState): Wager[] {
  if (state.gameType === 'niuniu') return niuniuWagers(state)
  const antes = state.seats.filter(seat => seat.inRound).map(seat => ({
    key: 'ante:' + seat.playerId, id: seat.playerId, amount: state.config.baseScore,
  }))
  const actions = state.actions.flatMap((action) =>
    (action.type === 'call' || action.type === 'raise' || action.type === 'compare') && action.amount && action.amount > 0
      ? [{ key: `${state.roomId}:${state.round}:${action.actionId}`, id: action.playerId, amount: action.amount }]
      : [])
  return [...antes, ...actions]
}

export function newWagers(state: PokerState, previous: PokerState): Wager[] {
  const sameRound = state.round === previous.round
  const finalAction = state.phase === 'settled' && sameRound &&
    (previous.phase === 'betting_turn' || previous.phase === 'player_bet')
  // A final wager may be delivered in the first reveal or settlement snapshot.
  if (!finalAction && state.phase !== 'betting_turn' && state.phase !== 'player_bet' && state.phase !== 'show_cards') return []
  const continuing = sameRound && previous.phase !== 'waiting' && previous.phase !== 'settled'
  const existing = new Set(continuing ? roundWagers(previous).map(wager => wager.key) : [])
  return roundWagers(state).filter(wager => !existing.has(wager.key))
}

// Largest remainders, with one guaranteed piece per paid player.
export function distributeChips(weights: number[], pieces: number) {
  const total = weights.reduce((a, b) => a + b, 0)
  if (!total) return []
  const shares = weights.map(weight => Math.max(0, pieces - weights.length) * weight / total)
  const counts = shares.map(n => 1 + Math.floor(n))
  const order = shares.map((share, i) => ({ i, remainder: share % 1 })).sort((a, b) => b.remainder - a.remainder)
  const extra = pieces - counts.reduce((a, b) => a + b, 0)
  for (let i = 0; i < extra; i++) counts[order[i].i]++
  return counts
}
