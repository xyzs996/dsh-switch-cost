/**
 * Turn folded token buckets into the counterfactual: what this session cost,
 * and what the same traffic would have cost on other routes.
 *
 * @module dsh-switch-cost/report
 */
import { BUCKETS, money, price, totals, zero } from './cost.js'
import { allRoutes, lookup } from './prices.js'

/**
 * What the comparison does and does not claim. These travel with every result
 * rather than living only in the README, because the result is read by a model
 * that will otherwise present a rate comparison as a bill.
 */
export const CAVEATS = [
  'Token counts are the ones the model that actually ran produced. A different '
  + 'model tokenizes differently and would not produce these counts, so this '
  + 'compares published rates at equal token counts — it does not predict the '
  + "other model's invoice.",
  'The cache read/write split is carried over unchanged. Prompt caching differs '
  + 'by provider in what it caches, how long it holds it, and what it charges to '
  + 'write, so a route with a very different caching model is the least reliable '
  + 'row in the table.',
  'Every rate is pay-as-you-go list price. Subscription plans, prepaid credit '
  + 'packages and free tiers are not modelled.',
  'Prices are a dated snapshot; each row reports its own source and date.',
]

/** Merge every route's per-hour map into one, for the counterfactual. */
function mergeHours(routes) {
  const out = {}
  for (const { byHour } of Object.values(routes)) {
    for (const [key, buckets] of Object.entries(byHour)) {
      const acc = out[key] ?? zero()
      for (const b of BUCKETS) acc[b] = (acc[b] ?? 0) + (buckets[b] ?? 0)
      out[key] = acc
    }
  }
  return out
}

const isEmpty = (buckets) => BUCKETS.every((b) => (buckets[b] ?? 0) === 0)

/**
 * Build the comparison.
 *
 * @param {object} state - the `switchCost` projection state.
 * @param {object} [options]
 * @param {number} [options.limit=8] - how many alternative routes to return.
 * @returns {object} the model-facing result.
 */
export function report(state, { limit = 8 } = {}) {
  const actual = []
  let priced = 0
  const unpricedRoutes = []

  for (const [routeKey, { byHour }] of Object.entries(state.routes)) {
    const sum = totals(byHour)
    if (isEmpty(sum)) continue
    const [provider, model] = splitRoute(routeKey)
    const found = lookup(provider, model)
    if (found === undefined) {
      unpricedRoutes.push({ route: routeKey, tokens: sum })
      continue
    }
    const { cost, byRate, imputedCacheWrite } = price(found.row, byHour)
    priced += cost
    actual.push({
      route: routeKey,
      tokens: sum,
      cost,
      costText: money(cost),
      ratesApplied: Object.keys(byRate),
      pricedAs: `${found.provider}/${found.model}`,
      source: found.row.source,
      checkedAt: found.row.checkedAt,
      layer: found.row.layer,
      ...(imputedCacheWrite ? { cacheWriteBilledAtInputRate: true } : {}),
    })
  }

  const merged = mergeHours(state.routes)
  const sum = totals(merged)
  const ran = new Set(actual.map((a) => a.pricedAs))

  const alternatives = isEmpty(sum) ? [] : allRoutes()
    .filter(({ provider, model }) => !ran.has(`${provider}/${model}`))
    .map(({ provider, model, row }) => {
      const { cost, imputedCacheWrite } = price(row, merged)
      return {
        route: `${provider}/${model}`,
        cost,
        costText: money(cost),
        source: row.source,
        checkedAt: row.checkedAt,
        layer: row.layer,
        ...(imputedCacheWrite ? { cacheWriteBilledAtInputRate: true } : {}),
      }
    })
    .sort((a, b) => a.cost - b.cost)
    .map((row) => ({
      ...row,
      ...(priced > 0
        ? { versusActual: `${row.cost < priced ? '-' : '+'}${(Math.abs(row.cost - priced) / priced * 100).toFixed(0)}%` }
        : {}),
    }))
    .slice(0, limit)

  return {
    tokens: sum,
    actual,
    actualTotal: priced,
    actualTotalText: money(priced),
    alternatives,
    ...(unpricedRoutes.length > 0 ? { unpriced: unpricedRoutes } : {}),
    caveats: CAVEATS,
  }
}

/** Split `"provider/model"` on the FIRST slash — model ids may contain slashes. */
export function splitRoute(routeKey) {
  const at = routeKey.indexOf('/')
  if (at < 0) return [routeKey, '']
  return [routeKey.slice(0, at), routeKey.slice(at + 1)]
}

/**
 * Render the result as the text the model sees.
 *
 * @param {object} value - a {@link report} result.
 * @returns {string}
 */
export function renderText(value) {
  if (value.actual.length === 0 && (value.unpriced ?? []).length === 0) {
    return 'No billed model calls recorded in this session yet.'
  }
  const lines = []
  for (const row of value.actual) {
    const rates = row.ratesApplied.includes('peak') && row.ratesApplied.includes('offPeak')
      ? ' (peak and off-peak hours both billed)'
      : row.ratesApplied.includes('peak') ? ' (peak hours)' : ''
    lines.push(`Ran on ${row.route}: ${row.costText}${rates}`)
  }
  for (const row of value.unpriced ?? []) {
    lines.push(`Ran on ${row.route}: no price on file, not counted.`)
  }
  if (value.actual.length > 1) lines.push(`Session total: ${value.actualTotalText}`)
  if (value.alternatives.length > 0) {
    lines.push('', 'Same tokens, other routes:')
    for (const alt of value.alternatives) {
      lines.push(`  ${alt.route}  ${alt.costText}${alt.versusActual ? `  ${alt.versusActual}` : ''}`)
    }
  }
  lines.push('', 'This compares published rates at equal token counts; a different '
    + 'model would not produce these token counts. Rates are a dated snapshot — '
    + 'see each row for its source.')
  return lines.join('\n')
}
