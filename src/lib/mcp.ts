/**
 * MCP facts of one preset, split into what the configuration says and what the
 * panel may conclude from it.
 *
 * Two independent sources, deliberately kept apart:
 *
 *   servers  `@deepseek-ai/dsh-mcp-manager` → `config.servers.<name>.enabled`.
 *            A server without the flag is enabled; this is the host's own
 *            default, stated once here and nowhere else.
 *   policy   the `tool-visibility` row's `config.policies.<presetId>.deny`.
 *            `$mcp` is the service alias the plugin expands to `mcp__*` plus the
 *            three native resource tools, so a policy that names it really hides
 *            the whole MCP surface of that preset.
 *
 * This module reports facts only. Whether a preset therefore counts as
 * "MCP hidden" is a presentation decision the panel makes (see
 * `panel/src/view.ts`); `check` never turns these facts into a verdict.
 */

import type { Row } from './compose.ts';
import type { McpPolicy, McpReport, McpServers } from './report.ts';

/** Package name of the global MCP manager row. */
export const MCP_MANAGER_NAME = '@deepseek-ai/dsh-mcp-manager';

/** Loader id of the tool-visibility row this project's plugin mounts. */
export const TOOL_VISIBILITY_ROW_ID = 'tool-visibility';

/** Package name of the tool-visibility plugin. */
export const TOOL_VISIBILITY_NAME = 'dsh-tool-visibility';

/** The service alias that means "hide the whole MCP surface" to the plugin. */
export const MCP_SERVICE_ALIAS = '$mcp';

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asConfig(row: Row): Record<string, unknown> | undefined {
  const config = row.config;
  return isRow(config) ? config : undefined;
}

/**
 * Walk rows recursively, descending into `group: true` child lists and into a
 * preset row's `config.plugins[]` (the MCP manager may sit anywhere a profile
 * layer can place it).
 */
function walkTree(rows: unknown, visit: (row: Row) => void): void {
  if (!Array.isArray(rows)) return;
  for (const entry of rows) {
    if (!isRow(entry)) continue;
    visit(entry);
    const config = asConfig(entry);
    if (entry.group === true && Array.isArray(entry.config)) walkTree(entry.config, visit);
    if (config !== undefined && Array.isArray(config['plugins'])) walkTree(config['plugins'], visit);
  }
}

/**
 * Every MCP server the tree declares, split by its `enabled` flag.
 *
 * The flag is the host's own switch: absent means enabled, `false` is the only
 * way a server is off. A server declared twice (home layer plus profile layer)
 * is one server: the tree is the composed result, and the last row wins, exactly
 * as the loader would apply it.
 */
export function collectMcpServers(tree: Row[]): McpServers {
  const state = new Map<string, boolean>();
  walkTree(tree, (row) => {
    if (row.name !== MCP_MANAGER_NAME) return;
    const servers = asConfig(row)?.['servers'];
    if (!isRow(servers)) return;
    for (const [name, value] of Object.entries(servers)) {
      if (!isRow(value)) continue;
      state.set(name, value['enabled'] !== false);
    }
  });
  const names = [...state.keys()].sort((left, right) => left.localeCompare(right));
  return {
    enabled: names.filter((name) => state.get(name) === true),
    disabled: names.filter((name) => state.get(name) === false),
  };
}

/** Render one policy's `deny` list into the report shape. */
function policyOf(deny: unknown): McpPolicy {
  const raw = Array.isArray(deny)
    ? deny.filter((entry): entry is string => typeof entry === 'string')
    : typeof deny === 'string'
      ? [deny]
      : [];
  return { denyAllMcp: raw.includes(MCP_SERVICE_ALIAS), raw };
}

/**
 * Per-preset MCP policies declared by `tool-visibility` rows.
 *
 * A profile patch row with the same id replaces the packaged one wholesale, and
 * a profile may carry the row more than once; later rows therefore win, matching
 * what the loader composes. A preset without a policy is absent from the map,
 * which is reported as "no policy" rather than "nothing denied".
 */
export function collectMcpPolicies(tree: Row[]): Map<string, McpPolicy> {
  const policies = new Map<string, McpPolicy>();
  walkTree(tree, (row) => {
    const isVisibilityRow =
      row.name === TOOL_VISIBILITY_NAME || row.id === TOOL_VISIBILITY_ROW_ID;
    if (!isVisibilityRow) return;
    const byPreset = asConfig(row)?.['policies'];
    if (!isRow(byPreset)) return;
    for (const [presetId, value] of Object.entries(byPreset)) {
      if (!isRow(value)) continue;
      const deny = value['deny'];
      policies.set(presetId, policyOf(deny));
    }
  });
  return policies;
}

/** Assemble one preset's `mcp` block from the tree-wide facts. */
export function mcpReportFor(
  presetId: string,
  servers: McpServers,
  policies: Map<string, McpPolicy>,
): McpReport {
  return {
    policy: policies.get(presetId) ?? { denyAllMcp: false, raw: [] },
    servers: { enabled: [...servers.enabled], disabled: [...servers.disabled] },
  };
}
