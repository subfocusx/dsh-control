/**
 * Local type guards for the fields the write-layer can touch.
 *
 * The engine's `--dump-config-schema` does not descend into an agent preset's
 * `config.plugins[]` (it reports each preset row as an unrecognized loader tree
 * carrier and returns no schema for its children), so it cannot catch a wrong
 * type such as `order: "не число"`. For the small set of fields an operation may
 * write, the type is known from the installed plugin schemas; this module checks
 * exactly those fields and leaves everything else untouched.
 *
 * These are deliberately narrow guards, not a second schema language: an
 * unknown row or field is not an error, and nothing is normalised or defaulted.
 */

import { isMap, isSeq, type Document, type Node, type YAMLMap } from 'yaml';

import { AGENT_PRESET_NAME, SKILL_FILESYSTEM_NAME, TOOL_SUBAGENT_NAME, nodeToPlain } from './ops.ts';
import { isJsExpr } from './yaml.ts';

export type FieldViolation = {
  /** Where the value lives, e.g. `preset researcher / tool-fs.config.read`. */
  path: string;
  message: string;
};

type Rule = 'number' | 'boolean' | 'string' | 'string[]';

const TOOL_FS_RULES: Record<string, Rule> = {
  read: 'boolean',
  readImage: 'boolean',
  write: 'boolean',
  edit: 'boolean',
  applyPatch: 'boolean',
  readLimit: 'number',
  readMaxBytes: 'number',
};

const TOOL_WEB_RULES: Record<string, Rule> = {
  fetch: 'boolean',
  searchTimeoutMs: 'number',
  fetchMaxOutputChars: 'number',
  searchMaxResults: 'number',
  searchSummaryMaxChars: 'number',
  searchMaxQueries: 'number',
};

const SKILL_FS_RULES: Record<string, Rule> = {
  includeDefaultRoots: 'boolean',
  customSkillDirs: 'string[]',
};

const SUBAGENT_RULES: Record<string, Rule> = {
  agentPreset: 'string',
};

const AGENT_OPTION_RULES: Record<string, Rule> = {
  provider: 'string',
  model: 'string',
  reasoningEffort: 'string',
};

function asMap(node: unknown): YAMLMap | null {
  return isMap(node) ? (node as YAMLMap) : null;
}

function present(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (isJsExpr(value)) return false; // Runtime value: nothing to type-check.
  return true;
}

function checkRule(value: unknown, rule: Rule): boolean {
  if (!present(value)) return true;
  switch (rule) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'string':
      return typeof value === 'string';
    case 'string[]':
      return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
  }
}

function checkMap(
  config: Record<string, unknown> | null,
  rules: Record<string, Rule>,
  path: string,
  violations: FieldViolation[],
): void {
  if (config === null) return;
  for (const [field, rule] of Object.entries(rules)) {
    const value = config[field];
    if (!present(value)) continue;
    if (!checkRule(value, rule)) {
      violations.push({
        path: `${path}.${field}`,
        message: `ожидался тип ${rule}, получено ${JSON.stringify(value)}`,
      });
    }
  }
}

function plain(node: unknown): unknown {
  return nodeToPlain(node);
}

function walk(node: unknown, visit: (node: Node) => void): void {
  if (node === null || typeof node !== 'object') return;
  visit(node as Node);
  const map = asMap(node);
  const children: unknown[] = map === null ? (isSeq(node) ? (node as { items: unknown[] }).items : []) : map.items.map((pair) => (pair as { value?: unknown }).value);
  for (const child of children) walk(child, visit);
}

/**
 * Check known field types across every preset declared in the document.
 * Unknown rows and unknown fields are ignored by design.
 */
export function checkKnownFieldTypes(doc: Document): FieldViolation[] {
  const violations: FieldViolation[] = [];

  walk(doc.contents, (node) => {
    const map = asMap(node);
    if (map === null) return;
    if (map.get('name') !== AGENT_PRESET_NAME) return;
    const config = asMap(map.get('config'));
    if (config === null) return;
    const presetId = config.get('id');
    if (typeof presetId !== 'string') return;
    const presetPath = `preset ${presetId}`;
    checkMap(plain(config) as Record<string, unknown> | null, {
      id: 'string',
      name: 'string',
      description: 'string',
      order: 'number',
    }, presetPath, violations);

    const plugins = config.get('plugins');
    if (!isSeq(plugins)) return;
    for (const item of (plugins as { items: unknown[] }).items) {
      const plugin = asMap(item);
      if (plugin === null) continue;
      const pluginName = plugin.get('name');
      const rowId = plugin.get('id');
      const rowPath = `${presetPath} / ${typeof rowId === 'string' ? rowId : String(pluginName ?? '?')}`;
      const rowConfig = plain(plugin.get('config')) as Record<string, unknown> | null;
      if (pluginName === '@deepseek-ai/dsh-tool-fs') {
        checkMap(rowConfig, TOOL_FS_RULES, `${rowPath}.config`, violations);
      } else if (pluginName === '@deepseek-ai/dsh-tool-web') {
        checkMap(rowConfig, TOOL_WEB_RULES, `${rowPath}.config`, violations);
      } else if (pluginName === SKILL_FILESYSTEM_NAME) {
        checkMap(rowConfig, SKILL_FS_RULES, `${rowPath}.config`, violations);
      } else if (pluginName === TOOL_SUBAGENT_NAME) {
        checkMap(rowConfig, SUBAGENT_RULES, `${rowPath}.config`, violations);
        const options = rowConfig?.['agentOptions'];
        if (isJsExpr(options)) continue;
        checkMap(
          options !== null && typeof options === 'object' ? (options as Record<string, unknown>) : null,
          AGENT_OPTION_RULES,
          `${rowPath}.config.agentOptions`,
          violations,
        );
      }
    }
  });

  return violations;
}
