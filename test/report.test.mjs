import assert from 'node:assert/strict'
import { test } from 'node:test'
import { zero } from '../lib/cost.js'
import { init } from '../lib/projection.js'
import { CAVEATS, renderText, report, splitRoute } from '../lib/report.js'

const buckets = (over) => ({ ...zero(), ...over })

/** One million uncached input tokens on flash, in an off-peak hour. */
const flashSession = () => ({
  ...init(),
  routes: {
    'deepseek-official/deepseek-v4-flash': { byHour: { '3-13': buckets({ input: 1e6 }) } },
  },
})

test('an empty session reports no cost and no alternatives', () => {
  const out = report(init())
  assert.deepEqual(out.actual, [])
  assert.deepEqual(out.alternatives, [])
  assert.equal(out.actualTotal, 0)
  assert.match(renderText(out), /No billed model calls/)
})

test('a route whose buckets are all zero is not reported as a run', () => {
  const out = report({ ...init(), routes: { 'p/m': { byHour: { '3-13': zero() } } } })
  assert.deepEqual(out.actual, [])
})

test('the route that ran is priced and cited', () => {
  const out = report(flashSession())
  assert.equal(out.actual.length, 1)
  assert.equal(out.actual[0].cost, 0.22)
  assert.equal(out.actual[0].layer, 'vendor')
  assert.match(out.actual[0].source, /api-docs\.deepseek\.com/)
  assert.deepEqual(out.actual[0].ratesApplied, ['offPeak'])
})

test('alternatives are cheapest first and exclude the route that ran', () => {
  const out = report(flashSession())
  assert.ok(out.alternatives.length > 0)
  const costs = out.alternatives.map((a) => a.cost)
  assert.deepEqual(costs, [...costs].sort((a, b) => a - b))
  assert.ok(!out.alternatives.some((a) => a.route === 'deepseek-official/deepseek-v4-flash'))
})

test('the limit is honoured', () => {
  assert.equal(report(flashSession(), { limit: 3 }).alternatives.length, 3)
})

test('each alternative states its difference from what was actually spent', () => {
  const out = report(flashSession(), { limit: 20 })
  const sol = out.alternatives.find((a) => a.route === 'openai/gpt-5.6-sol')
  // $4.00 against $0.22 for the same million input tokens.
  assert.equal(sol.versusActual, '+1718%')
  const luna = out.alternatives.find((a) => a.route === 'openai/gpt-5.6-luna')
  assert.equal(luna.versusActual, '-9%')
})

test('a route with no price on file is listed as unpriced, not silently dropped', () => {
  const out = report({
    ...init(),
    routes: { 'someone/private-model': { byHour: { '3-13': buckets({ input: 1e6 }) } } },
  })
  assert.deepEqual(out.actual, [])
  assert.equal(out.unpriced.length, 1)
  assert.equal(out.unpriced[0].route, 'someone/private-model')
  assert.match(renderText(out), /no price on file/)
})

test('two routes in one session are priced separately and summed', () => {
  const out = report({
    ...init(),
    routes: {
      'deepseek-official/deepseek-v4-flash': { byHour: { '3-13': buckets({ input: 1e6 }) } },
      'openai/gpt-5.6-luna': { byHour: { '3-13': buckets({ input: 1e6 }) } },
    },
  })
  assert.equal(out.actual.length, 2)
  assert.equal(Number(out.actualTotal.toFixed(6)), 0.42)
  assert.match(renderText(out), /Session total: \$0\.42/)
})

test('the counterfactual prices the whole session, both routes together', () => {
  const out = report({
    ...init(),
    routes: {
      'deepseek-official/deepseek-v4-flash': { byHour: { '3-13': buckets({ input: 1e6 }) } },
      'openai/gpt-5.6-luna': { byHour: { '3-13': buckets({ input: 1e6 }) } },
    },
  }, { limit: 20 })
  const terra = out.alternatives.find((a) => a.route === 'openai/gpt-5.6-terra')
  assert.equal(terra.cost, 4) // two million input tokens at $2/M
})

test('the caveats travel with every result', () => {
  assert.deepEqual(report(flashSession()).caveats, CAVEATS)
  assert.ok(CAVEATS.some((c) => /tokenizes differently/.test(c)))
})

test('the rendered text says when both tariffs were billed', () => {
  const text = renderText(report({
    ...init(),
    routes: {
      'deepseek-official/deepseek-v4-flash': {
        byHour: { '3-2': buckets({ input: 1e6 }), '3-13': buckets({ input: 1e6 }) },
      },
    },
  }))
  assert.match(text, /peak and off-peak hours both billed/)
})

test('a model id containing a slash survives the round trip', () => {
  assert.deepEqual(splitRoute('openrouter/deepseek/deepseek-v4-pro'),
    ['openrouter', 'deepseek/deepseek-v4-pro'])
})
