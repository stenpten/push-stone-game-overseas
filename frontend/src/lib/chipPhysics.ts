const denominations = [
  [1000, 'purple'], [500, 'black'], [100, 'gold'], [50, 'gold'], [25, 'green'],
  [20, 'red'], [10, 'blue'], [5, 'red'], [2, 'blue'], [1, 'ivory'],
] as const

export interface ChipSpec {
  value: (typeof denominations)[number][0]
  color: (typeof denominations)[number][1]
}

const [largest, ...smaller] = denominations
// Find the fewest pieces for each remainder. For example, 40 uses two 20s.
const remainders: Array<{ count: number; chip: (typeof smaller)[number] }> = [{ count: 0, chip: smaller[0] }]
for (let amount = 1; amount < largest[0]; amount++) {
  let best = { count: amount, chip: smaller[smaller.length - 1] }
  for (const chip of smaller) {
    if (chip[0] > amount) continue
    const count = remainders[amount - chip[0]].count + 1
    if (count < best.count) best = { count, chip }
  }
  remainders.push(best)
}

/** A bounded visual representation. The numeric pot remains the source for the exact total. */
export function decomposeAmountToChips(amount: number, maxChips = 16): ChipSpec[] {
  if (!Number.isFinite(amount) || !Number.isFinite(maxChips)) return []
  let rest = Math.max(0, Math.floor(amount))
  const chips: ChipSpec[] = []
  while (rest > 0 && chips.length < Math.floor(maxChips)) {
    const [value, color] = rest >= largest[0] ? largest : remainders[rest].chip
    chips.push({ value, color })
    rest -= value
  }
  return chips
}

export function chipScatter(index: number, seed: number) {
  function sample(channel: number) {
    let hash = Math.imul(seed ^ (index + 1), 0x9e3779b1) ^ Math.imul(channel, 0x85ebca6b)
    hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b)
    return ((hash ^ (hash >>> 16)) >>> 0) / 0x100000000
  }
  // Deal successive pieces around the pile before varying their radius and tilt.
  const angle = index * 2.399963 + sample(1) * .9
  const radius = index === 0 ? .08 : .28 + Math.sqrt(index / 16) * .58 + sample(2) * .12
  return {
    offsetX: Math.cos(angle) * radius * 36,
    offsetY: Math.sin(angle) * radius * 11,
    rotateDeg: (sample(3) - .5) * 100,
  }
}
