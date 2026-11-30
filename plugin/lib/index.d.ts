/**
 * Public types for dsh-tool-visibility. The runtime is lib/index.js; this file
 * is copied to lib/index.d.ts by scripts/build.mjs.
 */
import type { Context } from '@deepseek-ai/cordis'

export type OnUnknown = 'ignore' | 'error' | 'match'

export interface Policy {
  allow?: string[]
  deny?: string[]
  /**
   * Drop the MCP prompt sections (`mcp-resource-servers`, `mcp:<server>`) from
   * this preset's system prompt. Undefined means automatic: true when `deny`
   * closes the MCP surface (`$mcp` or a literal `mcp__*`).
   */
  stripMcpPromptSection?: boolean
}

export interface Config {
  policies: Record<string, Policy>
  onUnknown: OnUnknown
}

export declare const name: 'tool-visibility'
export declare const inject: readonly string[]
export declare const Config: unknown

export declare function apply(ctx: Context, config?: Partial<Config>): void
