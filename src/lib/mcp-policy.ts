/**
 * `setMcpAccess`: closing and opening the MCP surface of one preset.
 *
 * The switch is a policy, not a plugin: the host row `tool-visibility` carries
 * `config.policies.<preset>.deny`, and `deny: ['$mcp']` hides every MCP tool from
 * that preset while `deny` without the alias — or no policy at all — leaves the
 * surface open. The policy lives on a **top-level** row, which the write layer
 * only learnt to edit with `setTopLevelRowConfigField` / `removeConfigKey`, so
 * this module is the planner on top of those two operations:
 *
 *   hidden     → the preset's policy exists and its `deny` list contains `$mcp`,
 *                other entries (and other presets) untouched;
 *   available  → the `policies.<preset>` key is deleted, not set to an empty
 *                value: "no policy" and "policy denying nothing" are different
 *                facts in the report, and only the first one is the default.
 *
 * Nothing here writes, evaluates `!!js` or boots anything; the command decides
 * when the plan becomes a file.
 */

import { parseCordisYaml, isJsExpr } from './yaml.ts';
import { MCP_SERVICE_ALIAS, TOOL_VISIBILITY_ROW_ID } from './mcp.ts';
import type { WriteOp } from './ops.ts';

/** A policy request the configuration cannot satisfy; the caller maps it to exit 2. */
export class McpControlError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'McpControlError';
    this.code = code;
  }
}

/** The two states the handle knows. */
export const MCP_STATES = ['hidden', 'available'] as const;
export type McpState = (typeof MCP_STATES)[number];

export function isMcpState(value: unknown): value is McpState {
  return typeof value === 'string' && (MCP_STATES as readonly string[]).includes(value);
}

type Plain = Record<string, unknown>;

function isPlain(value: unknown): value is Plain {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !isJsExpr(value);
}

/** One preset's policy, as written. */
export type McpPolicyEntry = {
  /** `deny` entries in declaration order; `!!js` entries appear as their source. */
  deny: string[];
  /** `deny` entries that are `!!js` expressions (never evaluated). */
  unresolved: string[];
  /** True when `deny` is not a list at all (a scalar or an expression). */
  denyIsScalar: boolean;
};

/** Everything the handle needs to know about the policy row. */
export type McpPolicyFacts = {
  /** A top-level `tool-visibility` row exists in the patch. */
  rowPresent: boolean;
  /** `name:` of that row, when it declares one. */
  rowName: string | null;
  /** The row declares `config.policies` as a map. */
  policiesPresent: boolean;
  /** Preset ids with a policy entry, in file order. */
  presets: string[];
  /** The targeted preset's entry, or null when it has no policy. */
  entry: McpPolicyEntry | null;
  notes: string[];
};

function policyEntryOf(value: unknown): McpPolicyEntry {
  const deny: string[] = [];
  const unresolved: string[] = [];
  let denyIsScalar = false;
  if (!isPlain(value)) return { deny, unresolved, denyIsScalar: true };
  const raw = value['deny'];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') deny.push(item);
      else if (isJsExpr(item)) unresolved.push(item.source);
      else if (item !== null && item !== undefined) unresolved.push(String(item));
    }
  } else if (typeof raw === 'string') {
    deny.push(raw);
    denyIsScalar = true;
  } else if (isJsExpr(raw)) {
    unresolved.push(raw.source);
    denyIsScalar = true;
  } else if (raw !== undefined && raw !== null) {
    unresolved.push(JSON.stringify(raw));
    denyIsScalar = true;
  }
  return { deny, unresolved, denyIsScalar };
}

