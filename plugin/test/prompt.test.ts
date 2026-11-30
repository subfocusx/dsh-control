import assert from 'node:assert/strict'
import test from 'node:test'
import {
  deniesWholeMcpSurface,
  normalizeConfig,
  shouldStripMcpPromptSection,
  validatePolicies,
} from '../src/policy.ts'
import type { LoggerLike, Policy } from '../src/policy.ts'
import {
  createPromptStripper,
  isMcpPromptSection,
  MCP_INSTRUCTIONS_PREFIX,
  MCP_RESOURCE_SECTION,
} from '../src/prompt.ts'
import type { AssembleListener, PresentationLike } from '../src/prompt.ts'

/** The invitation `dsh-mcp-resources` builds, verbatim in shape (src/index.ts:68). */
const SERVERS = ['bitwarden', 'chrome-devtools', 'context7', 'playwright', 'sequential-thinking']
const RESOURCE_TEXT = '## MCP resource servers\n\n'
  + 'Use list_mcp_resources, list_mcp_resource_templates, or read_mcp_resource with one of these names '
  + `as the server argument: ${JSON.stringify(SERVERS)}.`

const OTHER_SECTIONS = [
  { name: 'harness:identity', text: 'You are an AI agent powered by DeepSeek Harness.' },
  { name: 'tool-read', text: '## Reading files\n\nUse read.' },
]

function loggerDouble() {
  const lines: string[] = []
  const log: LoggerLike = {
    debug: message => { lines.push(`debug ${message}`) },
    info: message => { lines.push(`info ${message}`) },
    warn: message => { lines.push(`warn ${message}`) },
    error: message => { lines.push(`error ${message}`) },
  }
  return { log, lines }
}

/** One agent's scoped event bus and the listeners registered through it. */
function agentDouble(preset: string | undefined) {
  const listeners: AssembleListener[] = []
  const agent = {
    ctx: {
      session: preset === undefined ? {} : { header: { agentPreset: preset } },
      on(event: string, listener: AssembleListener) {
        if (event !== 'system-prompt/assemble') throw new Error(`unexpected event ${event}`)
        listeners.push(listener)
        return () => {
          const index = listeners.indexOf(listener)
          if (index >= 0) listeners.splice(index, 1)
        }
      },
    },
  }
  return { agent, listeners }
}

/**
 * Run the registered waterfall for one assembly, the way
 * `SystemPrompt.assemble()` does: each listener receives the presentation, its
 * assembly context and the continuation.
 */
async function assemble(listeners: readonly AssembleListener[], sections: Array<{ name: string, text: string }>) {
  const presentation: PresentationLike = {
    sections: sections.map(section => ({ ...section })),
    contexts: [],
    variables: {},
  }
  const step = async (index: number): Promise<PresentationLike> =>
    index >= listeners.length
      ? presentation
      : listeners[index]!(presentation, { scope: {} }, () => step(index + 1))
  return step(0)
}

const names = (assembly: PresentationLike): string[] =>
  (assembly.sections ?? []).map(section => String(section.name))

const textOf = (assembly: PresentationLike): string =>
  (assembly.sections ?? []).map(section => String(section.text ?? '')).join('\n\n')

function stripperFor(policies: Record<string, Policy>, lines: string[], presetIdOf = (agent: object) =>
  ((agent as { ctx?: { session?: { header?: { agentPreset?: string } } } }).ctx?.session?.header?.agentPreset)) {
  return createPromptStripper({
    logger: {
      debug: message => { lines.push(`debug ${message}`) },
      info: message => { lines.push(`info ${message}`) },
      warn: message => { lines.push(`warn ${message}`) },
      error: message => { lines.push(`error ${message}`) },
    },
    policies,
    presetIdOf,
  })
}

