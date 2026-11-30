/**
 * `stripMcpPromptSection` — remove the MCP prose from a masked agent's system
 * prompt.
 *
 * `tools.restrict()` hides the MCP tools, but the prompt text is produced by
 * other plugins: `@deepseek-ai/dsh-mcp-resources` registers the
 * `mcp-resource-servers` section inviting the model to call
 * `list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource`
 * (src/index.ts:63, text at :68), and `@deepseek-ai/dsh-mcp-client` registers
 * one `mcp:<server>` instructions section per connected server
 * (src/server-context.ts:35). Neither knows about the tool mask, so a role with
 * `deny: ["$mcp"]` still reads an invitation to call tools it does not have.
 *
 * The seam is the `system-prompt/assemble` waterfall
 * (`@deepseek-ai/dsh-system-prompt/src/index.ts:31`, dispatched with
 * `scopeTarget(this, scope)` at :684). A listener registered through
 * `agent.ctx.on()` carries the agent's scope tag, and scoped dispatch admits it
 * only for that scope and its descendants (`@deepseek-ai/dsh-scope/src/index.ts`,
 * `scopeTarget`), so one registration per masked agent filters exactly the
 * agents the mask covers — never other agents, never the global assembly.
 *
 * The listener copies the assembly and returns it without the MCP sections; it
 * never mutates the incoming object and never touches tools, contexts or
 * variables, so PTC mode and structured-output contributions stay intact.
 *
 * Kept free of harness imports so the filter is testable against a small event
 * double.
 *
 * @module dsh-tool-visibility/prompt
 */

import type { LoggerLike, Policy } from './policy.ts'
import { shouldStripMcpPromptSection } from './policy.ts'

/** The section `@deepseek-ai/dsh-mcp-resources` registers. */
export const MCP_RESOURCE_SECTION = 'mcp-resource-servers'

/** Name prefix of the per-server instruction sections (`mcp:<server>`). */
export const MCP_INSTRUCTIONS_PREFIX = 'mcp:'

/** One assembled section, as far as this filter cares. */
export interface PromptSectionLike {
  name?: unknown
  text?: unknown
  interpolate?: unknown
}

/** The presentation fields the waterfall hands over (only `sections` matter here). */
export interface PresentationLike {
  sections?: readonly PromptSectionLike[]
  contexts?: readonly unknown[]
  variables?: Record<string, string | undefined>
}

/** The per-assembly context passed to every `system-prompt/assemble` listener. */
export interface AssembleContextLike {
  /** Scope whose assembly is being built; absent for the global assembly. */
  scope?: unknown
  /** Control signal for this assembly request. */
  signal?: AbortSignal
}

/** A waterfall listener for `system-prompt/assemble`. */
export type AssembleListener = (
  assembly: PresentationLike,
  context: AssembleContextLike,
  next: () => Promise<PresentationLike>,
) => Promise<PresentationLike>

/** The event-bus surface taken from `agent.ctx`. */
export interface ScopedEventsLike {
  on(event: string, listener: AssembleListener): () => void
}

/** Dependencies of {@link createPromptStripper}. */
export interface PromptStripperTransport {
  logger: LoggerLike
  policies: Record<string, Policy>
  /** Preset id of a live agent: composed preset first, session header second. */
  presetIdOf(agent: object): string | undefined
}

/** The prompt-side driver wired to `agent/created`. */
export interface PromptStripper {
  /** Register the filter on a new agent's scope. Never throws. */
  onAgentCreated(payload: { agent?: unknown }): void
  /** Lift every listener this plugin registered. */
  dispose(): void
  /** Preset ids whose masked agents lose the MCP sections. */
  presets(): string[]
}

const LOG_PREFIX = 'tool-visibility'

/** Human-readable message for an unknown thrown value. */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Whether one assembled section is MCP-authored prose.
 *
 * Only the two registrations above are matched: the resource-tools invitation
 * by its exact name, and a server's literal instructions by the `mcp:` prefix
 * that `registerServerContext` builds from the server name. A user section
 * that merely mentions MCP is untouched.
 * @param name - the section's registered name.
 * @returns whether the section belongs to the MCP surface.
 */
export function isMcpPromptSection(name: unknown): boolean {
  return typeof name === 'string'
    && (name === MCP_RESOURCE_SECTION || name.startsWith(MCP_INSTRUCTIONS_PREFIX))
}

