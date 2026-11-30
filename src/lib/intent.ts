/**
 * Intent schema for the write-layer.
 *
 * An intent is a small JSON document:
 *
 * ```json
 * {"ops": [
 *   {"op": "setPresetSkillDirs", "preset": "researcher", "dirs": ["/a", "/b"]},
 *   {"op": "setSubagentAgentOption", "row": "tool-researcher",
 *    "provider": "opencode-go", "model": "m", "reasoningEffort": "low"}
 * ]}
 * ```
 *
 * Validation is strict and total: unknown operations, unknown fields, wrong
 * types and empty strings are reported as readable problems, all at once, so a
 * typo never reaches the Document API. Semantic targets (does the preset exist?)
 * are checked by the operations themselves.
 */

import fs from 'node:fs';

import type { WriteOp } from './ops.ts';

/** Intent is not valid JSON or does not match the documented schema. */
export class IntentError extends Error {
  readonly code = 'INTENT_INVALID';
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`некорректный интент:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'IntentError';
    this.problems = problems;
  }
}

const OP_NAMES = [
  'setPresetSkillDirs',
  'addPresetPluginRow',
  'addTopLevelPluginRow',
  'setPresetRowConfigField',
  'setTopLevelRowConfigField',
  'removeConfigKey',
  'removePresetPluginRow',
  'setSubagentAgentOption',
] as const;

type OpName = (typeof OP_NAMES)[number];

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function nonEmptyString(value: unknown, field: string, problems: string[], prefix: string): string | null {
  if (!isNonEmptyString(value)) {
    problems.push(`${prefix}: поле "${field}" должно быть непустой строкой`);
    return null;
  }
  return value;
}

function rejectUnknownKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  prefix: string,
  problems: string[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      problems.push(`${prefix}: неизвестное поле "${key}" (разрешены: ${allowed.join(', ')})`);
    }
  }
}

/**
 * Validate a `path` field: a dot path or a list of segments, never empty.
 * @returns the value unchanged when it is valid, `null` when problems were added.
 */
function parsePath(value: unknown, prefix: string, problems: string[]): string | string[] | null {
  if (typeof value === 'string') {
    if (value.trim().length === 0) {
      problems.push(`${prefix}: поле "path" не должно быть пустым`);
      return null;
    }
    for (const segment of value.split('.')) {
      if (segment.length === 0) problems.push(`${prefix}: в "path" есть пустой сегмент: "${value}"`);
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0 || value.some((segment) => !isNonEmptyString(segment))) {
      problems.push(`${prefix}: "path" должен быть непустым массивом непустых строк`);
      return null;
    }
    return value as string[];
  }
  problems.push(`${prefix}: поле "path" должно быть строкой (dot path) или массивом сегментов`);
  return null;
}

function parseOp(raw: unknown, index: number, problems: string[]): WriteOp | null {
  const prefix = `ops[${String(index)}]`;
  if (!isRecord(raw)) {
    return null;
  }
  const name = raw['op'];
  if (typeof name !== 'string' || !(OP_NAMES as readonly string[]).includes(name)) {
    return null;
  }
  const opName = name as OpName;
  const before = problems.length;

  switch (opName) {
    case 'setPresetSkillDirs': {
      rejectUnknownKeys(raw, ['op', 'preset', 'dirs'], prefix, problems);
      const preset = nonEmptyString(raw['preset'], 'preset', problems, prefix);
      if (!Array.isArray(raw['dirs'])) {
        problems.push(`${prefix}: поле "dirs" должно быть массивом строк`);
      } else {
        raw['dirs'].forEach((dir, dirIndex) => {
          if (!isNonEmptyString(dir)) {
            problems.push(`${prefix}: dirs[${String(dirIndex)}] должно быть непустой строкой`);
          }
        });
      }
      if (preset !== null && !NAME_PATTERN.test(preset)) {
        problems.push(`${prefix}: некорректное имя пресета "${preset}"`);
      }
      if (problems.length > before) return null;
      return { op: opName, preset: preset as string, dirs: (raw['dirs'] as string[]).map((dir) => dir.trim()) };
    }
    case 'addPresetPluginRow': {
      rejectUnknownKeys(raw, ['op', 'preset', 'row', 'position'], prefix, problems);
      const preset = nonEmptyString(raw['preset'], 'preset', problems, prefix);
      const row = raw['row'];
      if (!isRecord(row)) {
        problems.push(`${prefix}: поле "row" должно быть объектом`);
      } else {
        if (!isNonEmptyString(row['id'])) problems.push(`${prefix}: row.id должен быть непустой строкой`);
        if (!isNonEmptyString(row['name'])) problems.push(`${prefix}: row.name должен быть непустой строкой`);
        if (row['config'] !== undefined && !isRecord(row['config'])) {
          problems.push(`${prefix}: row.config должен быть объектом`);
        }
      }
      const position = raw['position'];
      if (position !== undefined && (!Number.isInteger(position) || (position as number) < 0)) {
        problems.push(`${prefix}: position должен быть целым неотрицательным числом`);
      }
      if (preset !== null && !NAME_PATTERN.test(preset)) {
        problems.push(`${prefix}: некорректное имя пресета "${preset}"`);
      }
      if (problems.length > before) return null;
      return {
        op: opName,
        preset: preset as string,
        row: row as Record<string, unknown>,
        ...(position === undefined ? {} : { position: position as number }),
      };
    }
    case 'addTopLevelPluginRow': {
      rejectUnknownKeys(raw, ['op', 'row', 'position'], prefix, problems);
      const row = raw['row'];
      if (!isRecord(row)) {
        problems.push(`${prefix}: поле "row" должно быть объектом`);
      } else {
        if (!isNonEmptyString(row['id'])) problems.push(`${prefix}: row.id должен быть непустой строкой`);
        if (row['name'] !== undefined && !isNonEmptyString(row['name'])) {
          problems.push(`${prefix}: row.name должен быть непустой строкой, если задан`);
        }
        if (row['config'] !== undefined && !isRecord(row['config'])) {
          problems.push(`${prefix}: row.config должен быть объектом`);
        }
      }
      const position = raw['position'];
      if (position !== undefined && (!Number.isInteger(position) || (position as number) < 0)) {
        problems.push(`${prefix}: position должен быть целым неотрицательным числом`);
      }
      if (problems.length > before) return null;
      return {
        op: opName,
        row: row as Record<string, unknown>,
        ...(position === undefined ? {} : { position: position as number }),
      };
    }
    case 'setPresetRowConfigField': {
      rejectUnknownKeys(raw, ['op', 'preset', 'row', 'path', 'value'], prefix, problems);
      const preset = nonEmptyString(raw['preset'], 'preset', problems, prefix);
      const rowId = nonEmptyString(raw['row'], 'row', problems, prefix);
      const path = parsePath(raw['path'], prefix, problems);
      if (!Object.hasOwn(raw, 'value')) problems.push(`${prefix}: отсутствует поле "value"`);
      if (preset !== null && !NAME_PATTERN.test(preset)) {
        problems.push(`${prefix}: некорректное имя пресета "${preset}"`);
      }
      if (problems.length > before) return null;
      return {
        op: opName,
        preset: preset as string,
        row: rowId as string,
        path: path as string | string[],
        value: raw['value'],
      };
    }
    case 'setTopLevelRowConfigField': {
      rejectUnknownKeys(raw, ['op', 'row', 'path', 'value'], prefix, problems);
      const row = nonEmptyString(raw['row'], 'row', problems, prefix);
      const path = parsePath(raw['path'], prefix, problems);
      if (!Object.hasOwn(raw, 'value')) problems.push(`${prefix}: отсутствует поле "value"`);
      if (problems.length > before) return null;
      return { op: opName, row: row as string, path: path as string | string[], value: raw['value'] };
    }
    case 'removeConfigKey': {
      rejectUnknownKeys(raw, ['op', 'scope', 'preset', 'row', 'path'], prefix, problems);
      const scope = raw['scope'];
      if (scope !== 'preset' && scope !== 'top-level') {
        problems.push(`${prefix}: поле "scope" должно быть "preset" или "top-level"`);
      }
      const row = nonEmptyString(raw['row'], 'row', problems, prefix);
      const path = parsePath(raw['path'], prefix, problems);
      let preset: string | undefined;
      if (scope === 'preset') {
        const value = nonEmptyString(raw['preset'], 'preset', problems, prefix);
        if (value !== null) {
          if (!NAME_PATTERN.test(value)) {
            problems.push(`${prefix}: некорректное имя пресета "${value}"`);
          } else {
            preset = value;
          }
        }
      } else if (raw['preset'] !== undefined) {
        problems.push(`${prefix}: поле "preset" допустимо только при scope=preset`);
      }
      if (problems.length > before) return null;
      return {
        op: opName,
        scope: scope as 'preset' | 'top-level',
        row: row as string,
        path: path as string | string[],
        ...(preset === undefined ? {} : { preset }),
      };
    }
    case 'removePresetPluginRow': {
      rejectUnknownKeys(raw, ['op', 'preset', 'row'], prefix, problems);
      const preset = nonEmptyString(raw['preset'], 'preset', problems, prefix);
      const rowId = nonEmptyString(raw['row'], 'row', problems, prefix);
      if (preset !== null && !NAME_PATTERN.test(preset)) {
        problems.push(`${prefix}: некорректное имя пресета "${preset}"`);
      }
      if (problems.length > before) return null;
      return { op: opName, preset: preset as string, row: rowId as string };
    }
    case 'setSubagentAgentOption': {
      rejectUnknownKeys(raw, ['op', 'row', 'provider', 'model', 'reasoningEffort'], prefix, problems);
      const rowId = nonEmptyString(raw['row'], 'row', problems, prefix);
      const options: { provider?: string; model?: string; reasoningEffort?: string } = {};
      for (const key of ['provider', 'model', 'reasoningEffort'] as const) {
        const value = raw[key];
        if (value === undefined) continue;
        if (!isNonEmptyString(value)) {
          problems.push(`${prefix}: поле "${key}" должно быть непустой строкой, если задано`);
        } else {
          options[key] = value;
        }
      }
      if (options.provider === undefined && options.model === undefined && options.reasoningEffort === undefined) {
        problems.push(`${prefix}: нужен хотя бы один из provider, model, reasoningEffort`);
      }
      if (problems.length > before) return null;
      return { op: opName, row: rowId as string, ...options };
    }
  }
}

/** Validate a decoded JSON value and return typed operations. */
export function parseIntentValue(value: unknown): WriteOp[] {
  const problems: string[] = [];
  if (!isRecord(value)) throw new IntentError(['корень интента должен быть JSON-объектом']);
  rejectUnknownKeys(value, ['ops'], 'интент', problems);
  const ops = value['ops'];
  if (!Array.isArray(ops)) {
    problems.push('поле "ops" должно быть массивом операций');
    throw new IntentError(problems);
  }
  if (ops.length === 0) problems.push('"ops" пуст: нет ни одной операции');
  const parsed: WriteOp[] = [];
  ops.forEach((raw, index) => {
    const prefix = `ops[${String(index)}]`;
    if (!isRecord(raw)) {
      problems.push(`${prefix}: операция должна быть объектом`);
      return;
    }
    const name = raw['op'];
    if (typeof name !== 'string') {
      problems.push(`${prefix}: отсутствует строковое поле "op"`);
      return;
    }
    if (!(OP_NAMES as readonly string[]).includes(name)) {
      problems.push(`${prefix}: неизвестная операция "${name}" (разрешены: ${OP_NAMES.join(', ')})`);
      return;
    }
    const before = problems.length;
    const op = parseOp(raw, index, problems);
    if (op === null && problems.length === before) problems.push(`${prefix}: операция "${name}" некорректна`);
    if (op !== null) parsed.push(op);
  });
  if (problems.length > 0) throw new IntentError(problems);
  return parsed;
}

/** Read and validate an intent file. */
export function loadIntent(filePath: string): WriteOp[] {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    throw new IntentError([`не удалось прочитать файл интента: ${filePath}`]);
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new IntentError([`файл интента не является корректным JSON: ${message}`]);
  }
  return parseIntentValue(value);
}

/** Supported operation names, exported for help text and tests. */
export const INTENT_OPS = OP_NAMES;
