/**
 * Report model and renderers for `dsh-control check`.
 *
 * Honesty rules baked into the schema (see docs/v0-plan.md, package A):
 *   - everything derived from configuration is labelled `declared` or
 *     `visible`; `verified` requires an actual runtime observation and is never
 *     emitted here;
 *   - the number of tools a preset really sees is not derivable from config, so
 *     `tools.count` is always `null` and the note says "requires runtime";
 *   - nothing is estimated: no token numbers, no guessed origins.
 */

export type Format = 'table' | 'json';

/** Enforcement level of one capability class. */
export type EnforcementLevel = 'declared' | 'visible' | 'unverified';

export type Enforcement = {
  tools: EnforcementLevel;
  skills: EnforcementLevel;
};

/** `tool-fs` flags; `null` means "not declared in this preset". */
export type FsFlags = {
  read: boolean | null;
  write: boolean | null;
  edit: boolean | null;
};

export type ModelSpawn = {
  rowId: string;
  agentPreset: string | null;
  provider: string | null;
  model: string | null;
  reasoningEffort: string | null;
};

export type ModelReport = {
  provider: string | null;
  model: string | null;
  reasoningEffort: string | null;
  /** `tool-subagent` row of another preset, or the profile's default model row. */
  origin: 'tool-subagent' | 'agent-default-model';
  /** Row id that declared this model. */
  declaredBy: string;
  /** Preset this model is declared for. */
  agentPreset: string | null;
  allowedAgentPresets: string[] | null;
  /** `tool-subagent` rows declared inside this preset. */
  spawns: ModelSpawn[];
};

export type IsolationReport = {
  group: string;
  /** Keys of the `isolate` map. */
  isolate: string[];
  /** Child rows of the isolated group. */
  rows: string[];
};

export type SkillsReport = {
  /** Skill names discoverable in the preset's pools and visible to the model. */
  assigned: string[];
  /** `customSkillDirs` values, verbatim. */
  pool: string[];
  /** Skills published by a host provider (not scanned from disk). */
  hostProvided: string[];
  /** Discovered skills hidden from the model by `disable-model-invocation`. */
  hiddenByPolicy: string[];
  /** Skill count per root/provider that contributed. */
  sourceCounts: Record<string, number>;
  /**
   * Every skill the editor may offer for this preset, with its state: on, masked
   * or present but outside the preset's pools. Absent in older reports.
   */
  catalog?: { name: string; state: 'enabled' | 'masked' | 'unavailable'; dirs: { dir: string; kind: string }[] }[];
};

export type ToolsReport = {
  /** Tool plugin rows declared inside the preset (package names). */
  rows: string[];
  fsFlags: FsFlags;
  /** `tool-web` fetch flag. */
  web: boolean;
  /** `dsh-mcp-client` row ids inside the preset. */
  mcpClients: string[];
  /** `restrict` config found on preset rows; `null` when no row declares one. */
  restrict: null | 'unknown';
  /** Always `null`: tool count is a runtime fact, not a config fact. */
  count: null;
};

/** One `tool-visibility` policy, as the configuration states it. */
export type McpPolicy = {
  /** The policy denies the whole MCP surface (`$mcp` alias present in `deny`). */
  denyAllMcp: boolean;
  /** `deny` entries verbatim, in declaration order. */
  raw: string[];
};

/** Every MCP server the tree declares, split by its own `enabled` flag. */
export type McpServers = {
  enabled: string[];
  disabled: string[];
};

/**
 * MCP facts of one preset: the preset's own policy plus the global server list.
 *
 * Facts only — "is MCP hidden for this preset" is a presentation decision, so
 * this block carries no verdict and no combined boolean.
 */
export type McpReport = {
  policy: McpPolicy;
  servers: McpServers;
};

/** Where a measured number came from. */
export type LedgerSource = {
  kind: string;
  method: string | null;
  host: string | null;
};

/** One preset record of the measured ledger, as read from disk. */
export type LedgerPresetRecord = {
  id: string;
  tools: number | null;
  mcp: number | null;
  tokens: number | null;
  skills: string[];
  sections: { mcpResourceServers: boolean | null };
};

/**
 * The last real measurement of one preset.
 *
 * Always carries its own date and source: a number without provenance is not a
 * measurement. `null` on the preset means "no measurement", never "zero".
 */
