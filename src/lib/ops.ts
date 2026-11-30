/**
 * Pure write-layer operations on a Cordis profile patch.
 *
 * Every operation takes a parsed `yaml` Document and an intent, mutates the
 * document in memory and returns `applied` / `unchanged`. Nothing here touches
 * the filesystem, evaluates `!!js`, or starts the engine.
 *
 * Design rules (docs/v0-plan.md, B1–B3):
 *   - edits go through the Document API (`setIn` / `set` / `items.push`), never
 *     through "parse to a JS object and stringify again", so comments, blank
 *     lines and quoting outside the edited node survive byte for byte;
 *   - because the engine replaces a targeted row's `config` wholesale, an
 *     operation reads the whole current `config` and rewrites only the targeted
 *     field: unknown sibling fields and `!!js` markers stay as they are;
 *   - every operation is idempotent: applying it twice yields an empty text
 *     diff. `addPresetPluginRow` treats an existing row with the same id and the
 *     same content as a no-op and a differing row as a conflict, never as a
 *     silent overwrite.
 */

import {
  Scalar,
  isMap,
  isScalar,
  isSeq,
  type Document,
  type Node,
  type YAMLMap,
  type YAMLSeq,
} from 'yaml';

import { JsExpr, isJsExpr, parseCordisDocument } from './yaml.ts';

/** Package name of an agent preset declaration row. */
export const AGENT_PRESET_NAME = '@deepseek-ai/dsh-agent-preset';
/** Package name of the skill-directory plugin row. */
export const SKILL_FILESYSTEM_NAME = '@deepseek-ai/dsh-skill-filesystem';
/** Package name of the subagent tool row. */
export const TOOL_SUBAGENT_NAME = '@deepseek-ai/dsh-tool-subagent';
/** Custom tag that marks a `!!js` expression. */
export const JS_TAG = 'tag:yaml.org,2002:js';

/** One requested change, already validated by `intent.ts`. */
export type WriteOp =
  | { op: 'setPresetSkillDirs'; preset: string; dirs: string[] }
  | { op: 'addPresetPluginRow'; preset: string; row: Record<string, unknown>; position?: number }
  | { op: 'addTopLevelPluginRow'; row: Record<string, unknown>; position?: number }
  | { op: 'setPresetRowConfigField'; preset: string; row: string; path: string | string[]; value: unknown }
  | { op: 'setTopLevelRowConfigField'; row: string; path: string | string[]; value: unknown }
  | {
      op: 'removeConfigKey';
      scope: 'preset' | 'top-level';
      preset?: string;
      row: string;
      path: string | string[];
    }
  | { op: 'removePresetPluginRow'; preset: string; row: string }
  | {
      op: 'setSubagentAgentOption';
      row: string;
      provider?: string;
      model?: string;
      reasoningEffort?: string;
    };

export type OpStatus = 'applied' | 'unchanged';
export type OpOutcome = {
  op: WriteOp['op'];
  /** Human-readable target, e.g. `preset researcher / tool-web.config.searchMaxResults`. */
  target: string;
  status: 'applied' | 'unchanged' | 'error';
  message?: string;
};

/** A targeted operation failed; the document is considered unchanged. */
export class OpError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'OpError';
    this.code = code;
  }
}

export type OpsResult = {
  /** Serialized document (byte-identical to the input when nothing was applied). */
  text: string;
  outcomes: OpOutcome[];
  /** False when at least one operation failed. */
  ok: boolean;
};

function asMap(node: unknown): YAMLMap | null {
  return isMap(node) ? (node as YAMLMap) : null;
}

