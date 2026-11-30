/**
 * Preset policy model, config validation, glob expansion and the
 * `agent/created` → `tools.restrict()` driver. Kept free of the harness
 * imports so the matcher, expansion and late-glue behaviour are testable
 * against a small registry double.
 *
 * @module dsh-tool-visibility/policy
 */

import { matchesAny } from './glob.ts'

/** How a pattern that expands to no visible tool name is reported. */
export type OnUnknown = 'ignore' | 'error' | 'match'

/** One preset's mask. At least one of the two lists must be non-empty. */
export interface Policy {
  /** Keep only tool names matching one of these globs. */
  allow?: string[]
  /** Remove tool names matching one of these globs; wins over `allow`. */
  deny?: string[]
}

/** The object handed to `agent.ctx.tools.restrict()`. */
export interface ToolFilter {
  allow?: string[]
  deny?: string[]
}

/** Validated plugin config. */
export interface Config {
  policies: Record<string, Policy>
  onUnknown: OnUnknown
}

/** Logger surface used by the service (a subset of the Cordis logger). */
export interface LoggerLike {
  debug?(message: string): void
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

/** A tool definition as far as this plugin cares. */
export interface ToolDefinitionLike {
  name: string
}

/** The registry surface used by this plugin. */
export interface ToolRegistryLike {
  definitions(scope?: unknown): readonly ToolDefinitionLike[]
  restrict(filter: ToolFilter): () => void
}

/** One rejected policy row. */
export interface PolicyProblem {
  preset: string
  message: string
}

/** Result of expanding one policy against one name set. */
export interface Expansion {
  /** Filter to pass to `restrict`, or undefined when nothing would change. */
  filter?: ToolFilter
  /** Concrete allow names (empty when the policy has no `allow`). */
  allow: string[]
  /** Concrete deny names (empty when the policy has no `deny`). */
  deny: string[]
  /** `allow` patterns that matched no name. */
  unmatchedAllow: string[]
  /** `deny` patterns that matched no name. */
  unmatchedDeny: string[]
  /** Union of both unmatched lists, in policy order. */
  unmatched: string[]
}

/** Dependencies of {@link createToolVisibility}. */
export interface VisibilityTransport {
  /**
   * The agent's own scoped registry (`agent.ctx.tools`). `restrict()` reads the
   * scope from the *accessing* context, so it must be reached through the agent
   * context — the plugin's host context would make it throw.
   */
  registryOf(agent: object): ToolRegistryLike
  logger: LoggerLike
  policies: Record<string, Policy>
  onUnknown: OnUnknown
  /** Preset id of a live agent: composed preset first, session header second. */
  presetIdOf(agent: object): string | undefined
}

/** One preset's per-agent bookkeeping, exposed for tests. */
export interface TrackingSnapshot {
  presetId: string
  disposers: number
  known: number
}

/** The driver wired to the harness events. */
export interface ToolVisibility {
  /** Apply the agent's preset policy. Never throws. */
  onAgentCreated(payload: { agent?: unknown }): void
  /** Append deny for tool names that appeared after the agent was created. */
  onToolsChange(): void
  /** Lift every restriction this plugin applied. */
  dispose(): void
  /** Diagnostics: one row per tracked agent (tests and logs). */
  snapshot(): TrackingSnapshot[]
}

const ON_UNKNOWN: readonly OnUnknown[] = ['ignore', 'error', 'match']
const RESERVED = 'run_code'
const LOG_PREFIX = 'tool-visibility'

/** Human-readable message for an unknown thrown value. */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Normalize raw loader config into {@link Config}.
 *
 * Applied both to Schemastery's output and to the hand-written fallback, so a
 * deployment without `@deepseek-ai/schemastery` still runs with the documented
 * defaults instead of failing to load.
 * @param raw - config as written in the patch layer.
 * @returns policies (only well-typed entries) and the `onUnknown` mode.
 */
export function normalizeConfig(raw: unknown): Config {
  const source = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const policies: Record<string, Policy> = {}
  const rawPolicies = source.policies
  if (rawPolicies !== null && typeof rawPolicies === 'object' && !Array.isArray(rawPolicies)) {
    for (const [preset, value] of Object.entries(rawPolicies as Record<string, unknown>)) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
      const entry = value as Record<string, unknown>
      const policy: Policy = {}
      // Schemastery materializes a missing list as []; an empty list means
      // "not used", not "match nothing", so it is dropped here.
      if (Array.isArray(entry.allow)) {
        const allow = entry.allow.filter((item): item is string => typeof item === 'string')
        if (allow.length > 0) policy.allow = allow
      }
      if (Array.isArray(entry.deny)) {
        const deny = entry.deny.filter((item): item is string => typeof item === 'string')
        if (deny.length > 0) policy.deny = deny
      }
      policies[preset] = policy
    }
  }
  const mode = source.onUnknown
  const onUnknown: OnUnknown = typeof mode === 'string' && (ON_UNKNOWN as readonly string[]).includes(mode)
    ? mode as OnUnknown
    : 'match'
  return { policies, onUnknown }
}

