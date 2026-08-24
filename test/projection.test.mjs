import assert from 'node:assert/strict'
import { test } from 'node:test'
import { UNKNOWN_ROUTE, apply, hourKeyOf, init } from '../lib/projection.js'

/** 2026-08-19 is a Wednesday; 13:00 UTC. */
const WED_1300 = Date.UTC(2026, 7, 19, 13, 30)
const WED_1400 = Date.UTC(2026, 7, 19, 14, 5)

const usage = (over) => ({
  inputTokens: 100, outputTokens: 20, cacheReadTokens: 900, cacheWriteTokens: 0, ...over,
})

const message = (turn, step, u, time = WED_1300) => ({
  type: 'assistant/message', time, data: { turn, step, message: {}, usage: u },
})

const chunk = (turn, step, u, time = WED_1300) => ({
  type: 'assistant/chunk', time, data: { turn, step, chunk: { type: 'usage', usage: u } },
})

const route = (provider, model, time = WED_1300) => ({
  type: 'request/context', time, data: { provider, model },
})

test('hour keys are UTC day-of-week and hour', () => {
  assert.equal(hourKeyOf(WED_1300), '3-13')
})

test('an unrelated event returns the same state reference', () => {
  const state = init()
  assert.equal(apply(state, { type: 'turn/start', time: WED_1300, data: { turn: 1 } }), state)
})

test('a repeated request/context for the same route changes nothing', () => {
  const first = apply(init(), route('deepseek-official', 'deepseek-v4-flash'))
  assert.equal(apply(first, route('deepseek-official', 'deepseek-v4-flash')), first)
})

test('usage before any request/context is filed under the unknown route', () => {
  const state = apply(init(), message(1, 1, usage()))
  assert.deepEqual(Object.keys(state.routes), [UNKNOWN_ROUTE])
})

test('usage is filed under the route in force and the hour it ran', () => {
  let state = apply(init(), route('deepseek-official', 'deepseek-v4-flash'))
  state = apply(state, message(1, 1, usage()))
  assert.deepEqual(state.routes['deepseek-official/deepseek-v4-flash'].byHour, {
    '3-13': { input: 100, cacheRead: 900, cacheWrite: 0, output: 20 },
  })
})

test('the chunk sample is replaced by the assembled message, not added to it', () => {
  let state = apply(init(), route('p', 'm'))
  state = apply(state, chunk(1, 1, usage({ outputTokens: 5 })))
  state = apply(state, message(1, 1, usage({ outputTokens: 20 })))
  assert.deepEqual(state.routes['p/m'].byHour['3-13'],
    { input: 100, cacheRead: 900, cacheWrite: 0, output: 20 })
})

test('an identical repeat of the same step returns the same state reference', () => {
  let state = apply(init(), route('p', 'm'))
  state = apply(state, chunk(1, 1, usage()))
  assert.equal(apply(state, message(1, 1, usage())), state)
})

test('a replacement withdraws from the hour it was originally filed under', () => {
  // The chunk lands at 13:30 and the assembled message at 14:05. Withdrawing
  // from the message's hour instead of the chunk's would leave a phantom
  // positive bucket at 13:00 and a negative one at 14:00.
  let state = apply(init(), route('p', 'm'))
  state = apply(state, chunk(1, 1, usage({ outputTokens: 5 }), WED_1300))
  state = apply(state, message(1, 1, usage({ outputTokens: 20 }), WED_1400))
  assert.deepEqual(state.routes['p/m'].byHour, {
    '3-13': { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    '3-14': { input: 100, cacheRead: 900, cacheWrite: 0, output: 20 },
  })
})

test('a later step accumulates instead of replacing', () => {
  let state = apply(init(), route('p', 'm'))
  state = apply(state, message(1, 1, usage()))
  state = apply(state, message(1, 2, usage()))
  assert.deepEqual(state.routes['p/m'].byHour['3-13'],
    { input: 200, cacheRead: 1800, cacheWrite: 0, output: 40 })
})

test('switching route mid-session keeps the two apart', () => {
  let state = apply(init(), route('deepseek-official', 'deepseek-v4-flash'))
  state = apply(state, message(1, 1, usage()))
  state = apply(state, route('openai', 'gpt-5.6-luna'))
  state = apply(state, message(2, 1, usage()))
  assert.deepEqual(Object.keys(state.routes).sort(),
    ['deepseek-official/deepseek-v4-flash', 'openai/gpt-5.6-luna'])
})

test('a message carrying no usage is ignored', () => {
  const state = apply(init(), route('p', 'm'))
  assert.equal(apply(state, {
    type: 'assistant/message', time: WED_1300, data: { turn: 1, step: 1, message: {} },
  }), state)
})

test('the fold never mutates the state it was given', () => {
  let state = apply(init(), route('p', 'm'))
  state = apply(state, message(1, 1, usage()))
  const snapshot = JSON.stringify(state)
  apply(state, message(1, 2, usage()))
  assert.equal(JSON.stringify(state), snapshot)
})