/** Find the top-level `tool-visibility` row of a patch text (plain, no evaluation). */
function findPolicyRow(patchText: string): Plain | null {
  let parsed: unknown;
  try {
    parsed = parseCordisYaml(patchText, { label: 'профильный патч' }).value;
  } catch {
    throw new McpControlError('PATCH_UNREADABLE', 'профильный патч не читается как YAML');
  }
  if (!Array.isArray(parsed)) return null;

  const matches: Plain[] = [];
  const consider = (row: unknown): void => {
    if (!isPlain(row)) return;
    if (row['id'] !== TOOL_VISIBILITY_ROW_ID) return;
    matches.push(row);
  };
  for (const entry of parsed) {
    if (!isPlain(entry)) continue;
    consider(entry);
    const insert = entry['insert'];
    if (Array.isArray(insert)) for (const row of insert) consider(row);
  }
  if (matches.length > 1) {
    throw new McpControlError(
      'ROW_AMBIGUOUS',
      `строка ${TOOL_VISIBILITY_ROW_ID} объявлена ${String(matches.length)} раза: политика неоднозначна`,
    );
  }
  return matches[0] ?? null;
}

/** Preset ids the patch declares, in file order. */
export function declaredPresets(patchText: string): string[] {
  let parsed: unknown;
  try {
    parsed = parseCordisYaml(patchText, { label: 'профильный патч' }).value;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const ids: string[] = [];
  const consider = (row: unknown): void => {
    if (!isPlain(row)) return;
    if (row['name'] !== '@deepseek-ai/dsh-agent-preset') return;
    const config = row['config'];
    if (!isPlain(config)) return;
    const id = config['id'];
    if (typeof id === 'string' && id.length > 0 && !ids.includes(id)) ids.push(id);
  };
  for (const entry of parsed) {
    if (!isPlain(entry)) continue;
    consider(entry);
    const insert = entry['insert'];
    if (Array.isArray(insert)) for (const row of insert) consider(row);
  }
  return ids;
}

/** Read the policy facts of one preset from patch text. */
export function readMcpPolicy(patchText: string, preset: string): McpPolicyFacts {
  const notes: string[] = [];
  const row = findPolicyRow(patchText);
  if (row === null) {
    return {
      rowPresent: false,
      rowName: null,
      policiesPresent: false,
      presets: [],
      entry: null,
      notes: ['строки tool-visibility нет: политика MCP не действует ни на один пресет'],
    };
  }
  const name = typeof row['name'] === 'string' ? row['name'] : null;
  const config = isPlain(row['config']) ? (row['config'] as Plain) : {};
  const policies = isPlain(config['policies']) ? (config['policies'] as Plain) : null;
  if (policies === null) {
    if (config['policies'] !== undefined && config['policies'] !== null) {
      notes.push('config.policies не является отображением: политика не читается как карта и не правится');
    }
    return {
      rowPresent: true,
      rowName: name,
      policiesPresent: false,
      presets: [],
      entry: null,
      notes,
    };
  }
  const presets = Object.keys(policies);
  const entry = Object.hasOwn(policies, preset) ? policyEntryOf(policies[preset]) : null;
  return { rowPresent: true, rowName: name, policiesPresent: true, presets, entry, notes };
}

/** The plan of one `mcp set` run. */
export type McpPlan = {
  preset: string;
  state: McpState;
  facts: McpPolicyFacts;
  /** `deny` before the change; null when the preset has no policy. */
  denyBefore: string[] | null;
  /** `deny` the plan leaves behind; null means "no policy entry". */
  denyAfter: string[] | null;
  ops: WriteOp[];
  /** True when the plan changes something (ops still run: they stay idempotent). */
  changed: boolean;
  /** Informational lines. */
  notes: string[];
  /** Lines the reader must see before approving: something gets replaced. */
  warnings: string[];
};

/**
 * Build the operations that put one preset's MCP surface into `state`.
 *
 * The plan is a pure function of the patch text: the same document always yields
 * the same operations, and applying them twice yields no diff.
 */
export function planMcpAccess(patchText: string, preset: string, state: McpState): McpPlan {
  if (preset.trim().length === 0) {
    throw new McpControlError('PRESET_REQUIRED', 'нужен --preset <id>: политика ставится одному пресету');
  }
  const presets = declaredPresets(patchText);
  if (!presets.includes(preset)) {
    throw new McpControlError(
      'PRESET_NOT_FOUND',
      `пресет "${preset}" не найден в профильном патче` +
        (presets.length === 0 ? '' : ` (есть: ${presets.join(', ')})`),
    );
  }
  const facts = readMcpPolicy(patchText, preset);
  if (!facts.rowPresent) {
    throw new McpControlError(
      'ROW_NOT_FOUND',
      `на верхнем уровне патча нет строки ${TOOL_VISIBILITY_ROW_ID}: политика MCP не действует, ` +
        'менять нечего (сначала установите плагин: dsh-control apply deploy)',
    );
  }
  const notes: string[] = [];
  const warnings = [...facts.notes];

  if (state === 'hidden') {
    if (facts.entry !== null && facts.entry.unresolved.length > 0) {
      throw new McpControlError(
        'DENY_UNRESOLVED',
        `у пресета "${preset}" в deny есть !!js (${facts.entry.unresolved.join(', ')}): ` +
          'файл нельзя переписать, не вычислив выражение',
      );
    }
    if (facts.entry !== null && facts.entry.denyIsScalar) {
      warnings.push(`deny у "${preset}" записан не списком: он будет заменён списком с ${MCP_SERVICE_ALIAS}`);
    }
    const before = facts.entry === null ? null : [...facts.entry.deny];
    const after = before === null ? [MCP_SERVICE_ALIAS] : [...before];
    if (!after.includes(MCP_SERVICE_ALIAS)) after.push(MCP_SERVICE_ALIAS);
    const changed = before === null || before.length !== after.length || !before.includes(MCP_SERVICE_ALIAS);
    if (before !== null && before.length > 0 && changed) {
      notes.push(`прочие записи deny сохранены: ${before.join(', ')}`);
    }
    return {
      preset,
      state,
      facts,
      denyBefore: before,
      denyAfter: after,
      ops: [
        { op: 'setTopLevelRowConfigField', row: TOOL_VISIBILITY_ROW_ID, path: ['policies', preset, 'deny'], value: after },
      ],
      changed,
      notes,
      warnings,
    };
  }

  const before = facts.entry === null ? null : [...facts.entry.deny];
  if (before === null) {
    notes.push('политики нет: MCP уже доступен, писать нечего');
    return { preset, state, facts, denyBefore: null, denyAfter: null, ops: [], changed: false, notes, warnings };
  }
  const remaining = facts.presets.filter((id) => id !== preset);
  if (remaining.length === 0) {
    warnings.push(
      'policies после удаления пуст: строку tool-visibility не убираем (плагин смонтирован), ' +
        'поведение по умолчанию — MCP доступен',
    );
  } else {
    notes.push(`политики остальных пресетов сохранены: ${remaining.join(', ')}`);
  }
  return {
    preset,
    state,
    facts,
    denyBefore: before,
    denyAfter: null,
    ops: [{ op: 'removeConfigKey', scope: 'top-level', row: TOOL_VISIBILITY_ROW_ID, path: ['policies', preset] }],
    changed: true,
    notes,
    warnings,
  };
}

/**
 * Presets whose policy the plan must not touch, with a verdict per preset.
 *
 * The command prints this list, so "the other four are unchanged" is a fact
 * derived from the two documents rather than a claim.
 */
export function compareOtherPresets(
  beforeText: string,
  afterText: string,
  preset: string,
): { preset: string; before: string[] | null; after: string[] | null; same: boolean }[] {
  const before = readMcpPolicy(beforeText, '');
  const after = readMcpPolicy(afterText, '');
  const ids = [...new Set([...before.presets, ...after.presets])].filter((id) => id !== preset).sort();
  const readDense = (text: string, id: string): string[] | null => {
    const facts = readMcpPolicy(text, id);
    return facts.entry === null ? null : facts.entry.deny;
  };
  return ids.map((id) => {
    const left = readDense(beforeText, id);
    const right = readDense(afterText, id);
    const same = JSON.stringify(left) === JSON.stringify(right);
    return { preset: id, before: left, after: right, same };
  });
}