function asSeq(node: unknown): YAMLSeq | null {
  return isSeq(node) ? (node as YAMLSeq) : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function childNodes(node: Node): Node[] {
  const map = asMap(node);
  if (map !== null) {
    const children: Node[] = [];
    for (const pair of map.items) {
      const value = (pair as { value?: unknown }).value;
      if (value !== undefined && value !== null) children.push(value as Node);
    }
    return children;
  }
  const seq = asSeq(node);
  if (seq !== null) return seq.items as Node[];
  return [];
}

/** Depth-first traversal over every map/seq node of a document. */
function walk(node: unknown, visit: (node: Node) => void): void {
  if (node === null || typeof node !== 'object') return;
  visit(node as Node);
  for (const child of childNodes(node as Node)) walk(child, visit);
}

/** Canonical JSON used for deep comparisons (JsExpr becomes its source). */
function canonical(value: unknown): string {
  if (isJsExpr(value)) return JSON.stringify({ __js: value.source });
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Plain JS value of a node; `!!js` scalars stay {@link JsExpr} markers. */
export function nodeToPlain(node: unknown): unknown {
  if (node === undefined) return undefined;
  if (isScalar(node)) return node.value;
  if (isSeq(node)) return (node.items as unknown[]).map((item) => nodeToPlain(item));
  if (isMap(node)) {
    const out: Record<string, unknown> = {};
    for (const pair of node.items as { key?: unknown; value?: unknown }[]) {
      const keyNode = pair.key;
      const key = isScalar(keyNode) ? String(keyNode.value) : String(keyNode);
      out[key] = nodeToPlain(pair.value);
    }
    return out;
  }
  return node;
}

/** Alias kept short inside this module. */
const nodeValue = nodeToPlain;

function sameValue(node: unknown, expected: unknown): boolean {
  if (node === undefined) return false;
  return canonical(nodeValue(node)) === canonical(expected);
}

/**
 * Convert an intent value into a YAML node, keeping `!!js` support: an object
 * `{ "__js": "expression source" }` becomes a real `!!js` scalar, so a write
 * never has to evaluate or degrade a JavaScript expression.
 */
export function valueToNode(doc: Document, value: unknown): Node {
  if (isJsExpr(value)) {
    const scalar = new Scalar(value.source);
    scalar.tag = JS_TAG;
    return scalar;
  }
  if (Array.isArray(value)) {
    const seq = asSeq(doc.createNode([]));
    if (seq === null) throw new OpError('VALUE_CONVERSION', 'не удалось создать YAML-последовательность');
    for (const entry of value) seq.items.push(valueToNode(doc, entry));
    return seq;
  }
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>);
    if (keys.length === 1 && keys[0] === '__js' && typeof (value as { __js?: unknown }).__js === 'string') {
      const scalar = new Scalar((value as { __js: string }).__js);
      scalar.tag = JS_TAG;
      return scalar;
    }
    const map = asMap(doc.createNode({}));
    if (map === null) throw new OpError('VALUE_CONVERSION', 'не удалось создать YAML-отображение');
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      map.set(key, valueToNode(doc, entry));
    }
    return map;
  }
  return doc.createNode(value);
}

/**
 * Write a list of strings into an existing sequence in place.
 *
 * Replacing the whole node would drop comments attached to its items (for
 * example a note above the first skill directory), so existing items are
 * updated, missing ones appended and extra ones removed.
 */
function replaceStringSequence(doc: Document, seq: YAMLSeq, values: string[]): void {
  const common = Math.min(seq.items.length, values.length);
  for (let index = 0; index < common; index += 1) {
    const item = seq.items[index];
    if (isScalar(item)) item.value = values[index];
    else seq.items[index] = doc.createNode(values[index]);
  }
  for (let index = common; index < values.length; index += 1) {
    seq.items.push(doc.createNode(values[index]));
  }
  if (seq.items.length > values.length) seq.items.splice(values.length);
}

function requireNode(node: unknown, code: string, message: string): YAMLMap {
  const map = asMap(node);
  if (map === null) throw new OpError(code, message);
  return map;
}

