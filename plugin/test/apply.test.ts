import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, Config, name } from '../src/index.ts'
import type { ToolFilter } from '../src/policy.ts'

/** Minimal Cordis-context double for the plugin's own wiring. */
function hostDouble() {
  const handlers = new Map<string, (payload: unknown) => unknown>()
  const cleanups: Array<() => void> = []
  const lines: string[] = []
  const calls: ToolFilter[] = []
  const lifted: number[] = []
  let disposerId = 0
  const ctx = {
    tools: {
      definitions(scope?: unknown) {
        const names = scope === undefined ? ['mcp__a__x', 'tool-fs'] : ['mcp__a__x', 'tool-fs']
        return names.map(name => ({ name }))
      },
      restrict(filter: ToolFilter) {
        calls.push(filter)
        const id = disposerId++
        return () => { lifted.push(id) }
      },
    },
    logger: {
      info: (message: string) => { lines.push(`info ${message}`) },
      warn: (message: string) => { lines.push(`warn ${message}`) },
      error: (message: string) => { lines.push(`error ${message}`) },
      debug: (message: string) => { lines.push(`debug ${message}`) },
    },
    get: () => undefined,
    on(event: string, handler: (payload: unknown) => unknown) {
      handlers.set(event, handler)
      return () => { handlers.delete(event) }
    },
    effect(callback: () => () => void) { cleanups.push(callback()) },
  }
  return { ctx, handlers, cleanups, lines, calls, lifted }
}

test('apply wires both events and lifts restrictions on unload', () => {
  assert.equal(name, 'tool-visibility')
  assert.equal(typeof Config, 'object')
  const host = hostDouble()
  apply(host.ctx as never, { policies: { researcher: { deny: ['mcp__*'] } }, onUnknown: 'match' })

  assert.ok(host.handlers.has('agent/created'))
  assert.ok(host.handlers.has('tools/change'))

  host.handlers.get('agent/created')?.({
    agent: { ctx: host.ctx, session: { header: { agentPreset: 'researcher' } } },
  })
  assert.deepEqual(host.calls, [{ deny: ['mcp__a__x'] }])

  assert.equal(host.cleanups.length, 1)
  host.cleanups[0]?.()
  assert.deepEqual(host.lifted, [0])
})

test('an invalid policy is logged and skipped while valid ones still apply', () => {
  const host = hostDouble()
  apply(host.ctx as never, {
    policies: { empty: {}, researcher: { deny: ['mcp__*'] } },
    onUnknown: 'match',
  })
  assert.ok(host.lines.some(line => line.startsWith('error ') && line.includes('policy "empty" ignored')))

  host.handlers.get('agent/created')?.({
    agent: { ctx: host.ctx, session: { header: { agentPreset: 'researcher' } } },
  })
  assert.deepEqual(host.calls, [{ deny: ['mcp__a__x'] }])
})

test('restrict is called through the agent context, not the host context', () => {
  const host = hostDouble()
  const agentCalls: ToolFilter[] = []
  const agentCtx = {
    tools: {
      definitions() { return ['mcp__a__x', 'tool-fs'].map(name => ({ name })) },
      restrict(filter: ToolFilter) {
        agentCalls.push(filter)
        return () => {}
      },
    },
  }
  apply(host.ctx as never, { policies: { researcher: { deny: ['mcp__*'] } }, onUnknown: 'match' })
  host.handlers.get('agent/created')?.({
    agent: { ctx: agentCtx, session: { header: { agentPreset: 'researcher' } } },
  })
  assert.deepEqual(agentCalls, [{ deny: ['mcp__a__x'] }])
  assert.deepEqual(host.calls, [], 'the host-scoped registry must not be touched')
})

test('apply registers the MCP prompt filter only for presets that close MCP', () => {
  const host = hostDouble()
  apply(host.ctx as never, {
    policies: { researcher: { deny: ['$mcp'] }, chief: { deny: ['skill'] } },
    onUnknown: 'match',
  })
  assert.ok(host.lines.some(line => line.startsWith('info ') && line.includes('MCP prompt sections stripped for: researcher')))
  assert.equal(host.lines.some(line => line.includes('stripped for: chief')), false)

  host.handlers.get('agent/created')?.({
    agent: { ctx: host.ctx, session: { header: { agentPreset: 'researcher' } } },
  })
  assert.ok(host.handlers.has('system-prompt/assemble'), 'filter listener mounted on the agent scope')

  // An unmasked preset goes through the same handler without touching the prompt.
  host.handlers.get('system-prompt/assemble')?.({}, {}, async () => ({}))
  host.handlers.get('agent/created')?.({
    agent: { ctx: host.ctx, session: { header: { agentPreset: 'chief' } } },
  })
  assert.deepEqual(host.calls.length, 1, 'chief is never restricted')
})
