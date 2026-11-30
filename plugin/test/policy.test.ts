import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ALIASES,
  MCP_ALIAS,
  MCP_ALIAS_PATTERNS,
  aliasExpansions,
  createToolVisibility,
  expandPatterns,
  expandPolicy,
  isAlias,
  normalizeConfig,
  partitionPolicies,
  validatePolicies,
} from '../src/policy.ts'
import type { LoggerLike, Policy, ToolFilter } from '../src/policy.ts'

/** Logger double recording every call. */
function recordingLogger() {
  const lines: string[] = []
  const log: LoggerLike = {
    debug: message => { lines.push(`debug ${message}`) },
    info: message => { lines.push(`info ${message}`) },
    warn: message => { lines.push(`warn ${message}`) },
    error: message => { lines.push(`error ${message}`) },
  }
  return { log, lines }
}

/** Registry double: global and agent-scope names, optional throw, change hook. */
function registryDouble(options: {
  global?: string[]
  scoped?: string[]
  throwOn?: (filter: ToolFilter) => boolean
  onChange?: () => void
}) {
  const calls: ToolFilter[] = []
  const globalNames = options.global ?? []
  const scopedNames = options.scoped ?? globalNames
  let live = [...scopedNames]
  const tools = {
    definitions(scope?: unknown) {
      const names = scope === undefined ? globalNames : live
      return names.map(name => ({ name }))
    },
    restrict(filter: ToolFilter) {
      const known = new Set(globalNames)
      const named = [...filter.allow ?? [], ...filter.deny ?? []]
      if (options.throwOn?.(filter) === true || named.some(name => !known.has(name))) {
        throw new Error(`unknown global tool: ${named.filter(name => !known.has(name)).join(', ')}`)
      }
      calls.push(filter)
      options.onChange?.()
      return () => { calls.push({ allow: [], deny: [] }) }
    },
  }
  return {
    tools,
    calls,
    /** A newly appeared global tool (an MCP server registering late). */
    addScoped(name: string) {
      globalNames.push(name)
      live.push(name)
    },
  }
}

test('deny globs expand to concrete names', () => {
  const expansion = expandPolicy(
    { deny: ['mcp__*', 'tool-*'] },
    ['mcp__a__x', 'tool-fs', 'other', 'mcp__b__y'],
  )
  assert.deepEqual(expansion.filter, { deny: ['mcp__a__x', 'tool-fs', 'mcp__b__y'] })
  assert.deepEqual(expansion.unmatched, [])
})

test('allow and deny in one policy are passed together; deny wins in the registry', () => {
  const registry = registryDouble({ global: ['tool-fs', 'tool-fs-search', 'mcp__a__x'] })
  const policy: Policy = { allow: ['tool-*'], deny: ['tool-fs-search'] }
  const expansion = expandPolicy(policy, ['tool-fs', 'tool-fs-search', 'mcp__a__x'])
  assert.deepEqual(expansion.filter, {
    allow: ['tool-fs', 'tool-fs-search'],
    deny: ['tool-fs-search'],
  })
  const logger = recordingLogger()
  const visibility = createToolVisibility({
    registryOf: () => registry.tools,
    logger: logger.log,
    policies: { researcher: policy },
    onUnknown: 'match',
    presetIdOf: () => 'researcher',
  })
  visibility.onAgentCreated({ agent: {} })
  assert.deepEqual(registry.calls, [{ allow: ['tool-fs', 'tool-fs-search'], deny: ['tool-fs-search'] }])
})

test('unmatched patterns are reported, and onUnknown=error logs them', () => {
  const policy: Policy = { deny: ['mcp__*', 'ghost-*'] }
  const expansion = expandPolicy(policy, ['mcp__a__x'])
  assert.deepEqual(expansion.unmatched, ['ghost-*'])

  const logger = recordingLogger()
  const registry = registryDouble({ global: ['mcp__a__x'] })
  const visibility = createToolVisibility({
    registryOf: () => registry.tools,
    logger: logger.log,
    policies: { tester: policy },
    onUnknown: 'error',
    presetIdOf: () => 'tester',
  })
  visibility.onAgentCreated({ agent: {} })
  assert.ok(logger.lines.some(line => line.startsWith('error ') && line.includes('ghost-*')),
    `expected an error line naming ghost-*, got: ${logger.lines.join(' | ')}`)
})

test('validation rejects empty, malformed and reserved-name policies', () => {
  const problems = validatePolicies({
    empty: {},
    badAllow: { allow: [] },
    runCode: { deny: ['run_code'] },
    notStrings: { deny: ['ok', 42 as unknown as string] },
    fine: { deny: ['mcp__*'] },
  })
  const byPreset = new Map(problems.map(problem => [problem.preset, problem.message]))
  assert.match(byPreset.get('empty') ?? '', /allow.*deny/)
  assert.match(byPreset.get('badAllow') ?? '', /allow.*deny/)
  assert.match(byPreset.get('runCode') ?? '', /reserved/)
  assert.match(byPreset.get('notStrings') ?? '', /list/)
  assert.equal(byPreset.has('fine'), false)

  const { valid } = partitionPolicies({ empty: {}, fine: { deny: ['mcp__*'] } })
  assert.deepEqual(Object.keys(valid), ['fine'])
})

