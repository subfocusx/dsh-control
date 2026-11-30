/**
 * Screen model of the Capabilities section: a pure mapping from the `check`
 * report to exactly the facts the panel draws.
 *
 * The honesty rules of the report are preserved here, one level up:
 *
 *   declared  what the configuration states — tool rows, skill pools, MCP policy;
 *   measured  what the last real observation saw, always with its date and its
 *             source, `null` when there is no measurement;
 *   verdict   the only place a conclusion is drawn is {@link mcpAvailability},
 *             and each of its three values names the evidence it rests on.
 *
 * No number is computed where a measurement is missing: a preset without a
 * journal record keeps `measured: null` and the screen says "no measurement".
 */

import type { CheckReport, LedgerSource, PresetReport } from '../../src/lib/report.ts';

/** MCP verdict of one preset: each value states what it rests on. */
export type McpAvailability = 'available' | 'disabled-globally' | 'unverified';

/** Declared facts of one preset, prepared for the table. */
export type ScreenDeclared = {
  /** Tool plugin rows the preset declares (a configuration fact, not a tool count). */
  toolRows: number;
  skills: {
    /** Skills visible in the preset's pools. */
    assigned: number;
    /** Declared `customSkillDirs` entries. */
    pool: number;
    /** Skills published by a host provider. */
    hostProvided: number;
  };
  mcpPolicy: {
    /** `hidden` only when the policy denies the whole MCP surface (`$mcp`). */
    label: 'hidden' | 'none';
    raw: string[];
  };
};

/** Last measurement of one preset, as the screen shows it. */
export type ScreenMeasured = {
  tools: number | null;
  skills: number | null;
  tokens: number | null;
  generatedAt: string | null;
  source: LedgerSource | null;
};

export type ScreenPreset = {
  id: string;
  name: string | null;
  declared: ScreenDeclared;
  measured: ScreenMeasured | null;
  mcpAvailability: McpAvailability;
  /**
   * What the editor screen needs beyond the table: the raw `deny` patterns of
   * the preset's policy (so a per-server switch knows its own state) and the
   * skill catalogue with each skill's state.
   */
  editor: {
    deny: string[];
    skills: { name: string; state: 'enabled' | 'masked' | 'unavailable' }[];
  };
};

export type ScreenModel = {
  profile: string;
  generatedAt: string;
  /** Journal the measurements came from, or `null` when there was none. */
  ledger: { path: string; generatedAt: string | null } | null;
  /** Global MCP server list the per-preset verdicts rest on. */
  servers: { enabled: string[]; disabled: string[] };
  presets: ScreenPreset[];
};

/**
 * Decide what the MCP column may claim about one preset.
 *
 * - `available` requires a measurement that actually saw MCP tools (`mcp > 0`);
 * - `disabled-globally` requires every declared server to be switched off, so a
 *   tree with no servers at all stays `unverified` instead of claiming a
 *   global switch that does not exist;
 * - everything else is `unverified` — including "no measurement yet".
 */
export function mcpAvailabilityOf(preset: PresetReport): McpAvailability {
  if (preset.measured !== null && preset.measured.mcp !== null && preset.measured.mcp > 0) {
    return 'available';
  }
  const { enabled, disabled } = preset.mcp.servers;
  const total = enabled.length + disabled.length;
  if (total > 0 && disabled.length === total) return 'disabled-globally';
  return 'unverified';
}

/** Map one preset report onto its screen row. */
export function toScreenPreset(preset: PresetReport): ScreenPreset {
  return {
    id: preset.id,
    name: preset.name,
    declared: {
      toolRows: preset.tools.rows.length,
      skills: {
        assigned: preset.skills.assigned.length,
        pool: preset.skills.pool.length,
        hostProvided: preset.skills.hostProvided.length,
      },
      mcpPolicy: {
        label: preset.mcp.policy.denyAllMcp ? 'hidden' : 'none',
        raw: [...preset.mcp.policy.raw],
      },
    },
    measured:
      preset.measured === null
        ? null
        : {
            tools: preset.measured.tools,
            skills: preset.measured.skills,
            tokens: preset.measured.tokens,
            generatedAt: preset.measured.generatedAt,
            source: preset.measured.source,
          },
    mcpAvailability: mcpAvailabilityOf(preset),
    editor: {
      deny: [...preset.mcp.policy.raw],
      skills: (preset.skills.catalog ?? []).map((entry) => ({ name: entry.name, state: entry.state })),
    },
  };
}

/**
 * Map a whole `check` report onto the screen model.
 *
 * The report may already be filtered to one preset (`check --preset`), so the
 * mapping never assumes five rows: it draws whatever the CLI reported, in the
 * order it reported.
 */
export function buildOverview(report: CheckReport): ScreenModel {
  const servers = report.presets[0]?.mcp.servers ?? { enabled: [], disabled: [] };
  return {
    profile: report.profile,
    generatedAt: report.generatedAt,
    ledger: report.meta.ledger,
    servers: { enabled: [...servers.enabled], disabled: [...servers.disabled] },
    presets: report.presets.map(toScreenPreset),
  };
}
