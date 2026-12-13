import { distributeChips, newWagers } from '../frontend/src/lib/wagers'
import type { ZhajinhuaState } from '../frontend/src/types'
import assert from 'node:assert/strict'
import test from 'node:test'
import { playChipSweep, playChipToss, unlockChipAudio } from '../frontend/src/lib/chipAudio'
import { chipScatter, decomposeAmountToChips } from '../frontend/src/lib/chipPhysics'
import { orderNiuniuRevealedCards } from '../frontend/src/lib/niuniuCards'
import { computeRingSeats } from '../frontend/src/lib/ringLayout'
import type { CardView } from '../frontend/src/types'

test('decomposes amounts into ceramic denominations and handles empty inputs', () => {
  assert.deepEqual(decomposeAmountToChips(0), [])
  assert.deepEqual(decomposeAmountToChips(-5), [])
  assert.deepEqual(decomposeAmountToChips(Infinity), [])
  assert.deepEqual(decomposeAmountToChips(8), [
    { value: 5, color: 'red' }, { value: 2, color: 'blue' }, { value: 1, color: 'ivory' },
  ])
  assert.deepEqual(decomposeAmountToChips(40, 2).map(chip => chip.value), [20, 20])
  const amount = 1688
  assert.equal(decomposeAmountToChips(amount).reduce((sum, chip) => sum + chip.value, 0), amount)
})

test('bounds large pots and assigns each denomination its color', () => {
  assert.equal(decomposeAmountToChips(8_000_000).length, 16)
  assert.equal(decomposeAmountToChips(8_000_000, 4).length, 4)
  assert.deepEqual(decomposeAmountToChips(8_000_000, 0), [])
  for (const [amount, color] of [
    [1, 'ivory'], [2, 'blue'], [5, 'red'], [10, 'blue'], [20, 'red'], [25, 'green'],
    [50, 'gold'], [100, 'gold'], [500, 'black'], [1000, 'purple'],
  ] as const) {
    assert.deepEqual(decomposeAmountToChips(amount), [{ value: amount, color }])
  }
})

test('chip scatter is repeatable for the same round and varies across pieces and rounds', () => {
  const pile = Array.from({ length: 16 }, (_, index) => chipScatter(index, 123))
  assert.deepEqual(pile, pile.map((_, index) => chipScatter(index, 123)))
  assert.equal(new Set(pile.map(chip => chip.offsetX)).size, 16)
  assert.notDeepEqual(pile[1], chipScatter(1, 124))
  assert.ok(pile.every(chip => Math.abs(chip.offsetX) < 36 && Math.abs(chip.offsetY) < 11))
})

test('chip audio safely does nothing in Node without a browser audio context', () => {
  assert.doesNotThrow(() => {
    unlockChipAudio()
    playChipToss(4)
    playChipSweep()
  })
})

test('all ring layouts fit the compact play area with separated clockwise seat centers', () => {
  for (const [orientation, width, height, minDistance] of [
    ['portrait', 359, 375, 68],
    ['landscape', 820, 153, 63],
  ] as const) {
    assert.deepEqual(computeRingSeats(0, orientation), [])
    assert.equal(computeRingSeats(10, orientation).length, 10)
    for (let count = 1; count <= 10; count++) {
      const seats = computeRingSeats(count, orientation)
      assert.equal(seats.length, count)
      for (const [index, seat] of seats.entries()) {
        assert.ok(seat.x >= 8 && seat.x <= 92 && seat.y >= 8 && seat.y <= 91)
        assert.ok(seat.side !== 'bottom' || seat.y > 80)
        // Start at the left of the Hero Dock and advance clockwise.
        const angle = ({ x, y }: typeof seat) => (Math.atan2(50 - x, y - 50) + 2 * Math.PI) % (2 * Math.PI)
        if (index > 0) assert.ok(angle(seat) > angle(seats[index - 1]))
        for (const peer of seats.slice(index + 1)) {
          const distance = Math.hypot((seat.x - peer.x) * width / 100, (seat.y - peer.y) * height / 100)
          assert.ok(distance >= minDistance, `${orientation}, ${count} peers, center distance ${distance}`)
        }
      }
    }
  }
  const countTop = (orientation: 'portrait' | 'landscape') =>
    computeRingSeats(9, orientation).filter(seat => seat.side === 'top').length
  assert.equal(countTop('portrait'), 3)
  assert.equal(countTop('landscape'), 5)
})

const hand: CardView[] = [
  { id: 'q', rank: 12, suit: 'spade' }, { id: 'six', rank: 6, suit: 'club' },
  { id: 'j', rank: 11, suit: 'heart' }, { id: 'four', rank: 4, suit: 'heart' },
  { id: 'ten', rank: 10, suit: 'diamond' },
]

test('Niuniu orders the three selected cards before the two scoring cards', () => {
  const ordered = orderNiuniuRevealedCards(hand, [0, 2, 4])
  assert.deepEqual(ordered.slice(0, 3), [hand[0], hand[2], hand[4]])
  assert.deepEqual(ordered.slice(3), [hand[1], hand[3]])
  assert.deepEqual(hand.map(card => card.id), ['q', 'six', 'j', 'four', 'ten'])
})

test('Niuniu preserves all five cards in deal order without a valid group', () => {
  assert.deepEqual(orderNiuniuRevealedCards(hand), hand)
  assert.deepEqual(orderNiuniuRevealedCards(hand, [0, 0, 2]), hand)
  assert.deepEqual(orderNiuniuRevealedCards(hand, [0, 2, 5]), hand)
})

test('trimmed action windows keep new chip events after action 20 without replaying a snapshot', () => {
  const frame = (last: number) => ({
    gameType: 'zhajinhua', roomId: 'room-5', round: 3, phase: 'betting_turn', seats: [],
    actions: Array.from({ length: 20 }, (_, i) => ({
      actionId: last - 19 + i, type: 'call', playerId: '4', amount: 2,
    })),
  }) as ZhajinhuaState
  assert.deepEqual(newWagers(frame(21), frame(20)), [{ key: 'room-5:3:21', id: '4', amount: 2 }])
  assert.deepEqual(newWagers(frame(24), frame(21)).map(w => w.key), ['room-5:3:22', 'room-5:3:23', 'room-5:3:24'])
  assert.deepEqual(newWagers(frame(24), frame(24)), [])
  assert.deepEqual(distributeChips([70, 20, 10], 13), [8, 3, 2])
})