function presetRows(doc: Document, presetId: string): YAMLMap[] {
  const found: YAMLMap[] = [];
  walk(doc.contents, (node) => {
    const map = asMap(node);
    if (map === null) return;
    if (stringValue(map.get('name')) !== AGENT_PRESET_NAME) return;
    const config = asMap(map.get('config'));
    if (config === null) return;
    if (stringValue(config.get('id')) === presetId) found.push(map);
  });
  return found;
}

function requirePreset(doc: Document, presetId: string): YAMLMap {
  const found = presetRows(doc, presetId);
  if (found.length === 0) {
    throw new OpError('PRESET_NOT_FOUND', `пресет "${presetId}" не найден в профильном патче`);
  }
  if (found.length > 1) {
    throw new OpError(
      'PRESET_AMBIGUOUS',
      `пресет "${presetId}" объявлен ${String(found.length)} раза: правка неоднозначна`,
    );
  }
  return found[0];
}

function presetConfig(doc: Document, preset: YAMLMap, presetId: string): YAMLMap {
  const config = asMap(preset.get('config'));
  if (config === null) throw new OpError('PRESET_CONFIG_MISSING', `у пресета "${presetId}" нет config`);
  return config;
}

function pluginsOf(doc: Document, preset: YAMLMap, presetId: string, create: boolean): YAMLSeq | null {
  const config = presetConfig(doc, preset, presetId);
  const existing = config.get('plugins');
  if (existing === undefined || existing === null) {
    if (!create) return null;
    config.set('plugins', doc.createNode([]));
    return asSeq(config.get('plugins'));
  }
  const seq = asSeq(existing);
  if (seq === null) {
    throw new OpError('PRESET_PLUGINS_NOT_A_LIST', `у пресета "${presetId}" config.plugins не массив`);
  }
  return seq;
}

function rowById(seq: YAMLSeq, rowId: string): { row: YAMLMap; index: number } | null {
  for (let index = 0; index < seq.items.length; index += 1) {
    const map = asMap(seq.items[index]);
    if (map === null) continue;
    if (stringValue(map.get('id')) === rowId) return { row: map, index };
  }
  return null;
}

function rowIdOf(row: YAMLMap): string | null {
  return stringValue(row.get('id'));
}

/** Insert a row node at `position` (default: end), keeping the rest in order. */
function insertRow(seq: YAMLSeq, node: Node, position?: number): void {
  if (position === undefined) {
    seq.items.push(node);
    return;
  }
  if (!Number.isInteger(position) || position < 0 || position > seq.items.length) {
    throw new OpError(
      'BAD_POSITION',
      `position=${String(position)} вне диапазона 0..${String(seq.items.length)}`,
    );
  }
  seq.items.splice(position, 0, node);
}

/** Replace `customSkillDirs` of the preset's skill-filesystem row, creating it if absent. */
export function setPresetSkillDirs(
  doc: Document,
  presetId: string,
  dirs: string[],
): OpStatus {
  const preset = requirePreset(doc, presetId);
  const plugins = pluginsOf(doc, preset, presetId, true);
  if (plugins === null) throw new OpError('PRESET_PLUGINS_MISSING', `у пресета "${presetId}" нет plugins`);

  let target: YAMLMap | null = null;
  for (const item of plugins.items) {
    const map = asMap(item);
    if (map !== null && stringValue(map.get('name')) === SKILL_FILESYSTEM_NAME) {
      if (target !== null) {
        throw new OpError(
          'ROW_AMBIGUOUS',
          `в пресете "${presetId}" больше одной строки ${SKILL_FILESYSTEM_NAME}`,
        );
      }
      target = map;
    }
  }

  if (target !== null) {
    const config = asMap(target.get('config'));
    if (config === null) {
      const created = asMap(doc.createNode({}));
      if (created === null) throw new OpError('VALUE_CONVERSION', 'не удалось создать config');
      target.set('config', created);
      created.set('customSkillDirs', valueToNode(doc, dirs));
      return 'applied';
    }
    const current = config.get('customSkillDirs');
    if (sameValue(current, dirs)) return 'unchanged';
    const seq = asSeq(current);
    if (seq !== null) replaceStringSequence(doc, seq, dirs);
    else config.set('customSkillDirs', valueToNode(doc, dirs));
    return 'applied';
  }

  const row = doc.createNode({
    id: 'skill-filesystem',
    name: SKILL_FILESYSTEM_NAME,
  });
  const rowMap = requireNode(row, 'VALUE_CONVERSION', 'не удалось создать строку skill-filesystem');
  const config = asMap(doc.createNode({}));
  if (config === null) throw new OpError('VALUE_CONVERSION', 'не удалось создать config');
  config.set('customSkillDirs', valueToNode(doc, dirs));
  rowMap.set('config', config);

  // Keep the skills row ahead of the tool rows, like the hand-written file does.
  let position = plugins.items.length;
  for (let index = 0; index < plugins.items.length; index += 1) {
    const item = asMap(plugins.items[index]);
    const name = item === null ? null : stringValue(item.get('name'));
    if (name !== null && name.startsWith('@deepseek-ai/dsh-tool-')) {
      position = index;
      break;
    }
  }
  insertRow(plugins, rowMap, position);
  return 'applied';
}

