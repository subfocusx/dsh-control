/**
 * Semantic diff of a composed preset tree ("before" vs "after").
 *
 * The file diff answers "what changed in the YAML"; this answers "what does the
 * engine now compose": which presets exist, their order, their capability rows,
 * skill pools and subagent routing. Only fields the tree actually states are
 * compared — nothing is inferred.
 */

import type { Row } from './compose.ts';
import { declarePresets } from './presets.ts';
import { declaredSkillRoots } from './skills-scan.ts';
import { isJsExpr } from './yaml.ts';

export type TreeSummary = {
  /** Number of top-level composed rows. */
  rows: number;
  /** One line per preset/field, key = `preset.<id>.<field>`. */
  fields: Map<string, string>;
  /** Preset ids in tree order. */
  presets: string[];
};

function isRow(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (isJsExpr(value)) return `!!js ${value.source}`;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/** Flatten a composed tree into comparable `preset.<id>.<field>` lines. */
export function summarizeTree(tree: Row[]): TreeSummary {
  const fields = new Map<string, string>();
  const declarations = declarePresets(tree);
  fields.set('tree.rows', String(tree.length));

  for (const declaration of declarations) {
    const prefix = `preset.${declaration.id}`;
    fields.set(`${prefix}.name`, text(declaration.name));
    fields.set(`${prefix}.order`, text(declaration.order));

    const plugins = declaration.plugins.map((plugin) => {
      const id = typeof plugin.id === 'string' ? plugin.id : '';
      const name = typeof plugin.name === 'string' ? plugin.name : '?';
      return id.length === 0 ? name : `${id}:${name}`;
    });
    fields.set(`${prefix}.plugins`, plugins.join(', '));

    const dirs: string[] = [];
    const unresolved: string[] = [];
    for (const config of declaration.skillConfigs) {
      const declared = declaredSkillRoots(config);
      dirs.push(...declared.custom);
      unresolved.push(...declared.unresolved);
    }
    fields.set(`${prefix}.skillDirs`, dirs.length === 0 ? '—' : dirs.join(', '));
    if (unresolved.length > 0) fields.set(`${prefix}.skillDirsJs`, unresolved.join(', '));

    for (const plugin of declaration.plugins) {
      if (plugin.name !== '@deepseek-ai/dsh-tool-subagent') continue;
      const config = isRow(plugin.config) ? plugin.config : {};
      const options = isRow(config['agentOptions']) ? config['agentOptions'] : {};
      const rowId = typeof plugin.id === 'string' ? plugin.id : '?';
      fields.set(
        `${prefix}.subagent.${rowId}`,
        [
          text(options['provider']),
          text(options['model']),
          text(options['reasoningEffort']),
          `→${text(config['agentPreset'])}`,
        ].join('/'),
      );
    }
  }

  return {
    rows: tree.length,
    fields,
    presets: declarations.map((declaration) => declaration.id),
  };
}

/** Render a readable semantic diff; empty string when nothing relevant changed. */
export function formatTreeDiff(
  before: TreeSummary,
  after: TreeSummary,
  options: { fromLabel?: string; toLabel?: string } = {},
): string {
  const keys = [...new Set([...before.fields.keys(), ...after.fields.keys()])].sort((left, right) =>
    left.localeCompare(right),
  );
  const lines: string[] = [];
  for (const key of keys) {
    const oldValue = before.fields.get(key);
    const newValue = after.fields.get(key);
    if (oldValue === newValue) continue;
    lines.push(oldValue === undefined ? `+ ${key} = ${newValue ?? '—'}` : `- ${key} = ${oldValue}`);
    if (newValue !== undefined) lines.push(`+ ${key} = ${newValue}`);
  }

  const added = after.presets.filter((id) => !before.presets.includes(id));
  const removed = before.presets.filter((id) => !after.presets.includes(id));
  for (const id of removed) lines.push(`- preset ${id} (удалён)`);
  for (const id of added) lines.push(`+ preset ${id} (добавлен)`);

  if (lines.length === 0) return '';
  const header = [
    `--- tree ${options.fromLabel ?? 'before'} (${String(before.rows)} строк)`,
    `+++ tree ${options.toLabel ?? 'after'} (${String(after.rows)} строк)`,
  ];
  return `${[...header, ...lines].join('\n')}\n`;
}