export type MeasuredReport = {
  tools: number | null;
  mcp: number | null;
  tokens: number | null;
  /** Measured skill count (`null` when the journal carried no list). */
  skills: number | null;
  sections: { mcpResourceServers: boolean | null };
  generatedAt: string | null;
  source: LedgerSource | null;
};

export type PresetReport = {
  id: string;
  name: string | null;
  order: number | null;
  model: ModelReport | null;
  skills: SkillsReport;
  tools: ToolsReport;
  mcp: McpReport;
  /** Last measurement from the ledger, or `null` when there is none. */
  measured: MeasuredReport | null;
  isolation: IsolationReport[];
  enforcement: Enforcement;
  notes: string[];
};

export type ReportSource = 'composed' | 'profile-only';

export type CheckReport = {
  profile: string;
  /** ISO-8601 timestamp of the run. */
  generatedAt: string;
  source: ReportSource;
  presets: PresetReport[];
  meta: {
    /** Guarantee of this command: nothing under $DSH_HOME is modified. */
    readOnly: true;
    /** Journal this report's `measured` blocks were read from; `null` = none. */
    ledger: { path: string; generatedAt: string | null } | null;
    notes: string[];
  };
};

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + ' '.repeat(width - value.length);
}

function modelCell(model: ModelReport | null): string {
  if (model === null) return '—';
  const name = [model.provider, model.model].filter((part): part is string => part !== null).join('/');
  return `${name.length > 0 ? name : '—'}/${model.reasoningEffort ?? '—'}`;
}

function fsCell(flags: FsFlags): string {
  const mark = (value: boolean | null): string => (value === null ? '?' : value ? 'r' : '-');
  const writeMark = (value: boolean | null): string => (value === null ? '?' : value ? 'w' : '-');
  const editMark = (value: boolean | null): string => (value === null ? '?' : value ? 'e' : '-');
  return `${mark(flags.read)}/${writeMark(flags.write)}/${editMark(flags.edit)}`;
}

function measuredCell(measured: MeasuredReport | null): string {
  if (measured === null) return 'нет замера';
  const tools = measured.tools === null ? '?' : String(measured.tools);
  const mcp = measured.mcp === null ? '?' : String(measured.mcp);
  const skills = measured.skills === null ? '?' : String(measured.skills);
  return `${tools}/${mcp}/${skills}@${measured.generatedAt ?? '?'}`;
}