/** Insert a plugin row into the preset's `config.plugins`. */
export function addPresetPluginRow(
  doc: Document,
  presetId: string,
  row: Record<string, unknown>,
  options: { position?: number } = {},
): OpStatus {
  const id = stringValue(row['id']);
  if (id === null) throw new OpError('ROW_ID_MISSING', 'у новой строки нет строкового id');
  const preset = requirePreset(doc, presetId);
  const plugins = pluginsOf(doc, preset, presetId, true);
  if (plugins === null) throw new OpError('PRESET_PLUGINS_MISSING', `у пресета "${presetId}" нет plugins`);

  const existing = rowById(plugins, id);
  if (existing !== null) {
    if (canonical(nodeValue(existing.row)) === canonical(row)) return 'unchanged';
    throw new OpError(
      'ROW_CONFLICT',
      `строка "${id}" уже есть в пресете "${presetId}" и отличается от запрошенной; перезапись не выполняется`,
    );
  }
  insertRow(plugins, valueToNode(doc, row), options.position);
  return 'applied';
}

/** Top-level entry list of a patch document. */
function topLevelEntries(doc: Document): YAMLSeq {
  const seq = asSeq(doc.contents);
  if (seq === null) {
    throw new OpError('PATCH_NOT_A_LIST', 'верхний уровень патча должен быть массивом строк плагинов');
  }
  return seq;
}

/**
 * Find a top-level row by id, whether it is written as a bare entry
 * (`- id: x`) or inside an `insert:` list (`- insert: [{ id: x }]`).
 *
 * Both spellings mount the same row in the loader, so both count as "already
 * there": a second deployment must not append a duplicate under a different
 * spelling.
 */
function topLevelRowById(entries: YAMLSeq, rowId: string): YAMLMap | null {
  for (const item of entries.items) {
    const map = asMap(item);
    if (map === null) continue;
    if (stringValue(map.get('id')) === rowId) return map;
    const insert = asSeq(map.get('insert'));
    if (insert === null) continue;
    for (const child of insert.items) {
      const childMap = asMap(child);
      if (childMap !== null && stringValue(childMap.get('id')) === rowId) return childMap;
    }
  }
  return null;
}

/**
 * Insert a plugin row at the top level of the patch (not inside a preset).
 *
 * Same discipline as {@link addPresetPluginRow}: the row is built through the
 * Document API, so comments, blank lines, quoting and unknown fields of the rest
 * of the file survive; an existing row with the same id and the same content is
 * `unchanged`; a differing row is a conflict, never a silent overwrite.
 */