test('$mcp in deny strips the MCP resource section and keeps every other section', async () => {
  const { lines } = loggerDouble()
  const stripper = stripperFor({ researcher: { deny: ['$mcp'] } }, lines)
  const { agent, listeners } = agentDouble('researcher')
  stripper.onAgentCreated({ agent })
  assert.deepEqual(stripper.presets(), ['researcher'])
  assert.equal(listeners.length, 1)

  const out = await assemble(listeners, [
    OTHER_SECTIONS[0]!,
    { name: MCP_RESOURCE_SECTION, text: RESOURCE_TEXT },
    { name: `${MCP_INSTRUCTIONS_PREFIX}bitwarden`, text: 'Bitwarden instructions' },
    OTHER_SECTIONS[1]!,
  ])
  assert.deepEqual(names(out), ['harness:identity', 'tool-read'])
  assert.doesNotMatch(textOf(out), /MCP resource servers/)
  assert.ok(lines.some(line => line.startsWith('debug ') && line.includes('stripped 2 MCP prompt section(s)')))
  // The measured +231 characters are gone together with the section.
  assert.ok(lines.some(line => line.includes(`; ${RESOURCE_TEXT.length + 'Bitwarden instructions'.length} chars)`)))
})

test('an assembly without MCP sections is returned unchanged, not rebuilt', async () => {
  const { lines } = loggerDouble()
  const stripper = stripperFor({ researcher: { deny: ['$mcp'] } }, lines)
  const { agent, listeners } = agentDouble('researcher')
  stripper.onAgentCreated({ agent })

  const sent: PresentationLike = { sections: OTHER_SECTIONS.map(section => ({ ...section })), contexts: [], variables: {} }
  const out = await listeners[0]!(sent, { scope: {} }, async () => sent)
  assert.equal(out, sent)
  assert.deepEqual(names(out), ['harness:identity', 'tool-read'])
  assert.equal(lines.some(line => line.includes('MCP prompt section(s)')), false)
})

test('a policy that does not close the MCP surface installs nothing', async () => {
  for (const policy of [
    { deny: ['skill'] },
    { allow: ['$mcp'] },
    { deny: ['mcp__bitwarden'] },
  ] satisfies Policy[]) {
    const { lines } = loggerDouble()
    const stripper = stripperFor({ researcher: policy }, lines)
    const { agent, listeners } = agentDouble('researcher')
    stripper.onAgentCreated({ agent })
    assert.equal(listeners.length, 0, `no filter for ${JSON.stringify(policy)}`)
    assert.deepEqual(stripper.presets(), [])
  }
})

test('an agent without a policy or preset is never touched', async () => {
  const { lines } = loggerDouble()
  const stripper = stripperFor({ researcher: { deny: ['$mcp'] } }, lines)
  const chief = agentDouble('chief')
  const presetsFree = agentDouble(undefined)
  stripper.onAgentCreated({ agent: chief.agent })
  stripper.onAgentCreated({ agent: presetsFree.agent })
  assert.equal(chief.listeners.length, 0)
  assert.equal(presetsFree.listeners.length, 0)
  assert.equal(lines.length, 0)
})

test('the filter is idempotent per agent and across assemblies', async () => {
  const { lines } = loggerDouble()
  const stripper = stripperFor({ researcher: { deny: ['$mcp'] } }, lines)
  const { agent, listeners } = agentDouble('researcher')
  stripper.onAgentCreated({ agent })
  stripper.onAgentCreated({ agent })
  stripper.onAgentCreated({ agent })
  assert.equal(listeners.length, 1, 'one listener per agent, not one per event')

  const sections = [...OTHER_SECTIONS, { name: MCP_RESOURCE_SECTION, text: RESOURCE_TEXT }]
  const first = await assemble(listeners, sections)
  const second = await assemble(listeners, sections)
  assert.deepEqual(names(first), names(second))
  assert.deepEqual(names(second), ['harness:identity', 'tool-read'])
})

test('an explicit boolean overrides the automatic rule in both directions', async () => {
  const keep = { deny: ['$mcp'], stripMcpPromptSection: false } satisfies Policy
  const drop = { deny: ['skill'], stripMcpPromptSection: true } satisfies Policy
  assert.equal(shouldStripMcpPromptSection(keep), false)
  assert.equal(shouldStripMcpPromptSection(drop), true)

  const kept = loggerDouble()
  const keptStripper = stripperFor({ researcher: keep }, kept.lines)
  const keptAgent = agentDouble('researcher')
  keptStripper.onAgentCreated({ agent: keptAgent.agent })
  assert.equal(keptAgent.listeners.length, 0)

  const dropped = loggerDouble()
  const droppedStripper = stripperFor({ researcher: drop }, dropped.lines)
  const droppedAgent = agentDouble('researcher')
  droppedStripper.onAgentCreated({ agent: droppedAgent.agent })
  const out = await assemble(droppedAgent.listeners, [{ name: MCP_RESOURCE_SECTION, text: RESOURCE_TEXT }])
  assert.deepEqual(names(out), [])
})

