/**
 * Composes the plugin into a real Cordis context alongside the real
 * SessionProjectionRegistry, drives real session events through it, and calls
 * the tool the way the runtime would. The unit tests exercise the fold in
 * isolation; this asserts the plugin actually composes and that the registry
 * accepts the definition.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context, Service } from '@deepseek-ai/cordis'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as plugin from '../lib/index.js'
import { definition } from '../lib/projection.js'

/** Minimal stand-in for the tool registry: records what was registered. */
class RecordingTools extends Service {
  registered = new Map()

  constructor(ctx) {
    super(ctx, 'tools')
  }

  register(def) {
    this.registered.set(def.name, def)
    return () => this.registered.delete(def.name)
  }
}

const WED_1300 = Date.UTC(2026, 7, 19, 13, 30)
const WED_0810 = Date.UTC(2026, 7, 19, 8, 10)

function usageEvent(seq, turn, step, time, over = {}) {
  return {
    seq,
    type: 'assistant/message',
    time,
    data: {
      turn,
      step,
      message: {},
      usage: {
        inputTokens: 1e6, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...over,
      },
    },
  }
}

/** Boot a context with the registry, a tool recorder, and this plugin. */
async function boot(config = { alternatives: 8 }) {
  const ctx = new Context()
  ctx.plugin(SessionProjectionRegistry, {})
  ctx.plugin(RecordingTools, {})
  ctx.plugin(plugin, config)
  await new Promise((resolve) => { setTimeout(resolve, 50) })
  return ctx
}

/** Feed events into the registry the way the session layer does. */
function drive(ctx, events) {
  const session = { events: [] }
  for (const event of events) {
    session.events.push(event)
    ctx.emit('session/event', session, event)
  }
  return session
}

test('the plugin composes into a real context and registers its tool', async () => {
  const ctx = await boot()
  assert.ok(ctx.sessionProjections, 'registry did not boot')
  assert.ok(ctx.tools.registered.has('switch_cost'), 'tool was not registered')
})

test('the real registry accepts the projection definition', async () => {
  const ctx = await boot()
  const session = drive(ctx, [{
    seq: 0,
    type: 'request/context',
    time: WED_1300,
    data: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
  }])
  assert.deepEqual(ctx.sessionProjections.stateOf(session, 'switchCost').routes, {})
})

test('driving real events through the registry produces a priced report', async () => {
  const ctx = await boot()
  const session = drive(ctx, [
    {
      seq: 0,
      type: 'request/context',
      time: WED_1300,
      data: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    },
    usageEvent(1, 1, 1, WED_1300),
    usageEvent(2, 1, 2, WED_0810),
  ])

  const tool = ctx.tools.registered.get('switch_cost')
  const value = await tool.execute({}, { agent: { session } })

  assert.equal(value.tokens.input, 2e6)
  assert.equal(value.actual.length, 1)
  // One million input tokens off-peak at $0.22, one million peak at $0.44.
  assert.equal(Number(value.actual[0].cost.toFixed(6)), 0.66)
  assert.deepEqual([...value.actual[0].ratesApplied].sort(), ['offPeak', 'peak'])
  assert.equal(value.alternatives.length, 8)
  assert.ok(value.caveats.length > 0)
})

test('the state the fold produces validates against its own stateSchema', async () => {
  const ctx = await boot()
  const session = drive(ctx, [
    { seq: 0, type: 'request/context', time: WED_1300, data: { provider: 'p', model: 'm' } },
    usageEvent(1, 1, 1, WED_1300),
  ])
  const state = ctx.sessionProjections.stateOf(session, 'switchCost')
  // The persisted projection cache validates state with this schema before
  // reusing it; a schema that rejects its own fold output silently disables
  // checkpointing.
  assert.deepEqual(definition.stateSchema(JSON.parse(JSON.stringify(state))), state)
})

test('an empty initial state also validates', () => {
  assert.deepEqual(definition.stateSchema(definition.init()), definition.init())
})

test('the alternatives limit comes from config', async () => {
  const ctx = await boot({ alternatives: 2 })
  const session = drive(ctx, [
    { seq: 0, type: 'request/context', time: WED_1300, data: { provider: 'openai', model: 'gpt-5.6-luna' } },
    usageEvent(1, 1, 1, WED_1300),
  ])
  const tool = ctx.tools.registered.get('switch_cost')
  const value = await tool.execute({}, { agent: { session } })
  assert.equal(value.alternatives.length, 2)
})

test('a call with no owning agent session is rejected', async () => {
  const ctx = await boot()
  const tool = ctx.tools.registered.get('switch_cost')
  // defineTool wraps execute, so the guard surfaces as a rejection rather than
  // a synchronous throw.
  await assert.rejects(async () => tool.execute({}, {}), /owning agent session/)
})

test('without a projection registry the plugin registers nothing', async () => {
  const ctx = new Context()
  ctx.plugin(RecordingTools, {})
  ctx.plugin(plugin, { alternatives: 8 })
  await new Promise((resolve) => { setTimeout(resolve, 50) })
  assert.equal(ctx.tools.registered.size, 0)
})