export function addTopLevelPluginRow(
  doc: Document,
  row: Record<string, unknown>,
  options: { position?: number } = {},
): OpStatus {
  const id = stringValue(row['id']);
  if (id === null) throw new OpError('ROW_ID_MISSING', 'у новой строки нет строкового id');
  const entries = topLevelEntries(doc);

  const existing = topLevelRowById(entries, id);
  if (existing !== null) {
    if (canonical(nodeValue(existing)) === canonical(row)) return 'unchanged';
    throw new OpError(
      'ROW_CONFLICT',
      `строка "${id}" уже есть на верхнем уровне патча и отличается от запрошенной; перезапись не выполняется`,
    );
  }
  insertRow(entries, valueToNode(doc, row), options.position);
  return 'applied';
}

function normalisePath(path: string | string[]): string[] {
  const segments = Array.isArray(path) ? path : path.split('.');
  if (segments.length === 0 || segments.some((segment) => segment.length === 0)) {
    throw new OpError('BAD_PATH', `некорректный путь поля: "${String(path)}"`);
  }
  for (const segment of segments) {
    if (segment === '__proto__' || segment === 'prototype' || segment === 'constructor') {
      throw new OpError('BAD_PATH', `запрещённый сегмент пути: "${segment}"`);
    }
  }
  return segments;
}

/** Set one field of a preset row's `config` by dot path. */
export function setPresetRowConfigField(
  doc: Document,
  presetId: string,
  rowId: string,
  path: string | string[],
  value: unknown,
): OpStatus {
  const segments = normalisePath(path);
  const preset = requirePreset(doc, presetId);
  const plugins = pluginsOf(doc, preset, presetId, false);
  if (plugins === null) {
    throw new OpError('ROW_NOT_FOUND', `в пресете "${presetId}" нет строки "${rowId}"`);
  }
  const found = rowById(plugins, rowId);
  if (found === null) throw new OpError('ROW_NOT_FOUND', `в пресете "${presetId}" нет строки "${rowId}"`);

  const rowConfig = asMap(found.row.get('config'));
  if (rowConfig === null) {
    const created = asMap(doc.createNode({}));
    if (created === null) throw new OpError('VALUE_CONVERSION', 'не удалось создать config');
    found.row.set('config', created);
    created.setIn(segments, valueToNode(doc, value));
    return 'applied';
  }

  const current = rowConfig.getIn(segments);
  if (sameValue(current, value)) return 'unchanged';
  rowConfig.setIn(segments, valueToNode(doc, value));
  return 'applied';
}

/** Set one field of a top-level row's `config` by dot path. */
export function setTopLevelRowConfigField(
  doc: Document,
  rowId: string,
  path: string | string[],
  value: unknown,
): OpStatus {
  const segments = normalisePath(path);
  const row = topLevelRowById(topLevelEntries(doc), rowId);
  if (row === null) {
    throw new OpError('ROW_NOT_FOUND', `на верхнем уровне патча нет строки "${rowId}"`);
  }

  const rowConfig = asMap(row.get('config'));
  if (rowConfig === null) {
    const created = asMap(doc.createNode({}));
    if (created === null) throw new OpError('VALUE_CONVERSION', 'не удалось создать config');
    row.set('config', created);
    created.setIn(segments, valueToNode(doc, value));
    return 'applied';
  }

  const current = rowConfig.getIn(segments);
  if (sameValue(current, value)) return 'unchanged';
  rowConfig.setIn(segments, valueToNode(doc, value));
  return 'applied';
}

/** Locate the row a `removeConfigKey` patch targets; null when it is absent. */
function rowForConfigKey(
  doc: Document,
  scope: 'preset' | 'top-level',
  rowId: string,
  presetId: string | undefined,
): YAMLMap | null {
  if (scope === 'top-level') return topLevelRowById(topLevelEntries(doc), rowId);
  if (presetId === undefined) {
    throw new OpError('PRESET_REQUIRED', 'для scope=preset нужен preset id');
  }
  const preset = requirePreset(doc, presetId);
  const plugins = pluginsOf(doc, preset, presetId, false);
  if (plugins === null) return null;
  const found = rowById(plugins, rowId);
  return found === null ? null : found.row;
}

