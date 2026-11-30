/**
 * Report model and renderers for `dsh-control check`.
 *
 * The JSON schema is stable and intentionally small:
 * {
 *   profile, generatedAt,
 *   presets: [{ id, tools: { count, bySource, tokensEstimate },
 *               skills: { assigned, visible, hidden }, notes }],
 *   meta: { readOnly: true }
 * }
 *
 * v0 skeleton: the same schema, but presets is empty because YAML parsing is
 * not implemented yet. The shape never changes between skeleton and real run.
 */

export type Format = 'table' | 'json';

export type ToolSummary = {
  /** Number of tools visible to the preset. */
  count: number;
  /** Tool count attributed to each origin layer (global / preset row / bundle / restrict). */
  bySource: Record<string, number>;
  /** Engine formula estimate, not a tokenizer result. */
  tokensEstimate: number;
};

export type SkillSummary = {
  /** Skill dirs / names assigned to the preset via customSkillDirs. */
  assigned: string[];
  /** Skills actually visible to the model. */
  visible: string[];
  /** Skills hidden by policy. */
  hidden: string[];
};

export type PresetReport = {
  id: string;
  tools: ToolSummary;
  skills: SkillSummary;
  notes: string[];
};

export type CheckReport = {
  profile: string;
  /** ISO-8601 timestamp of the run. */
  generatedAt: string;
  presets: PresetReport[];
  meta: {
    /** Guarantee of this command: nothing on disk is modified. */
    readOnly: true;
  };
};

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + ' '.repeat(width - value.length);
}

function skillCounts(skills: SkillSummary): string {
  return `${skills.assigned.length}/${skills.visible.length}/${skills.hidden.length}`;
}

/** Render the report as a human-readable table. */
export function formatTable(report: CheckReport): string {
  const lines: string[] = [];
  lines.push(`profile     ${report.profile}`);
  lines.push(`generatedAt ${report.generatedAt}`);
  lines.push(`readOnly    ${report.meta.readOnly}`);
  lines.push('');

  if (report.presets.length === 0) {
    lines.push('presets     нет данных: v0 skeleton не разбирает YAML');
    return lines.join('\n');
  }

  const header = ['ID', 'TOOLS', 'TOKENS~', 'SKILLS a/v/h', 'NOTES'];
  const rows = report.presets.map((preset) => [
    preset.id,
    String(preset.tools.count),
    String(preset.tools.tokensEstimate),
    skillCounts(preset.skills),
    preset.notes.join('; '),
  ]);

  const widths = header.map((cell, index) =>
    Math.max(cell.length, ...rows.map((row) => row[index].length)),
  );

  lines.push(header.map((cell, index) => pad(cell, widths[index])).join('  '));
  for (const row of rows) {
    lines.push(row.map((cell, index) => pad(cell, widths[index])).join('  '));
  }
  return lines.join('\n');
}

/** Render the report as machine-readable JSON (2-space indent, trailing newline added by caller). */
export function formatJson(report: CheckReport): string {
  return JSON.stringify(report, null, 2);
}

/** Format by requested format name. */
export function formatReport(report: CheckReport, format: Format): string {
  return format === 'json' ? formatJson(report) : formatTable(report);
}
