/**
 * The shipped price snapshot: USD per million tokens, one row per model.
 *
 * Every row carries `source` and `checkedAt`, and the tool prints both next to
 * any number it derives from them. A price table with no date on it is the
 * defect this plugin exists to avoid repeating — a stale row and a fresh row
 * look identical once they are rendered as a dollar amount.
 *
 * ## Two layers, and why they are not merged
 *
 * Rows marked `layer: 'vendor'` were read off the vendor's own pricing page on
 * `checkedAt`. Rows marked `layer: 'models.dev'` are a snapshot of the
 * community catalog at <https://models.dev/api.json>. Where the two disagree
 * the vendor layer wins, because the catalog is a mirror and mirrors lag: on
 * 2026-08-24 the catalog still carried OpenAI's pre-2026-08-22 GPT-5.6 Sol
 * rate, and it carries no representation of DeepSeek's time-of-use tariff at
 * all — its DeepSeek rows are a single scalar where the vendor charges two
 * different rates depending on the hour.
 *
 * ## The four buckets
 *
 * dsh reports prompt tokens as three disjoint buckets — `inputTokens` (billed
 * fresh), `cacheReadTokens` (served from the provider's prompt cache) and
 * `cacheWriteTokens` (written into it) — plus `outputTokens`. They sum to the
 * whole request, so each is billed at its own rate and nothing is counted
 * twice.
 *
 * DeepSeek publishes no separate cache-write price: tokens written to the
 * cache are cache-miss tokens and are billed at the ordinary input rate. Those
 * rows therefore set `cacheWrite` equal to `input` rather than to zero — the
 * two are very different bills and zero would flatter DeepSeek.
 *
 * @module dsh-switch-cost/prices
 */
import { DEEPSEEK_TARIFF } from './tariff.js'

const DEEPSEEK_PAGE = 'https://api-docs.deepseek.com/quick_start/pricing/'
const OPENAI_PAGE = 'https://developers.openai.com/api/docs/pricing'
const CATALOG = 'https://models.dev/api.json'

/** A DeepSeek row: peak is exactly double off-peak in every bucket. */
const deepseek = (offPeakInput, offPeakOutput, offPeakCacheRead) => ({
  layer: 'vendor',
  source: DEEPSEEK_PAGE,
  checkedAt: '2026-08-23',
  tariff: DEEPSEEK_TARIFF,
  offPeak: {
    input: offPeakInput,
    output: offPeakOutput,
    cacheRead: offPeakCacheRead,
    cacheWrite: offPeakInput,
  },
  peak: {
    input: offPeakInput * 2,
    output: offPeakOutput * 2,
    cacheRead: offPeakCacheRead * 2,
    cacheWrite: offPeakInput * 2,
  },
})

/** A flat row read off a vendor page. */
const vendor = (source, checkedAt, flat) => ({ layer: 'vendor', source, checkedAt, flat })

/** A flat row snapshotted from the models.dev catalog. */
const catalog = (flat) => ({
  layer: 'models.dev',
  source: CATALOG,
  checkedAt: '2026-08-24',
  flat,
})

/**
 * `provider route -> model id -> price row`.
 *
 * The provider keys are dsh route ids where those are known (`deepseek-official`
 * is the route the stock `agent-default-model` row points at). Lookup falls
 * back to a match on the model id alone, so a row still resolves for a user who
 * registered the same model under a route id of their own choosing.
 */
export const PRICES = {
  'deepseek-official': {
    label: 'DeepSeek official API',
    models: {
      'deepseek-v4-flash': deepseek(0.22, 0.66, 0.007),
      'deepseek-v4-flash-vision-exp': deepseek(0.22, 0.66, 0.007),
      'deepseek-v4-pro': deepseek(0.66, 1.98, 0.022),
    },
  },
  openai: {
    label: 'OpenAI',
    models: {
      // Repriced 2026-08-21/22; the standard service tier, short context.
      'gpt-5.6-sol': vendor(OPENAI_PAGE, '2026-08-24',
        { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 }),
      'gpt-5.6-terra': vendor(OPENAI_PAGE, '2026-08-24',
        { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2.5 }),
      'gpt-5.6-luna': vendor(OPENAI_PAGE, '2026-08-24',
        { input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25 }),
    },
  },
  anthropic: {
    label: 'Anthropic',
    models: {
      'claude-opus-5': catalog({ input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 }),
      'claude-sonnet-5': catalog({ input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 }),
      'claude-haiku-4-5': catalog({ input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }),
      'claude-fable-5': catalog({ input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 }),
    },
  },
  moonshotai: {
    label: 'Moonshot AI',
    models: {
      // The catalog publishes no cache-write price for these; see `cacheWriteFallback`.
      'kimi-k3': catalog({ input: 3, output: 15, cacheRead: 0.3 }),
      'kimi-k2.7-code': catalog({ input: 0.95, output: 4, cacheRead: 0.19 }),
      'kimi-k2.6': catalog({ input: 0.95, output: 4, cacheRead: 0.16 }),
    },
  },
  zhipuai: {
    label: 'Zhipu AI',
    models: {
      'glm-5.2': catalog({ input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 }),
      'glm-4.7': catalog({ input: 0.6, output: 2.2, cacheRead: 0.11, cacheWrite: 0 }),
    },
  },
}

/**
 * A row with no published cache-write price bills those tokens at the ordinary
 * input rate — the same reasoning as the DeepSeek rows, applied to a gap in the
 * catalog rather than to a vendor's deliberate choice. Both are recorded so the
 * tool can say which it did.
 *
 * @param {object} rate - one rate block from a price row.
 * @returns {object} the same block with `cacheWrite` filled in if it was absent.
 */
export function cacheWriteFallback(rate) {
  return rate.cacheWrite === undefined ? { ...rate, cacheWrite: rate.input } : rate
}

/**
 * Find the price row for one route.
 *
 * @param {string} provider - the dsh route id from `request/context`.
 * @param {string} model - the provider-owned model id.
 * @returns {{provider: string, model: string, row: object}|undefined}
 */
export function lookup(provider, model) {
  const direct = PRICES[provider]?.models?.[model]
  if (direct !== undefined) return { provider, model, row: direct }
  for (const [id, block] of Object.entries(PRICES)) {
    const row = block.models[model]
    if (row !== undefined) return { provider: id, model, row }
  }
  return undefined
}

/**
 * Every priced route, as flat `{provider, model, row}` records.
 *
 * @returns {Array<{provider: string, model: string, row: object}>}
 */
export function allRoutes() {
  return Object.entries(PRICES).flatMap(([provider, block]) =>
    Object.entries(block.models).map(([model, row]) => ({ provider, model, row })))
}
