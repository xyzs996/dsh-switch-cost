import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEEPSEEK_TARIFF, rateFor } from '../lib/tariff.js'

test('a row with no tariff is flat at every hour', () => {
  for (let day = 0; day < 7; day += 1) {
    for (let hour = 0; hour < 24; hour += 1) {
      assert.equal(rateFor(undefined, day, hour), 'flat')
    }
  }
})

test('DeepSeek peak covers exactly the two published weekday windows', () => {
  const peakHours = []
  for (let hour = 0; hour < 24; hour += 1) {
    if (rateFor(DEEPSEEK_TARIFF, 3, hour) === 'peak') peakHours.push(hour)
  }
  assert.deepEqual(peakHours, [1, 2, 3, 6, 7, 8, 9])
})

test('the windows are half-open — the closing hour is already off-peak', () => {
  assert.equal(rateFor(DEEPSEEK_TARIFF, 1, 3), 'peak')
  assert.equal(rateFor(DEEPSEEK_TARIFF, 1, 4), 'offPeak')
  assert.equal(rateFor(DEEPSEEK_TARIFF, 1, 9), 'peak')
  assert.equal(rateFor(DEEPSEEK_TARIFF, 1, 10), 'offPeak')
})

test('the gap between the two windows is off-peak', () => {
  assert.equal(rateFor(DEEPSEEK_TARIFF, 2, 5), 'offPeak')
})

test('Saturday and Sunday are off-peak all day', () => {
  for (const day of [0, 6]) {
    for (let hour = 0; hour < 24; hour += 1) {
      assert.equal(rateFor(DEEPSEEK_TARIFF, day, hour), 'offPeak',
        `day ${day} hour ${hour}`)
    }
  }
})

test('every peak hour maps to the same weekday in Beijing as in UTC', () => {
  // This is the load-bearing claim behind resolving the rule in UTC at all:
  // adding eight hours must not roll the date over for any hour a window
  // covers. If a future window reached past 16:00 UTC this test fails, which
  // is the point.
  for (const [from, to] of DEEPSEEK_TARIFF.peakWindowsUtc) {
    for (let hour = from; hour < to; hour += 1) {
      assert.ok(hour + 8 < 24,
        `UTC ${hour}:00 is ${hour + 8 - 24}:00 the NEXT day in Beijing`)
    }
  }
})

test('Beijing peak windows are the published 09:00-12:00 and 14:00-18:00', () => {
  const beijing = DEEPSEEK_TARIFF.peakWindowsUtc.map(([f, t]) => [f + 8, t + 8])
  assert.deepEqual(beijing, [[9, 12], [14, 18]])
})
