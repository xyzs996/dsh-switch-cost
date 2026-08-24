import assert from 'node:assert/strict'
import { test } from 'node:test'
import { money, price, totals, zero } from '../lib/cost.js'
import { PRICES, cacheWriteFallback, lookup } from '../lib/prices.js'

const buckets = (over) => ({ ...zero(), ...over })

test('totals sums a sparse per-hour map', () => {
  assert.deepEqual(totals({
    '3-13': buckets({ input: 10, output: 1 }),
    '3-14': buckets({ input: 5, cacheRead: 100 }),
  }), { input: 15, cacheRead: 100, cacheWrite: 0, output: 1 })
})

test('a flat row bills every hour the same', () => {
  const row = PRICES.openai.models['gpt-5.6-luna']
  const one = price(row, { '3-13': buckets({ input: 1e6 }) })
  const other = price(row, { '1-2': buckets({ input: 1e6 }) })
  assert.equal(one.cost, other.cost)
  assert.equal(one.cost, 0.2)
  assert.deepEqual(Object.keys(one.byRate), ['flat'])
})

test('a flat row bills all four buckets at their own rates', () => {
  const row = PRICES.openai.models['gpt-5.6-sol']
  const { cost } = price(row, {
    '3-13': { input: 1e6, cacheRead: 1e6, cacheWrite: 1e6, output: 1e6 },
  })
  // 4.00 + 0.40 + 5.00 + 20.00
  assert.equal(Number(cost.toFixed(6)), 29.4)
})

test('DeepSeek peak hours cost exactly double off-peak hours', () => {
  const row = PRICES['deepseek-official'].models['deepseek-v4-flash']
  const peak = price(row, { '3-2': buckets({ input: 1e6 }) })
  const off = price(row, { '3-5': buckets({ input: 1e6 }) })
  assert.equal(peak.cost, off.cost * 2)
  assert.deepEqual(Object.keys(peak.byRate), ['peak'])
  assert.deepEqual(Object.keys(off.byRate), ['offPeak'])
})

test('a session spanning both tariffs is split, not flattened to one', () => {
  const row = PRICES['deepseek-official'].models['deepseek-v4-flash']
  const { cost, byRate } = price(row, {
    '3-2': buckets({ input: 1e6 }),
    '3-5': buckets({ input: 1e6 }),
  })
  assert.deepEqual(Object.keys(byRate).sort(), ['offPeak', 'peak'])
  assert.equal(Number(cost.toFixed(6)), 0.44 + 0.22)
})

test('a row with no published cache-write price bills those tokens at input rate', () => {
  const row = PRICES.moonshotai.models['kimi-k3']
  const { cost, imputedCacheWrite } = price(row, { '3-13': buckets({ cacheWrite: 1e6 }) })
  assert.equal(imputedCacheWrite, true)
  assert.equal(cost, 3)
})

test('imputation is not reported when no cache-write tokens were billed', () => {
  const row = PRICES.moonshotai.models['kimi-k3']
  assert.equal(price(row, { '3-13': buckets({ input: 1e6 }) }).imputedCacheWrite, false)
})

test('cacheWriteFallback leaves a published zero alone', () => {
  const filled = cacheWriteFallback({ input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 })
  assert.equal(filled.cacheWrite, 0)
})

test('lookup resolves by route, then by model id alone', () => {
  assert.equal(lookup('openai', 'gpt-5.6-sol').provider, 'openai')
  assert.equal(lookup('my-own-gateway', 'gpt-5.6-sol').provider, 'openai')
  assert.equal(lookup('openai', 'no-such-model'), undefined)
})

test('every shipped row carries a source and a check date', () => {
  for (const [provider, block] of Object.entries(PRICES)) {
    for (const [model, row] of Object.entries(block.models)) {
      assert.match(row.source, /^https:\/\//, `${provider}/${model} source`)
      assert.match(row.checkedAt, /^\d{4}-\d{2}-\d{2}$/, `${provider}/${model} checkedAt`)
      assert.ok(['vendor', 'models.dev'].includes(row.layer), `${provider}/${model} layer`)
    }
  }
})

test('every shipped row prices all four buckets, in every rate block it has', () => {
  for (const [provider, block] of Object.entries(PRICES)) {
    for (const [model, row] of Object.entries(block.models)) {
      const blocks = row.tariff === undefined ? [row.flat] : [row.peak, row.offPeak]
      for (const rate of blocks) {
        const filled = cacheWriteFallback(rate)
        for (const b of ['input', 'cacheRead', 'cacheWrite', 'output']) {
          assert.equal(typeof filled[b], 'number', `${provider}/${model} ${b}`)
          assert.ok(filled[b] >= 0, `${provider}/${model} ${b} is negative`)
        }
      }
    }
  }
})

test('money keeps sub-cent sums readable instead of rounding them to zero', () => {
  assert.equal(money(0), '$0')
  assert.equal(money(0.000123), '$0.000123')
  assert.equal(money(0.4321), '$0.4321')
  assert.equal(money(12.345), '$12.35')
})
