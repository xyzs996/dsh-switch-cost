/**
 * Pricing arithmetic: token buckets times published rates.
 *
 * The fold (see `projection.js`) records tokens per UTC hour rather than one
 * running total, which is what lets a time-of-use row be priced honestly: an
 * hour billed at peak is billed at peak, instead of the whole session being
 * flattened to whichever rate happens to be in force when someone asks. For a
 * flat row the hour keys make no difference and the arithmetic collapses to
 * totals times rates.
 *
 * @module dsh-switch-cost/cost
 */
import { cacheWriteFallback } from './prices.js'
import { rateFor } from './tariff.js'

/** The four billable buckets, in the order the tool reports them. */
export const BUCKETS = ['input', 'cacheRead', 'cacheWrite', 'output']

/** An all-zero bucket set. */
export const zero = () => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 })

/**
 * Sum a sparse per-hour map into one bucket set.
 *
 * @param {Record<string, object>} byHour - `"utcDay-utcHour" -> buckets`.
 * @returns {object} the summed buckets.
 */
export function totals(byHour) {
  const out = zero()
  for (const buckets of Object.values(byHour)) {
    for (const b of BUCKETS) out[b] += buckets[b] ?? 0
  }
  return out
}

/**
 * Parse an hour key back into its UTC day and hour.
 *
 * @param {string} key - `"utcDay-utcHour"`, day 0-6 Sunday first.
 * @returns {{utcDay: number, utcHour: number}}
 */
export function parseHourKey(key) {
  const [day, hour] = key.split('-')
  return { utcDay: Number(day), utcHour: Number(hour) }
}

/**
 * Price one route's per-hour token buckets against one price row.
 *
 * @param {object} row - a price row from `PRICES`.
 * @param {Record<string, object>} byHour - `"utcDay-utcHour" -> buckets`.
 * @returns {{cost: number, byRate: Record<string, number>, imputedCacheWrite: boolean}}
 *   `cost` in USD; `byRate` splits it across the rate blocks that were applied;
 *   `imputedCacheWrite` reports whether any cache-write tokens were billed at
 *   the input rate for want of a published cache-write price.
 */
export function price(row, byHour) {
  let cost = 0
  let imputedCacheWrite = false
  const byRate = {}
  for (const [key, buckets] of Object.entries(byHour)) {
    const { utcDay, utcHour } = parseHourKey(key)
    const which = rateFor(row.tariff, utcDay, utcHour)
    const published = which === 'flat' ? row.flat : row[which]
    const rate = cacheWriteFallback(published)
    if (published.cacheWrite === undefined && (buckets.cacheWrite ?? 0) > 0) {
      imputedCacheWrite = true
    }
    let hourCost = 0
    for (const b of BUCKETS) hourCost += ((buckets[b] ?? 0) / 1e6) * rate[b]
    byRate[which] = (byRate[which] ?? 0) + hourCost
    cost += hourCost
  }
  return { cost, byRate, imputedCacheWrite }
}

/**
 * Format a USD amount for the model-facing result.
 *
 * Sub-cent sums are the normal case for one session, so the scale adapts
 * rather than rounding a real number away to `$0.00`.
 *
 * @param {number} usd
 * @returns {string}
 */
export function money(usd) {
  if (usd === 0) return '$0'
  if (usd < 0.01) return `$${usd.toFixed(6)}`
  if (usd < 1) return `$${usd.toFixed(4)}`
  return `$${usd.toFixed(2)}`
}