/**
 * Delete one key from a row's `config`.
 *
 * Deleting rather than writing an empty value matters: `policies.<preset>` with
 * `deny: []` still declares a policy, while an absent key means "no policy", and
 * the report distinguishes the two. An absent row, container or key is a no-op.
 */
export function removeConfigKey(
  doc: Document,
  scope: 'preset' | 'top-level',
  rowId: string,
  path: string | string[],
  options: { preset?: string } = {},
): OpStatus {
  const segments = normalisePath(path);
  const row = rowForConfigKey(doc, scope, rowId, options.preset);
  if (row === null) return 'unchanged';

  const rowConfig = asMap(row.get('config'));
  if (rowConfig === null) return 'unchanged';

  const leaf = segments[segments.length - 1];
  const parent = segments.length === 1 ? rowConfig : rowConfig.getIn(segments.slice(0, -1));
  const parentMap = asMap(parent);
  if (parentMap === null) return 'unchanged';
  if (!parentMap.has(leaf)) return 'unchanged';
  parentMap.delete(leaf);
  return 'applied';
}

/** Remove a plugin row by id. Removing an absent row is a no-op. */
export function removePresetPluginRow(doc: Document, presetId: string, rowId: string): OpStatus {
  const preset = requirePreset(doc, presetId);
  const plugins = pluginsOf(doc, preset, presetId, false);
  if (plugins === null) return 'unchanged';
  const found = rowById(plugins, rowId);
  if (found === null) return 'unchanged';
  plugins.items.splice(found.index, 1);
  return 'applied';
}

const SUBAGENT_OPTION_KEYS = ['provider', 'model', 'reasoningEffort'] as const;

/** Set `agentOptions.*` on one `tool-subagent` row, wherever it is declared. */
export function setSubagentAgentOption(
  doc: Document,
  toolRowId: string,
  options: { provider?: string; model?: string; reasoningEffort?: string },
): OpStatus {
  const requested = SUBAGENT_OPTION_KEYS.filter((key) => options[key] !== undefined);
  if (requested.length === 0) {
    throw new OpError('NO_OPTIONS', 'нужен хотя бы один из provider/model/reasoningEffort');
  }

  const rows: YAMLMap[] = [];
  walk(doc.contents, (node) => {
    const map = asMap(node);
    if (map === null) return;
    if (stringValue(map.get('name')) !== TOOL_SUBAGENT_NAME) return;
    if (rowIdOf(map) === toolRowId) rows.push(map);
  });
  if (rows.length === 0) throw new OpError('ROW_NOT_FOUND', `строка tool-subagent "${toolRowId}" не найдена`);
  if (rows.length > 1) {
    throw new OpError('ROW_AMBIGUOUS', `строка tool-subagent "${toolRowId}" объявлена ${String(rows.length)} раза`);
  }

  const row = rows[0];
  let config = asMap(row.get('config'));
  if (config === null) {
    const created = asMap(doc.createNode({}));
    if (created === null) throw new OpError('VALUE_CONVERSION', 'не удалось создать config');
    row.set('config', created);
    config = created;
  }
  let agentOptions = asMap(config.get('agentOptions'));
  if (agentOptions === null) {
    const created = asMap(doc.createNode({}));
    if (created === null) throw new OpError('VALUE_CONVERSION', 'не удалось создать agentOptions');
    config.set('agentOptions', created);
    agentOptions = created;
  }

  let changed = false;
  for (const key of requested) {
    const value = options[key];
    if (value === undefined) continue;
    if (sameValue(agentOptions.get(key), value)) continue;
    agentOptions.set(key, value);
    changed = true;
  }
  return changed ? 'applied' : 'unchanged';
}

