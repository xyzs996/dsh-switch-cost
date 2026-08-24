/**
 * dsh-switch-cost — price the current session against other models.
 *
 * Registers the `switchCost` session projection (token buckets per route, per
 * UTC hour) and one model-facing tool, `switch_cost`, that prices those buckets
 * with the route that actually ran and with every other route on file.
 *
 * Both registrations live under `ctx.inject(['sessionProjections'], …)`: the
 * tool has nothing to read without the projection registry, so an assembly that
 * does not compose one gets neither, rather than a tool that always answers
 * zero.
 *
 * @module dsh-switch-cost
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { definition } from './projection.js'
import { renderText, report } from './report.js'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'switch-cost'

/** The tool registry this plugin registers on. */
export const inject = ['tools']

/** Schemastery validation for the plugin's configuration. */
export const Config = z.object({
  /** How many alternative routes the tool returns, cheapest first. */
  alternatives: z.natural(),
})

const DESCRIPTION = [
  'Report what the current session has cost on the model that actually ran it,',
  'and what the same token counts would have cost on other models and providers.',
  '',
  'Call this when the user asks what a session cost, whether another model would',
  'be cheaper, or whether it is worth switching. The result carries the caveats',
  'that qualify it — pass them on rather than presenting the comparison as a bill.',
].join(' ')

/**
 * Register the projection unit and the `switch_cost` tool.
 *
 * @param {object} ctx - registrant context carrying the tool registry.
 * @param {object} config - how many alternatives to report.
 */
export function apply(ctx, config) {
  const limit = config?.alternatives ?? 8

  ctx.inject(['sessionProjections'], (scoped) => {
    scoped.sessionProjections.register(definition)

    scoped.tools.register(defineTool({
      name: 'switch_cost',
      description: DESCRIPTION,
      parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: true, properties: {} },
        render: (_args, value) => [{ type: 'text', text: renderText(value) }],
      },
      execute(_args, exec) {
        if (!exec.agent) {
          throw new Error('switch_cost requires an owning agent session')
        }
        const state = scoped.sessionProjections.stateOf(exec.agent.session, 'switchCost')
        return Promise.resolve(report(state ?? definition.init(), { limit }))
      },
      presentCall: () => ({
        card: 'generic',
        title: 'Compare session cost across models',
        kind: 'other',
      }),
    }))
  })
}
