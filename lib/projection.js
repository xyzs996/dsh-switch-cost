/**
 * The `switchCost` session-projection unit: token buckets per route, per hour.
 *
 * ## Why per hour and not one running total
 *
 * A running total cannot be repriced honestly against a provider that charges
 * different rates at different times of day. Applying whichever rate happens to
 * be in force when someone asks would report a number that changes on its own
 * between two identical questions about a finished session. Recording the hour
 * each request ran in keeps the fold rule-agnostic: it stores when, and pricing
 * decides what that hour costs. A later change to a tariff then reprices old
 * sessions correctly instead of silently mispricing them.
 *
 * Keys are `"<utcDay>-<utcHour>"`, day 0-6 Sunday first, and the map is sparse
 * — a session touches as many keys as it touched distinct hours, which for a
 * normal coding session is one or two.
 *
 * ## Why usage is deduplicated by step
 *
 * A step reports its usage twice: once as a `usage` stream chunk (an early
 * sample that survives a later request failure) and once on the assembled
 * `assistant/message`. They describe the same billed request, so the second
 * replaces the first rather than adding to it — the same last-wins rule the
 * harness's own token meter relies on, and for the same reason.
 *
 * @module dsh-switch-cost/projection
 */
import z from '@deepseek-ai/schemastery'
import { BUCKETS, zero } from './cost.js'

/** The route key used before any `request/context` has identified the route. */
export const UNKNOWN_ROUTE = 'unknown/unknown'

const bucketsSchema = z.object({
  input: z.natural(),
  cacheRead: z.natural(),
  cacheWrite: z.natural(),
  output: z.natural(),
})

/** The unit's persisted state shape; `stateVersion` guards its evolution. */
export const stateSchema = z.object({
  routes: z.dict(z.object({ byHour: z.dict(bucketsSchema) })),
  route: z.union([z.string(), z.const(null)]),
  last: z.union([
    z.object({
      turn: z.natural(),
      step: z.natural(),
      routeKey: z.string(),
      hourKey: z.string(),
      buckets: bucketsSchema,
    }),
    z.const(null),
  ]),
})

/** Map a `TokenUsage` report onto this plugin's four billable buckets. */
function bucketsFrom(usage) {
  return {
    input: usage.inputTokens,
    cacheRead: usage.cacheReadTokens ?? 0,
    cacheWrite: usage.cacheWriteTokens ?? 0,
    output: usage.outputTokens,
  }
}

/** The usage a chunk or assembled message reports for its step, if any. */
function usageOf(event) {
  if (event.type === 'assistant/chunk') {
    return event.data.chunk.type === 'usage' ? event.data.chunk.usage : undefined
  }
  if (event.type === 'assistant/message') return event.data.usage
  return undefined
}

const sameBuckets = (a, b) => BUCKETS.every((k) => a[k] === b[k])

/** `"<utcDay>-<utcHour>"` for an event's wall-clock time. */
export function hourKeyOf(timeMs) {
  const d = new Date(timeMs)
  return `${d.getUTCDay()}-${d.getUTCHours()}`
}

/** Add `sign * buckets` into `routes[routeKey].byHour[hourKey]`, copying as it goes. */
function accumulate(routes, routeKey, hourKey, buckets, sign) {
  const route = routes[routeKey] ?? { byHour: {} }
  const hour = route.byHour[hourKey] ?? zero()
  const next = { ...hour }
  for (const k of BUCKETS) next[k] += sign * buckets[k]
  return {
    ...routes,
    [routeKey]: { byHour: { ...route.byHour, [hourKey]: next } },
  }
}

/**
 * The fold. Returns the same state reference for every event it does not care
 * about — the registry gates its change feed on that identity.
 *
 * @param {object} state
 * @param {object} event - a committed session event.
 * @returns {object} the next state.
 */
export function apply(state, event) {
  if (event.type === 'request/context') {
    const routeKey = `${event.data.provider}/${event.data.model}`
    return routeKey === state.route ? state : { ...state, route: routeKey }
  }
  const usage = usageOf(event)
  if (usage === undefined) return state

  const buckets = bucketsFrom(usage)
  const { turn, step } = event.data
  const previous = state.last !== null && state.last.turn === turn && state.last.step === step
    ? state.last
    : undefined
  if (previous !== undefined && sameBuckets(previous.buckets, buckets)) return state

  const routeKey = state.route ?? UNKNOWN_ROUTE
  const hourKey = hourKeyOf(event.time)
  let routes = state.routes
  // A repeated report for the same step replaces its earlier value. It is
  // withdrawn from the hour and route it was originally filed under, which a
  // step straddling an hour boundary makes observably different from `hourKey`.
  if (previous !== undefined) {
    routes = accumulate(routes, previous.routeKey, previous.hourKey, previous.buckets, -1)
  }
  routes = accumulate(routes, routeKey, hourKey, buckets, +1)
  return { ...state, routes, last: { turn, step, routeKey, hourKey, buckets } }
}

/** The unit's initial state: nothing seen yet. */
export const init = () => ({ routes: {}, route: null, last: null })

/** The registrable projection definition. */
export const definition = {
  key: 'switchCost',
  stateVersion: 1,
  stateSchema,
  init,
  apply,
}