test('a materialized empty allow list does not mean "keep nothing"', () => {
  // Schemastery fills a missing `allow` with []; a deny-only policy must keep
  // working and must restrict by deny only.
  const expansion = expandPolicy({ allow: [], deny: ['mcp__*'] }, ['mcp__a__x', 'tool-fs'])
  assert.deepEqual(expansion.filter, { deny: ['mcp__a__x'] })
  assert.deepEqual(validatePolicies({ p: { allow: [], deny: ['mcp__*'] } }), [])
  const both = expandPolicy({ allow: [], deny: [] }, ['tool-fs'])
  assert.equal(both.filter, undefined)
})

test('normalizeConfig fills defaults and drops malformed entries', () => {
  assert.deepEqual(normalizeConfig(undefined), { policies: {}, onUnknown: 'match' })
  assert.equal(normalizeConfig({ onUnknown: 'nope' }).onUnknown, 'match')
  assert.equal(normalizeConfig({ onUnknown: 'ignore' }).onUnknown, 'ignore')
  const config = normalizeConfig({ policies: { p: { deny: ['a', 1] }, q: null } })
  assert.deepEqual(config.policies, { p: { deny: ['a'] } })
})

test('restrict failure falls back to names that are also global, and logs the degradation', () => {
  // The agent sees a scope-local name the global registry does not know; the
  // first restrict must throw exactly like the real registry does.
  const registry = registryDouble({
    global: ['mcp__a__x', 'tool-fs'],
    scoped: ['mcp__a__x', 'tool-fs', 'own-only'],
    throwOn: filter => [...filter.deny ?? []].includes('own-only'),
  })
  const logger = recordingLogger()
  const visibility = createToolVisibility({
    registryOf: () => registry.tools,
    logger: logger.log,
    policies: { coder: { deny: ['mcp__*', 'own-*'] } },
    onUnknown: 'match',
    presetIdOf: () => 'coder',
  })
  visibility.onAgentCreated({ agent: {} })

  assert.equal(registry.calls.length, 1)
  assert.deepEqual(registry.calls[0], { deny: ['mcp__a__x'] })
  assert.ok(logger.lines.some(line => line.startsWith('warn ') && line.includes('retrying with names that are also global')),
    `expected the retry warning, got: ${logger.lines.join(' | ')}`)
  assert.ok(logger.lines.some(line => line.startsWith('info ') && line.includes('degraded to global-name restriction')),
    `expected the degradation note, got: ${logger.lines.join(' | ')}`)
})

test('late tool names matching deny are appended once (reentrant change events)', () => {
  let visibilityRef: ReturnType<typeof createToolVisibility> | undefined
  const registry = registryDouble({
    global: ['tool-fs'],
    scoped: ['tool-fs'],
    onChange: () => { visibilityRef?.onToolsChange() },
  })
  const logger = recordingLogger()
  const visibility = createToolVisibility({
    registryOf: () => registry.tools,
    logger: logger.log,
    policies: { tester: { deny: ['mcp__*'] } },
    onUnknown: 'match',
    presetIdOf: () => 'tester',
  })
  visibilityRef = visibility
  visibility.onAgentCreated({ agent: {} })
  assert.deepEqual(registry.calls, []) // nothing to deny yet: deny expanded to []

  registry.addScoped('mcp__late__ping')
  visibility.onToolsChange()
  visibility.onToolsChange() // idempotent: the name is already known
  assert.equal(registry.calls.length, 1)
  assert.deepEqual(registry.calls[0], { deny: ['mcp__late__ping'] })

  registry.addScoped('mcp__late__pong')
  visibility.onToolsChange()
  assert.equal(registry.calls.length, 2)
  assert.deepEqual(registry.calls[1], { deny: ['mcp__late__pong'] })

  // A change for unrelated names must not append anything.
  registry.addScoped('tool-fs-search')
  visibility.onToolsChange()
  assert.equal(registry.calls.length, 2)
})

test('a throwing listener never leaks an exception', () => {
  const logger = recordingLogger()
  const tools = {
    definitions() { throw new Error('registry exploded') },
    restrict() { return () => {} },
  }
  const visibility = createToolVisibility({
    registryOf: () => tools,
    logger: logger.log,
    policies: { chief: { deny: ['mcp__*'] } },
    onUnknown: 'match',
    presetIdOf: () => 'chief',
  })
  assert.doesNotThrow(() => visibility.onAgentCreated({ agent: {} }))
  assert.ok(logger.lines.some(line => line.startsWith('error ') && line.includes('contained')),
    `expected a contained error, got: ${logger.lines.join(' | ')}`)
  assert.deepEqual(visibility.snapshot(), [])
})

test('an agent without a preset or without a policy is untouched', () => {
  const registry = registryDouble({ global: ['tool-fs'] })
  const logger = recordingLogger()
  const visibility = createToolVisibility({
    registryOf: () => registry.tools,
    logger: logger.log,
    policies: { researcher: { deny: ['mcp__*'] } },
    onUnknown: 'match',
    presetIdOf: () => undefined,
  })
  visibility.onAgentCreated({ agent: {} })
  assert.deepEqual(registry.calls, [])
  assert.deepEqual(visibility.snapshot(), [])
})