/** Whether a value is an array of non-empty strings (possibly empty). */
function isNameList(value: unknown): value is string[] {
  return Array.isArray(value)
    && value.every(item => typeof item === 'string' && item.trim().length > 0)
}

/**
 * Validate every policy row. A row with neither `allow` nor `deny` is almost
 * always a materialized-empty-config bug: the registry itself rejects `{}`.
 * @param policies - policies from {@link normalizeConfig}.
 * @returns one problem per rejected row; an empty list means all rows are usable.
 */
export function validatePolicies(policies: Record<string, Policy>): PolicyProblem[] {
  const problems: PolicyProblem[] = []
  for (const [preset, policy] of Object.entries(policies)) {
    if (policy === null || typeof policy !== 'object') {
      problems.push({ preset, message: 'policy must be an object' })
      continue
    }
    if (policy.allow !== undefined && !isNameList(policy.allow)) {
      problems.push({ preset, message: '`allow` must be a list of non-empty strings' })
    }
    if (policy.deny !== undefined && !isNameList(policy.deny)) {
      problems.push({ preset, message: '`deny` must be a list of non-empty strings' })
    }
    if ((policy.allow?.length ?? 0) === 0 && (policy.deny?.length ?? 0) === 0) {
      problems.push({ preset, message: 'a policy must declare a non-empty `allow` and/or `deny`' })
    }
    for (const pattern of [...policy.allow ?? [], ...policy.deny ?? []]) {
      if (pattern === RESERVED) {
        problems.push({ preset, message: `\`${RESERVED}\` is the reserved PTC transport name and cannot be restricted` })
      }
    }
  }
  return problems
}

/**
 * Split policies into usable rows and the rejected ones.
 * @param policies - policies from {@link normalizeConfig}.
 * @returns valid policies to apply and the problems to log.
 */
export function partitionPolicies(policies: Record<string, Policy>): {
  valid: Record<string, Policy>
  problems: PolicyProblem[]
} {
  const problems = validatePolicies(policies)
  const rejected = new Set(problems.map(problem => problem.preset))
  const valid: Record<string, Policy> = {}
  for (const [preset, policy] of Object.entries(policies)) {
    if (!rejected.has(preset)) valid[preset] = policy
  }
  return { valid, problems }
}

/** Expand one pattern list into the concrete names it matches. */
function expand(patterns: readonly string[], names: readonly string[]): {
  matched: string[]
  unmatched: string[]
} {
  const matched = names.filter(name => matchesAny(name, patterns))
  const unmatched = patterns.filter(pattern => !names.some(name => matchesAny(name, [pattern])))
  return { matched, unmatched }
}

/**
 * Expand globs in one policy against a concrete name set.
 *
 * The registry accepts exact names only, so every glob must be resolved before
 * `restrict()`. `deny` wins over `allow` inside one filter — the registry
 * implements that; this function passes both lists through unchanged.
 * @param policy - mask as written.
 * @param names - visible tool names for the agent.
 * @returns concrete filter plus unmatched patterns for diagnostics.
 */