/**
 * Number of prompt characters a section list contributes, for log lines only.
 * @param sections - sections being removed.
 * @returns the summed text length of string texts.
 */
function textLength(sections: readonly PromptSectionLike[]): number {
  let total = 0
  for (const section of sections) {
    if (typeof section.text === 'string') total += section.text.length
  }
  return total
}

/**
 * Build the `system-prompt/assemble` filter driver.
 *
 * Every failure is contained and logged: the listener runs inside the awaited
 * assembly waterfall and inside `agent/created`, so a throw would break a turn
 * or agent creation.
 * @param transport - logger, validated policies and the preset resolver.
 * @returns the driver plus its diagnostics.
 */
export function createPromptStripper(transport: PromptStripperTransport): PromptStripper {
  const { logger, policies, presetIdOf } = transport
  const installed = new WeakSet<object>()
  const disposers: Array<() => void> = []
  let closed = false

  const debug = (message: string): void => { logger.debug?.(message) }

  function report(error: unknown, context: string): void {
    try {
      logger.error(`${LOG_PREFIX}: ${context}: ${describe(error)}`)
    } catch {
      // A broken logger must not leak either.
    }
  }

  function filterAssembly(assembly: PresentationLike): PresentationLike {
    const sections = assembly.sections
    if (!Array.isArray(sections)) return assembly
    const kept = sections.filter(section => !isMcpPromptSection(section?.name))
    if (kept.length === sections.length) return assembly
    const removed = sections.filter(section => isMcpPromptSection(section?.name))
    debug(`${LOG_PREFIX}: stripped ${removed.length} MCP prompt section(s) `
      + `(${removed.map(section => String(section.name)).join(', ')}; ${textLength(removed)} chars)`)
    // Copy, never mutate: the incoming assembly may be observed by other
    // listeners, and the returned object is what the waterfall publishes.
    return { ...assembly, sections: kept }
  }

  /**
   * Register the filter on one agent. Idempotent per agent object.
   * @param agent - live agent whose scope owns the listener.
   * @param presetId - its composed preset.
   */
  function install(agent: object, presetId: string): void {
    if (installed.has(agent)) return
    const events = (agent as { ctx?: Partial<ScopedEventsLike> }).ctx
    if (events === undefined || events === null || typeof events.on !== 'function') {
      logger.warn(`${LOG_PREFIX}: preset "${presetId}": agent has no scoped event bus (agent.ctx.on); `
        + 'the MCP prompt section stays')
      return
    }
    const off = events.on('system-prompt/assemble', async (assembly, _context, next) => {
      // Run the rest of the waterfall first, so later (possibly re-adding)
      // listeners are still filtered out of this agent's final prompt.
      const presented = await next()
      try {
        return filterAssembly(presented)
      } catch (error: unknown) {
        report(error, `preset "${presetId}": MCP prompt filter failed and was bypassed`)
        return presented
      }
    })
    installed.add(agent)
    if (typeof off === 'function') disposers.push(off)
    else logger.warn(`${LOG_PREFIX}: preset "${presetId}": the scoped event bus returned no disposer; `
      + 'the MCP prompt filter cannot be lifted on unload')
    debug(`${LOG_PREFIX}: preset "${presetId}": MCP prompt sections will be stripped for this agent`)
  }

  const activePresets = (): string[] =>
    Object.entries(policies).filter(([, policy]) => shouldStripMcpPromptSection(policy)).map(([preset]) => preset)

  return {
    onAgentCreated(payload: { agent?: unknown }): void {
      try {
        if (closed) return
        const agent = payload?.agent
        if (agent === null || typeof agent !== 'object') return
        const presetId = presetIdOf(agent as object)
        if (presetId === undefined) return
        const policy = policies[presetId]
        if (policy === undefined) return
        if (!shouldStripMcpPromptSection(policy)) return
        install(agent as object, presetId)
      } catch (error: unknown) {
        report(error, 'agent/created prompt handler failed and was contained')
      }
    },
    dispose(): void {
      if (closed) return
      closed = true
      for (const dispose of disposers.splice(0)) {
        try {
          dispose()
        } catch (error: unknown) {
          logger.warn(`${LOG_PREFIX}: prompt filter disposer failed: ${describe(error)}`)
        }
      }
    },
    presets(): string[] {
      return activePresets()
    },
  }
}
