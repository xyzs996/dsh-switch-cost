/**
 * Time-of-use tariffs: which rate a request was billed at, given when it ran.
 *
 * Most providers charge one rate around the clock, so most price rows here
 * have no tariff at all and this module never runs for them. DeepSeek's
 * official API is the exception, and it happens to be the provider the dsh
 * default model routes to, so getting it right is not optional.
 *
 * @module dsh-switch-cost/tariff
 */

/**
 * Resolve which rate applies to a request that ran in a given UTC hour.
 *
 * The hour is identified by `(utcDay, utcHour)` — day 0 = Sunday, matching
 * `Date.prototype.getUTCDay()`. That pair is all a tariff needs: every window
 * below is a whole number of UTC hours, so no request straddles two rates.
 *
 * @param {object|undefined} tariff - the price row's `tariff` block, if any.
 * @param {number} utcDay - 0-6, Sunday first.
 * @param {number} utcHour - 0-23.
 * @returns {'peak'|'offPeak'|'flat'} which rate block to bill this hour at.
 */
export function rateFor(tariff, utcDay, utcHour) {
  if (tariff === undefined) return 'flat'
  if (!tariff.peakWeekdaysUtc.includes(utcDay)) return 'offPeak'
  for (const [from, to] of tariff.peakWindowsUtc) {
    if (utcHour >= from && utcHour < to) return 'peak'
  }
  return 'offPeak'
}

/**
 * DeepSeek's official time-of-use tariff, in force since 2026-08-17.
 *
 * Peak is Beijing 09:00-12:00 and 14:00-18:00 on weekdays; off-peak is
 * everything else, including all of Saturday and Sunday since 2026-08-23.
 *
 * ## Why this is expressed in UTC, and why that is exact
 *
 * The windows are a Beijing-time rule, and Beijing is UTC+8 with no daylight
 * saving, so 09:00-12:00 Beijing is 01:00-04:00 UTC and 14:00-18:00 Beijing is
 * 06:00-10:00 UTC. Both UTC ranges sit inside 00:00-24:00 of the same UTC day,
 * so adding eight hours never rolls the date over: for these hours, and only
 * for these hours, the UTC weekday and the Beijing weekday are the same day.
 *
 * That is what makes a pure-UTC check exact here rather than merely close. It
 * is a property of these particular windows, not a general licence to treat
 * UTC and Beijing weekdays as interchangeable — an hour outside 00:00-16:00
 * UTC belongs to the next Beijing day, and a tariff whose windows reached
 * there would need a real time-zone conversion. If DeepSeek ever moves the
 * windows, this comment stops being true and the code has to change with it.
 *
 * The weekend half of the rule inherits the same reasoning: a weekend day only
 * ever differs between the two zones during hours no window covers, so
 * "weekday" resolved in UTC and resolved in Beijing pick the same rate for
 * every hour that has anything at stake.
 *
 * @see https://api-docs.deepseek.com/quick_start/pricing/
 */
export const DEEPSEEK_TARIFF = {
  /** The zone the published rule is written in; kept for documentation. */
  timeZone: 'Asia/Shanghai',
  /** Half-open `[from, to)` UTC hour ranges billed at the peak rate. */
  peakWindowsUtc: [[1, 4], [6, 10]],
  /** UTC weekdays a peak window can fall on. 1 = Monday. */
  peakWeekdaysUtc: [1, 2, 3, 4, 5],
  /** When time-of-use billing itself started (Beijing date). */
  since: '2026-08-17',
  /** When Saturday and Sunday became off-peak all day (Beijing date). */
  weekendOffPeakSince: '2026-08-23',
}