export function expandPolicy(policy: Policy, names: readonly string[]): Expansion {
  // A materialized-empty list (Schemastery default) is treated as absent: an
  // empty `allow` must not read as "keep nothing".
  const allowPatterns = policy.allow !== undefined && policy.allow.length > 0 ? policy.allow : undefined
  const denyPatterns = policy.deny !== undefined && policy.deny.length > 0 ? policy.deny : undefined
  const allow = allowPatterns === undefined ? undefined : expand(allowPatterns, names)
  const deny = denyPatterns === undefined ? undefined : expand(denyPatterns, names)
  const filter: ToolFilter = {}
  if (allow !== undefined) filter.allow = allow.matched
  if (deny !== undefined && deny.matched.length > 0) filter.deny = deny.matched
  const unmatchedAllow = allow?.unmatched ?? []
  const unmatchedDeny = deny?.unmatched ?? []
  return {
    ...filter.allow !== undefined || filter.deny !== undefined ? { filter } : {},
    allow: allow?.matched ?? [],
    deny: deny?.matched ?? [],
    unmatchedAllow,
    unmatchedDeny,
    unmatched: [...unmatchedAllow, ...unmatchedDeny],
  }
}

/** Per-agent state kept until the plugin is disposed. */
interface Tracked {
  presetId: string
  policy: Policy
  known: Set<string>
  disposers: Array<() => void>
}

/**
 * Build the `agent/created` driver.
 *
 * Restrictions live on the agent's own scope, so nothing is lifted when the
 * agent is disposed; the returned disposers are only used when this plugin
 * itself unloads.
 * @param transport - registry, logger, policies and the preset resolver.
 * @returns the event handlers.
 */