test('only MCP-authored sections are matched by name', () => {
  assert.equal(isMcpPromptSection(MCP_RESOURCE_SECTION), true)
  assert.equal(isMcpPromptSection('mcp:bitwarden'), true)
  assert.equal(isMcpPromptSection('notes:mcp-tips'), false)
  assert.equal(isMcpPromptSection('harness:identity'), false)
  assert.equal(isMcpPromptSection(undefined), false)
  assert.equal(isMcpPromptSection(42), false)
})

test('a broken event bus is logged and never breaks agent creation', async () => {
  const { lines } = loggerDouble()
  const stripper = stripperFor({ researcher: { deny: ['$mcp'] } }, lines)
  const agent = {
    ctx: {
      session: { header: { agentPreset: 'researcher' } },
      on() { throw new Error('bus is gone') },
    },
  }
  assert.doesNotThrow(() => { stripper.onAgentCreated({ agent }) })
  assert.ok(lines.some(line => line.startsWith('error ') && line.includes('bus is gone')))

  // No scoped bus at all: warn, do not throw.
  assert.doesNotThrow(() => {
    stripper.onAgentCreated({ agent: { ctx: { session: { header: { agentPreset: 'researcher' } } } } })
  })
  assert.ok(lines.some(line => line.startsWith('warn ') && line.includes('no scoped event bus')))
})

test('dispose lifts the listener so later assemblies keep the section', async () => {
  const { lines } = loggerDouble()
  const stripper = stripperFor({ researcher: { deny: ['$mcp'] } }, lines)
  const { agent, listeners } = agentDouble('researcher')
  stripper.onAgentCreated({ agent })
  assert.equal(listeners.length, 1)
  stripper.dispose()
  assert.equal(listeners.length, 0)
  const out = await assemble(listeners, [{ name: MCP_RESOURCE_SECTION, text: RESOURCE_TEXT }])
  assert.deepEqual(names(out), [MCP_RESOURCE_SECTION])
  // A disposed driver ignores further agents instead of resurrecting itself.
  stripper.onAgentCreated({ agent: agentDouble('researcher').agent })
  assert.equal(listeners.length, 0)
})

test('the config keeps the tri-state and rejects a non-boolean', () => {
  const config = normalizeConfig({
    policies: {
      auto: { deny: ['$mcp'] },
      off: { deny: ['$mcp'], stripMcpPromptSection: false },
      on: { deny: ['skill'], stripMcpPromptSection: true },
    },
  })
  assert.equal(config.policies.auto?.stripMcpPromptSection, undefined)
  assert.equal(shouldStripMcpPromptSection(config.policies.auto!), true)
  assert.equal(shouldStripMcpPromptSection(config.policies.off!), false)
  assert.equal(shouldStripMcpPromptSection(config.policies.on!), true)

  const problems = validatePolicies({
    broken: { deny: ['$mcp'], stripMcpPromptSection: 'yes' as unknown as boolean },
  })
  assert.deepEqual(problems.map(problem => problem.message), ['`stripMcpPromptSection` must be a boolean'])
})

test('$mcp and a literal mcp__* deny are the same whole-surface denial', () => {
  assert.equal(deniesWholeMcpSurface(['$mcp']), true)
  assert.equal(deniesWholeMcpSurface(['mcp__*']), true)
  assert.equal(deniesWholeMcpSurface(['$mcp', 'skill']), true)
  assert.equal(deniesWholeMcpSurface(['mcp__bitwarden']), false)
  assert.equal(deniesWholeMcpSurface([]), false)
  assert.equal(deniesWholeMcpSurface(undefined), false)
})