/** Human-readable target of an operation, used in `plan`/`apply` reports. */
export function describeOp(op: WriteOp): string {
  switch (op.op) {
    case 'setPresetSkillDirs':
      return `preset ${op.preset} / skill-filesystem.config.customSkillDirs`;
    case 'addPresetPluginRow':
      return `preset ${op.preset} / plugins += ${String(op.row['id'] ?? '?')}`;
    case 'addTopLevelPluginRow':
      return `top level / plugins += ${String(op.row['id'] ?? '?')}`;
    case 'setPresetRowConfigField':
      return `preset ${op.preset} / ${op.row}.config.${Array.isArray(op.path) ? op.path.join('.') : op.path}`;
    case 'setTopLevelRowConfigField':
      return `top level ${op.row} / config.${Array.isArray(op.path) ? op.path.join('.') : op.path}`;
    case 'removeConfigKey':
      return `${op.scope === 'preset' ? `preset ${op.preset ?? '?'} / ` : 'top level '}${op.row} / config.${
        Array.isArray(op.path) ? op.path.join('.') : op.path
      } (удалить ключ)`;
    case 'removePresetPluginRow':
      return `preset ${op.preset} / plugins -= ${op.row}`;
    case 'setSubagentAgentOption':
      return `tool-subagent ${op.row} / config.agentOptions`;
  }
}

/** Apply operations to a parsed document. Stops at the first failure. */
export function applyOpsToDocument(
  doc: Document,
  ops: WriteOp[],
): { outcomes: OpOutcome[]; ok: boolean } {
  const outcomes: OpOutcome[] = [];
  for (const op of ops) {
    const target = describeOp(op);
    const before = doc.toString();
    try {
      let status: OpStatus;
      switch (op.op) {
        case 'setPresetSkillDirs':
          status = setPresetSkillDirs(doc, op.preset, op.dirs);
          break;
        case 'addPresetPluginRow':
          status = addPresetPluginRow(doc, op.preset, op.row, op.position === undefined ? {} : { position: op.position });
          break;
        case 'addTopLevelPluginRow':
          status = addTopLevelPluginRow(doc, op.row, op.position === undefined ? {} : { position: op.position });
          break;
        case 'setPresetRowConfigField':
          status = setPresetRowConfigField(doc, op.preset, op.row, op.path, op.value);
          break;
        case 'setTopLevelRowConfigField':
          status = setTopLevelRowConfigField(doc, op.row, op.path, op.value);
          break;
        case 'removeConfigKey':
          status = removeConfigKey(doc, op.scope, op.row, op.path, op.preset === undefined ? {} : { preset: op.preset });
          break;
        case 'removePresetPluginRow':
          status = removePresetPluginRow(doc, op.preset, op.row);
          break;
        case 'setSubagentAgentOption':
          status = setSubagentAgentOption(doc, op.row, {
            ...(op.provider === undefined ? {} : { provider: op.provider }),
            ...(op.model === undefined ? {} : { model: op.model }),
            ...(op.reasoningEffort === undefined ? {} : { reasoningEffort: op.reasoningEffort }),
          });
          break;
      }
      // The operation's own bookkeeping must agree with the serialized text.
      const applied = doc.toString() !== before;
      outcomes.push({ op: op.op, target, status: applied ? 'applied' : status === 'applied' ? 'applied' : 'unchanged' });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      outcomes.push({ op: op.op, target, status: 'error', message });
      return { outcomes, ok: false };
    }
  }
  return { outcomes, ok: true };
}

/**
 * Apply a list of operations to patch text.
 *
 * A failed operation stops the run: the returned text then equals the input, so
 * a caller can never write a half-applied intent by accident.
 */
export function applyOps(text: string, ops: WriteOp[], options: { label?: string } = {}): OpsResult {
  const doc = parseCordisDocument(text, options.label === undefined ? {} : { label: options.label });
  const before = doc.toString();
  const { outcomes, ok } = applyOpsToDocument(doc, ops);
  if (!ok) return { text: before, outcomes, ok: false };
  return { text: doc.toString(), outcomes, ok: true };
}