export function createToolVisibility(transport: VisibilityTransport): ToolVisibility {
  const { registryOf, logger, policies, onUnknown, presetIdOf } = transport
  const tracked = new Map<object, Tracked>()
  let reconciling = false
  let closed = false

  const debug = (message: string): void => { logger.debug?.(message) }

  function namesOf(registry: ToolRegistryLike, scope?: unknown): string[] {
    return registry.definitions(scope).map(definition => definition.name)
  }

  function reportUnmatched(presetId: string, expansion: Expansion): void {
    if (expansion.unmatched.length === 0) return
    const message = `${LOG_PREFIX}: preset "${presetId}": pattern(s) matched no visible tool: ${expansion.unmatched.join(', ')}`
    if (onUnknown === 'error') logger.error(message)
    else if (onUnknown === 'match') debug(message)
    // 'ignore' stays silent by design.
  }

  function restrictInto(registry: ToolRegistryLike, record: Tracked, filter: ToolFilter): void {
    record.disposers.push(registry.restrict(filter))
  }

  /** Apply one agent's policy; throws only into {@link onAgentCreated}. */
  function apply(agent: object): void {
    if (closed || tracked.has(agent)) return
    const presetId = presetIdOf(agent)
    if (presetId === undefined) {
      debug(`${LOG_PREFIX}: agent has no composed preset; nothing to mask`)
      return
    }
    const policy = policies[presetId]
    if (policy === undefined) return

    const registry = registryOf(agent)
    const allNames = namesOf(registry, agent)
    const expansion = expandPolicy(policy, allNames)
    reportUnmatched(presetId, expansion)
    const record: Tracked = { presetId, policy, known: new Set(allNames), disposers: [] }
    if (expansion.filter === undefined) {
      // Deny is declared but matches nothing yet: keep tracking so late MCP
      // tools matching it are denied when they appear.
      tracked.set(agent, record)
      debug(`${LOG_PREFIX}: preset "${presetId}": restriction would be empty; tracking for late tools`)
      return
    }

    try {
      restrictInto(registry, record, expansion.filter)
    } catch (error: unknown) {
      logger.warn(`${LOG_PREFIX}: preset "${presetId}": restrict() rejected the visible set (${describe(error)}); retrying with names that are also global`)
      let globalNames: Set<string>
      try {
        globalNames = new Set(namesOf(registry))
      } catch (second: unknown) {
        logger.error(`${LOG_PREFIX}: preset "${presetId}": cannot read global definitions; policy not applied: ${describe(second)}`)
        return
      }
      const narrowed = expandPolicy(policy, allNames.filter(name => globalNames.has(name)))
      if (narrowed.filter === undefined) {
        logger.warn(`${LOG_PREFIX}: preset "${presetId}": nothing survives the global-name intersection; policy not applied`)
        return
      }
      try {
        restrictInto(registry, record, narrowed.filter)
        logger.info(`${LOG_PREFIX}: preset "${presetId}": degraded to global-name restriction (deny ${narrowed.deny.length}, allow ${narrowed.allow.length})`)
      } catch (third: unknown) {
        logger.error(`${LOG_PREFIX}: preset "${presetId}": restrict() failed again after degradation; policy not applied: ${describe(third)}`)
        return
      }
    }
    tracked.set(agent, record)
  }

  /** Deny tool names that appeared after the agent's restriction was applied. */
  function appendLateDeny(agent: object, record: Tracked): void {
    const registry = registryOf(agent)
    const current = namesOf(registry, agent)
    const fresh = current.filter(name => !record.known.has(name))
    if (fresh.length === 0) return
    for (const name of fresh) record.known.add(name)

    const denyPatterns = record.policy.deny
    if (denyPatterns === undefined || denyPatterns.length === 0) return
    const denied = fresh.filter(name => matchesAny(name, denyPatterns))
    if (denied.length === 0) return

    try {
      restrictInto(registry, record, { deny: denied })
      logger.info(`${LOG_PREFIX}: preset "${record.presetId}": late deny appended for ${denied.length} new tool(s): ${denied.join(', ')}`)
    } catch (error: unknown) {
      logger.warn(`${LOG_PREFIX}: preset "${record.presetId}": late deny for ${denied.join(', ')} failed (${describe(error)}); retrying with global names`)
      const globalNames = new Set(namesOf(registry))
      const narrowed = denied.filter(name => globalNames.has(name))
      if (narrowed.length === 0) {
        logger.error(`${LOG_PREFIX}: preset "${record.presetId}": no late name is a known global tool; still masked`)
        return
      }
      try {
        restrictInto(registry, record, { deny: narrowed })
        logger.info(`${LOG_PREFIX}: preset "${record.presetId}": late deny degraded to ${narrowed.length} global name(s)`)
      } catch (second: unknown) {
        logger.error(`${LOG_PREFIX}: preset "${record.presetId}": late deny failed again; ${narrowed.join(', ')} stay visible: ${describe(second)}`)
      }
    }
  }

  return {
    onAgentCreated(payload: { agent?: unknown }): void {
      try {
        const agent = payload?.agent
        if (agent === null || typeof agent !== 'object') return
        apply(agent as object)
      } catch (error: unknown) {
        // The event is awaited and serial: a throw here would fail agent
        // creation, so every failure is contained and logged instead.
        try {
          logger.error(`${LOG_PREFIX}: agent/created handler failed and was contained: ${describe(error)}`)
        } catch {
          // A broken logger must not leak either.
        }
      }
    },
    onToolsChange(): void {
      if (closed || reconciling) return
      reconciling = true
      try {
        for (const [agent, record] of [...tracked]) {
          try {
            appendLateDeny(agent, record)
          } catch (error: unknown) {
            logger.error(`${LOG_PREFIX}: late deny check failed for preset "${record.presetId}": ${describe(error)}`)
          }
        }
      } finally {
        reconciling = false
      }
    },
    dispose(): void {
      if (closed) return
      closed = true
      for (const record of tracked.values()) {
        for (const dispose of record.disposers.splice(0)) {
          try {
            dispose()
          } catch (error: unknown) {
            logger.warn(`${LOG_PREFIX}: restriction disposer failed: ${describe(error)}`)
          }
        }
      }
      tracked.clear()
    },
    snapshot(): TrackingSnapshot[] {
      return [...tracked.values()].map(record => ({
        presetId: record.presetId,
        disposers: record.disposers.length,
        known: record.known.size,
      }))
    },
  }
}