test('$mcp is a service alias over the whole MCP surface', () => {
  assert.equal(MCP_ALIAS, '$mcp')
  assert.deepEqual(MCP_ALIAS_PATTERNS, [
    'mcp__*',
    'list_mcp_resources',
    'list_mcp_resource_templates',
    'read_mcp_resource',
  ])
  assert.deepEqual(ALIASES, { $mcp: MCP_ALIAS_PATTERNS })
  assert.equal(isAlias('$mcp'), true)
  assert.equal(isAlias('mcp__*'), false)
  assert.deepEqual(expandPatterns(['$mcp']), [...MCP_ALIAS_PATTERNS])
  // Order is preserved and normal globs are untouched.
  assert.deepEqual(expandPatterns(['tool-*', '$mcp', 'read']), ['tool-*', ...MCP_ALIAS_PATTERNS, 'read'])
  assert.deepEqual(aliasExpansions(['tool-*', '$mcp', '$mcp']), [{ alias: '$mcp', patterns: MCP_ALIAS_PATTERNS }])
  assert.deepEqual(aliasExpansions(['tool-*']), [])
})

test('$mcp expands in deny and in allow, combined with ordinary globs', () => {
  const names = [
    'tool-fs', 'read', 'write', 'bash',
    'mcp__bitwarden__status',
    'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
    'skill',
  ]
  const denied = expandPolicy({ deny: ['$mcp'] }, names)
  assert.deepEqual(denied.deny, [
    'mcp__bitwarden__status',
    'list_mcp_resources',
    'list_mcp_resource_templates',
    'read_mcp_resource',
  ])
  assert.deepEqual(denied.unmatched, [])
  assert.deepEqual(denied.aliases, [{ alias: '$mcp', patterns: MCP_ALIAS_PATTERNS }])

  const combined = expandPolicy({ deny: ['$mcp', 'ski*'] }, names)
  assert.deepEqual(combined.deny, [...denied.deny, 'skill'])
  assert.deepEqual(combined.unmatched, [])

  // `allow: ["$mcp"]` keeps exactly the MCP surface (what chief would need).
  const allowed = expandPolicy({ allow: ['$mcp'] }, names)
  assert.deepEqual(allowed.allow, denied.deny)
  assert.deepEqual(allowed.filter, { allow: denied.deny })

  // Both lists in one policy: `$mcp` resolves independently in each.
  const both = expandPolicy({ allow: ['read', '$mcp'], deny: ['$mcp'] }, names)
  assert.deepEqual(both.filter, { allow: ['read', ...denied.deny], deny: denied.deny })
})

test('an unknown $… token fails validation with a readable message', () => {
  const problems = validatePolicies({
    typo: { deny: ['$mcpp'] },
    dollarShell: { deny: ['$HOME'] },
    fine: { deny: ['$mcp'] },
    mixed: { allow: ['$mcp'], deny: ['mcp__*'] },
  })
  const byPreset = new Map(problems.map(problem => [problem.preset, problem.message]))
  assert.match(byPreset.get('typo') ?? '', /unknown alias `\$mcpp`/)
  assert.match(byPreset.get('typo') ?? '', /known aliases: \$mcp/)
  assert.match(byPreset.get('dollarShell') ?? '', /unknown alias `\$HOME`/)
  assert.equal(byPreset.has('fine'), false)
  assert.equal(byPreset.has('mixed'), false)
  // A rejected row is dropped whole, so a half-valid alias policy never applies.
  const { valid } = partitionPolicies({ typo: { deny: ['$mcpp'] }, fine: { deny: ['$mcp'] } })
  assert.deepEqual(Object.keys(valid), ['fine'])
  // The token is not silently treated as a glob that matches nothing.
  const expansion = expandPolicy({ deny: ['$mcpp'] }, ['tool-fs'])
  assert.deepEqual(expansion.deny, [])
  assert.deepEqual(expansion.unmatched, ['$mcpp'])
})

test('a late MCP tool is denied under $mcp', () => {
  const registry = registryDouble({ global: ['tool-fs', 'list_mcp_resources'] })
  const logger = recordingLogger()
  const visibility = createToolVisibility({
    registryOf: () => registry.tools,
    logger: logger.log,
    policies: { researcher: { deny: ['$mcp'] } },
    onUnknown: 'match',
    presetIdOf: () => 'researcher',
  })
  visibility.onAgentCreated({ agent: {} })
  assert.deepEqual(registry.calls, [{ deny: ['list_mcp_resources'] }])

  registry.addScoped('mcp__late__ping')
  visibility.onToolsChange()
  assert.deepEqual(registry.calls[1], { deny: ['mcp__late__ping'] })

  // A late non-MCP tool stays visible.
  registry.addScoped('tool-fs-search')
  visibility.onToolsChange()
  assert.equal(registry.calls.length, 2)
})
