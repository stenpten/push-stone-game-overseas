import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { connectGame, getServerNow, sendAction } from '../frontend/src/services/socket'
import { ApiError } from '../frontend/src/services/api'
import type { GameState } from '../frontend/src/types'

const roomId = 'room-77'
const state = { roomId, phase: 'betting', gameType: 'push_stone' } as GameState
const frame = (version: number) => ({ roomVersion: version, serverNow: 12000, phaseDeadline: 25000, state })

function fixture(t: TestContext) {
  const sent: any[] = []
  const versions: number[] = []
  const events: (string | boolean)[] = []
  const timers = new Map<number, { ms: number, fn: () => void }>()
  let id = 0
  class Socket {
    onmessage?: (event: {data: string}) => void
    onclose?: () => void
    constructor(public url: string) { sockets.push(this) }
    send(text: string) { sent.push(JSON.parse(text)) }
    receive(msg: unknown) { this.onmessage?.({data: JSON.stringify(msg)}) }
    close() { this.onclose?.() }
  }
  const sockets: Socket[] = []
  const window = Object.assign(new EventTarget(), {
    location: { href: 'https://table.test/' },
    setTimeout(fn: () => void, ms: number) { timers.set(++id, { ms, fn }); return id },
    clearTimeout(key: number) { timers.delete(key) },
    setInterval(fn: () => void, ms: number) { timers.set(++id, { ms, fn }); return id },
    clearInterval(key: number) { timers.delete(key) },
  })
  t.after(() => stop())
  const globals = { window, document: new EventTarget(), WebSocket: Socket }
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key) })
  }
  t.mock.method(Date, 'now', () => 10000)
  const stop = connectGame('test token', roomId, {
    onConnectionChange: value => events.push(value),
    onState: s => versions.push(s.roomVersion!),
    onError() {}, onToast() {},
    onSessionExpired: () => events.push('login'),
    onPermissionLost: () => events.push('lobby'),
  }, { ...state, roomVersion: 1 })
  const fire = (ms: number) => {
    const entry = [...timers].find(([, timer]) => timer.ms === ms)
    assert.ok(entry, 'expected timer ' + ms)
    timers.delete(entry[0])
    entry[1].fn()
  }
  const ws = sockets[0]!
  ws.receive({ type: 'state', ...frame(2) })
  return { ws, events, versions, sent, sockets, fire, timers }
}

test('WS clock, per-request ACK resolution and late state rejection', async t => {
  const { ws, sent, versions, events } = fixture(t)
  assert.equal(ws.url, 'wss://table.test/api/game/ws?roomId=room-77&token=test+token')
  assert.deepEqual(sent[0], { type: 'ping', clientTs: 10000 })
  ws.receive({ type: 'pong', serverNow: 13000, clientTs: 9900 })
  assert.equal(getServerNow(), 13050)
  const a = sendAction('PLACE_BET', {amount: 20})
  const b = sendAction('PLACE_BET', {amount: 50})
  ws.receive({ type: 'ack', requestId: sent[2].requestId, ok: true, ...frame(4) })
  assert.equal((await b)?.phaseDeadline, 25000)
  ws.receive({ type: 'ack', requestId: sent[1].requestId, ok: true, ...frame(3) })
  assert.equal(await a, undefined)
  const c = sendAction('CLAIM_CUT')
  ws.receive({ type: 'ack', requestId: sent[3].requestId, ok: false, status: 409, error: '已抢切', ...frame(5) })
  await assert.rejects(c, /已抢切/)
  assert.deepEqual(versions, [1, 2, 4, 5])
  assert.ok(!events.includes(false))
})

for (const timeout of [false, true]) test('WS ' + (timeout ? 'timeout' : 'disconnect') + ' retries the same requestId via HTTP', async t => {
  const { ws, sent, fire, sockets, versions } = fixture(t)
  const posts: any[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    posts.push(JSON.parse(String(init.body)))
    return Response.json({ ok: true, ...frame(3) })
  })
  const action = sendAction('PLACE_BET', { amount: 5 })
  if (timeout) fire(4500)
  else ws.close()
  await action
  assert.deepEqual(posts, [{ type: 'PLACE_BET', roomId, requestId: sent[1].requestId, payload: {amount: 5} }])
  fire(500)
  sockets[1]!.receive({ type: 'state', ...frame(3) })
  assert.deepEqual(versions, [1, 2, 3, 3])
})

for (const status of [400, 401, 403, 409]) test('HTTP business response ' + status + ' corrects state without false offline', async t => {
  const { ws, events, versions, timers } = fixture(t)
  ws.close()
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...frame(5), error: 'denied' }, { status }))
  await assert.rejects(sendAction('PLACE_BET'), e => e instanceof ApiError && e.status === status)
  assert.deepEqual(versions, [1, 2, 5])
  assert.ok(!events.includes(false))
  if (status === 401 || status === 403) {
    assert.equal(events.at(-1), status === 401 ? 'login' : 'lobby')
    assert.equal(timers.size, 0)
  }
})

test('leaving a stalled table finishes within 2500 ms and cancels timers', async t => {
  const { fire, timers } = fixture(t)
  const leave = sendAction('LEAVE_ROOM')
  fire(2500)
  await leave
  assert.equal(timers.size, 0)
})