/** Render the report as a human-readable table plus per-preset detail blocks. */
export function formatTable(report: CheckReport): string {
  const lines: string[] = [];
  lines.push(`profile      ${report.profile}`);
  lines.push(`source       ${report.source}`);
  lines.push(`generatedAt  ${report.generatedAt}`);
  lines.push(`readOnly     ${report.meta.readOnly}`);
  lines.push(
    `ledger       ${report.meta.ledger === null ? '— (замеров нет)' : `${report.meta.ledger.path} @ ${report.meta.ledger.generatedAt ?? '?'}`}`,
  );
  lines.push('');

  if (report.presets.length === 0) {
    lines.push('presets      нет данных');
  } else {
    const header = ['ID', 'ORDER', 'MODEL', 'SKILLS pool/host/hidden', 'TOOLS rows', 'web', 'mcp', 'fs r/w/e', 'tools', 'measured t/m/s @ date'];
    const rows = report.presets.map((preset) => [
      preset.id,
      preset.order === null ? '—' : String(preset.order),
      modelCell(preset.model),
      `${String(preset.skills.assigned.length)}/${String(preset.skills.hostProvided.length)}/${String(preset.skills.hiddenByPolicy.length)}`,
      String(preset.tools.rows.length),
      preset.tools.web ? 'yes' : 'no',
      String(preset.tools.mcpClients.length),
      fsCell(preset.tools.fsFlags),
      preset.enforcement.tools,
      measuredCell(preset.measured),
    ]);

    const widths = header.map((cell, index) =>
      Math.max(cell.length, ...rows.map((row) => row[index].length)),
    );
    lines.push(header.map((cell, index) => pad(cell, widths[index])).join('  '));
    lines.push(widths.map((width) => '-'.repeat(width)).join('  '));
    for (const row of rows) {
      lines.push(row.map((cell, index) => pad(cell, widths[index])).join('  '));
    }

    for (const preset of report.presets) {
      lines.push('');
      lines.push(`${preset.id}${preset.name === null ? '' : ` (${preset.name})`}`);
      if (preset.model === null) {
        lines.push('  model    — (строки tool-subagent/agent-default-model нет)');
      } else {
        lines.push(`  model    ${modelCell(preset.model)}  origin=${preset.model.origin} row=${preset.model.declaredBy}`);
        for (const spawn of preset.model.spawns) {
          lines.push(
            `  spawn    ${spawn.agentPreset ?? spawn.rowId} → ${spawn.provider ?? '?'}/${spawn.model ?? '?'}/${spawn.reasoningEffort ?? '?'}`,
          );
        }
      }
      lines.push(`  pool     ${preset.skills.pool.length === 0 ? '—' : preset.skills.pool.join(', ')}`);
      lines.push(`  skills   ${preset.skills.assigned.length === 0 ? '—' : preset.skills.assigned.join(', ')}`);
      lines.push(
        `  host     ${preset.skills.hostProvided.length === 0 ? '—' : `${preset.skills.hostProvided.join(', ')} (host-provided)`}`,
      );
      if (preset.skills.hiddenByPolicy.length > 0) {
        lines.push(`  hidden   ${preset.skills.hiddenByPolicy.join(', ')}`);
      }
      lines.push(
        `  sources  ${Object.entries(preset.skills.sourceCounts).map(([key, value]) => `${key}=${String(value)}`).join(' ') || '—'}`,
      );
      lines.push(`  tools    ${preset.tools.rows.length === 0 ? '—' : preset.tools.rows.join(', ')}`);
      lines.push(
        `  flags    fs=${fsCell(preset.tools.fsFlags)} web=${preset.tools.web ? 'yes' : 'no'} mcp=${preset.tools.mcpClients.length === 0 ? '—' : preset.tools.mcpClients.join(', ')} count=${preset.tools.count === null ? 'unknown' : String(preset.tools.count)}`,
      );
      lines.push(
        `  mcp      policy=${preset.mcp.policy.denyAllMcp ? 'deny $mcp' : 'none'}` +
          `${preset.mcp.policy.raw.length === 0 ? '' : ` deny=[${preset.mcp.policy.raw.join(', ')}]`}` +
          ` servers: enabled=${preset.mcp.servers.enabled.length === 0 ? '—' : preset.mcp.servers.enabled.join(', ')}` +
          ` disabled=${preset.mcp.servers.disabled.length === 0 ? '—' : preset.mcp.servers.disabled.join(', ')}`,
      );
      if (preset.measured === null) {
        lines.push('  measured — (нет замера)');
      } else {
        const source = preset.measured.source;
        lines.push(
          `  measured tools=${preset.measured.tools ?? '?'} mcp=${preset.measured.mcp ?? '?'}` +
            ` tokens=${preset.measured.tokens ?? '?'} skills=${preset.measured.skills ?? '?'}` +
            ` sections.mcpResourceServers=${preset.measured.sections.mcpResourceServers === null ? '?' : String(preset.measured.sections.mcpResourceServers)}`,
        );
        lines.push(
          `  source   ${preset.measured.generatedAt ?? '?'} ${source === null ? '—' : `${source.kind} ${source.method ?? '?'} на ${source.host ?? '?'}`}`,
        );
      }
      if (preset.isolation.length > 0) {
        for (const isolation of preset.isolation) {
          lines.push(`  isolate  ${isolation.group} [${isolation.isolate.join(', ')}] → ${isolation.rows.join(', ')}`);
        }
      }
      for (const note of preset.notes) lines.push(`  note     ${note}`);
    }
  }

  if (report.meta.notes.length > 0) {
    lines.push('');
    lines.push('meta');
    for (const note of report.meta.notes) lines.push(`  ${note}`);
  }
  return lines.join('\n');
}

/** Render the report as machine-readable JSON (2-space indent). */
export function formatJson(report: CheckReport): string {
  return JSON.stringify(report, null, 2);
}

/** Format by requested format name. */
export function formatReport(report: CheckReport, format: Format): string {
  return format === 'json' ? formatJson(report) : formatTable(report);
}
