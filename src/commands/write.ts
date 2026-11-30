/**
 * `plan`, `apply`, `diff`, `rollback` — the write-layer commands.
 *
 * Guarantees (docs/v0-plan.md, package B):
 *   - nothing is written without an explicit, existing profile *copy*;
 *   - the live profile is refused unless `--i-know` is passed;
 *   - `plan` writes nothing at all and prints both diffs (file + composed tree);
 *   - `apply` runs the validation gate first: on any failure the exit code is 2
 *     and the file is byte-identical to what it was;
 *   - writes are atomic (temp + fsync + rename), with a rotated backup;
 *   - `rollback` restores a backup byte for byte and verifies sha256.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { composeProfile, type ComposeResult, type EngineRun } from '../lib/compose.ts';
import { unifiedDiff } from '../lib/diff.ts';
import { loadIntent, IntentError } from '../lib/intent.ts';
import { applyOps, type OpOutcome, type WriteOp } from '../lib/ops.ts';
import { type Env } from '../lib/paths.ts';
import { resolveWriteTarget, TargetError } from '../lib/target.ts';
import { formatTreeDiff, summarizeTree } from '../lib/tree-diff.ts';
import { validatePatch, type ValidationResult } from '../lib/validate.ts';
import {
  listBackups,
  restoreBackup,
  commitPatch,
  sha256File,
  WriteError,
} from '../lib/write.ts';

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

export type WriteCommandOptions = {
  profile: string;
  targetCopy: string | null;
  intent?: string | null;
  iKnow?: boolean;
  last?: boolean;
  to?: string | null;
  format?: 'table' | 'json';
  env?: Env;
  now?: () => Date;
  /** Test seams. */
  enginePath?: string | null;
  runEngine?: EngineRun;
  tmpDir?: string;
  timeoutMs?: number;
  /** Test seam for the atomic write (simulate a crash before rename). */
  rename?: (from: string, to: string) => void;
};

function writeOut(text: string): void {
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

function writeErr(text: string): void {
  process.stderr.write(text.endsWith('\n') ? text : `${text}\n`);
}

function exitFor(error: unknown): number {
  if (
    error instanceof IntentError ||
    error instanceof TargetError ||
    (error instanceof Error && (error.name === 'OpError' || error.name === 'YamlError'))
  ) {
    return EXIT_USAGE;
  }
  if (error instanceof WriteError) return EXIT_ERROR;
  if (error instanceof Error && error.name === 'PathError') return EXIT_ERROR;
  return EXIT_ERROR;
}

function reportError(error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);
  writeErr(`error: ${message}`);
  return exitFor(error);
}

function readIntent(options: WriteCommandOptions): WriteOp[] {
  if (options.intent === null || options.intent === undefined || options.intent.trim().length === 0) {
    throw new IntentError(['не задан --intent <file.json>']);
  }
  return loadIntent(options.intent);
}

function composePair(
  options: WriteCommandOptions,
  dir: string,
  beforeText: string,
  afterText: string,
): { before: ComposeResult; after: ComposeResult } {
  const base = {
    profile: options.profile,
    profileDir: dir,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.enginePath === undefined ? {} : { enginePath: options.enginePath }),
    ...(options.runEngine === undefined ? {} : { runEngine: options.runEngine }),
    ...(options.tmpDir === undefined ? {} : { tmpDir: options.tmpDir }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  };
  const before = composeProfile({ ...base, patchText: beforeText });
  const after = composeProfile({ ...base, patchText: afterText });
  return { before, after };
}

function treeDiffText(
  options: WriteCommandOptions,
  dir: string,
  beforeText: string,
  afterText: string,
): { text: string; source: string; beforeRows: number | null; afterRows: number | null } {
  const { before, after } = composePair(options, dir, beforeText, afterText);
  const summaryBefore = summarizeTree(before.tree);
  const summaryAfter = summarizeTree(after.tree);
  return {
    text: formatTreeDiff(summaryBefore, summaryAfter, {
      fromLabel: `before (${before.source})`,
      toLabel: `after (${after.source})`,
    }),
    source: after.source,
    beforeRows: before.tree.length,
    afterRows: after.tree.length,
  };
}

function renderOpsTable(outcomes: OpOutcome[]): string {
  const rows = outcomes.map((outcome) => [outcome.status, outcome.op, outcome.target]);
  const header = ['STATUS', 'OP', 'TARGET'];
  const widths = header.map((cell, index) => Math.max(cell.length, ...rows.map((row) => row[index].length)));
  const pad = (value: string, width: number): string => value + ' '.repeat(Math.max(0, width - value.length));
  return [header, ...rows].map((row) => row.map((cell, index) => pad(cell, widths[index])).join('  ')).join('\n');
}

function gateLines(gate: ValidationResult): string[] {
  const lines = [
    `gate.dumpConfig        ${gate.gate.dumpConfig}`,
    `gate.dumpConfigSchema  ${gate.gate.dumpConfigSchema}`,
    `gate.treeRows          ${gate.gate.treeRows === null ? '—' : String(gate.gate.treeRows)}`,
  ];
  if (gate.baseline.schemaErrors > 0) {
    lines.push(`gate.baselineSchemaErrors ${String(gate.baseline.schemaErrors)} (пре-существующие, не блокируют)`);
  }
  for (const note of gate.diagnostics) lines.push(`gate.note              ${note}`);
  return lines;
}

function printGateFailure(gate: ValidationResult): void {
  for (const note of gate.diagnostics) writeErr(`note: ${note}`);
  for (const error of gate.errors) writeErr(`gate: ${error}`);
}

/** `plan`: show both diffs, write nothing. */
export function runPlan(options: WriteCommandOptions): number {
  try {
    const target = resolveWriteTarget({
      profile: options.profile,
      ...(options.env === undefined ? {} : { env: options.env }),
      targetCopy: options.targetCopy,
      iKnow: options.iKnow === true,
    });
    const beforeText = fs.readFileSync(target.patchPath, 'utf8');
    const ops = readIntent(options);
    const result = applyOps(beforeText, ops, { label: target.patchPath });
    if (!result.ok) {
      for (const outcome of result.outcomes) {
        if (outcome.status === 'error') writeErr(`error: ${outcome.op} (${outcome.target}): ${outcome.message ?? 'ошибка'}`);
      }
      return EXIT_USAGE;
    }

    const fileDiff = unifiedDiff(beforeText, result.text, {
      fromFile: `${target.patchPath} (current)`,
      toFile: `${target.patchPath} (planned)`,
    });
    const tree = treeDiffText(options, target.dir, beforeText, result.text);

    if (options.format === 'json') {
      writeOut(
        JSON.stringify(
          {
            applied: false,
            ops: result.outcomes,
            fileDiff: fileDiff === '' ? null : fileDiff,
            treeDiff: tree.text === '' ? null : tree.text,
            treeSource: tree.source,
            sha256Before: sha256File(target.patchPath),
            sha256After: sha256File(target.patchPath),
          },
          null,
          2,
        ),
      );
      return EXIT_OK;
    }

    writeOut(`profile      ${options.profile}`);
    writeOut(`target       ${target.patchPath}${target.live ? ' (LIVE, --i-know)' : ' (копия)'}`);
    writeOut(`plan         ничего не записано`);
    writeOut('');
    writeOut('ops');
    writeOut(renderOpsTable(result.outcomes));
    writeOut('');
    writeOut('file diff');
    writeOut(fileDiff === '' ? '(нет изменений: файл уже в этом состоянии)' : fileDiff);
    writeOut('tree diff');
    writeOut(tree.text === '' ? '(собранное дерево не меняется)' : tree.text);
    return EXIT_OK;
  } catch (error) {
    return reportError(error);
  }
}

/** `apply`: plan + gate + atomic write + backup. */
export function runApply(options: WriteCommandOptions): number {
  try {
    const target = resolveWriteTarget({
      profile: options.profile,
      ...(options.env === undefined ? {} : { env: options.env }),
      targetCopy: options.targetCopy,
      iKnow: options.iKnow === true,
    });
    const beforeText = fs.readFileSync(target.patchPath, 'utf8');
    const ops = readIntent(options);
    const result = applyOps(beforeText, ops, { label: target.patchPath });
    if (!result.ok) {
      for (const outcome of result.outcomes) {
        if (outcome.status === 'error') writeErr(`error: ${outcome.op} (${outcome.target}): ${outcome.message ?? 'ошибка'}`);
      }
      return EXIT_USAGE;
    }

    const changed = result.text !== beforeText;
    const fileDiff = unifiedDiff(beforeText, result.text, {
      fromFile: `${target.patchPath} (current)`,
      toFile: `${target.patchPath} (new)`,
    });

    const validation = validatePatch({
      profile: options.profile,
      profileDir: target.dir,
      patchText: result.text,
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.enginePath === undefined ? {} : { enginePath: options.enginePath }),
      ...(options.runEngine === undefined ? {} : { runEngine: options.runEngine }),
      ...(options.tmpDir === undefined ? {} : { tmpDir: options.tmpDir }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    });

    if (!validation.ok) {
      printGateFailure(validation);
      writeErr('error: гейт валидации не пройден: файл не изменён, дифф не применён');
      const after = sha256File(target.patchPath);
      if (after !== target.sha256) {
        writeErr(`error: ВНИМАНИЕ: sha256 целевого патча изменился (${String(target.sha256)} → ${String(after)})`);
        return EXIT_ERROR;
      }
      return EXIT_USAGE;
    }

    let backup: string | null = null;
    let sha256After = target.sha256;
    if (changed) {
      const commit = commitPatch(target.patchPath, result.text, {
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.rename === undefined ? {} : { rename: options.rename }),
      });
      backup = commit.backup;
      sha256After = commit.sha256After;
    } else {
      // Idempotent run: the gate still had to prove the current file is valid.
      sha256After = sha256File(target.patchPath);
    }

    const tree = changed
      ? treeDiffText(options, target.dir, beforeText, result.text)
      : { text: '', source: validation.engine === null ? 'unknown' : 'unchanged', beforeRows: null, afterRows: validation.gate.treeRows };

    if (options.format === 'json') {
      writeOut(
        JSON.stringify(
          {
            applied: changed,
            ops: result.outcomes,
            gate: {
              dumpConfig: validation.gate.dumpConfig,
              dumpConfigSchema: validation.gate.dumpConfigSchema,
              treeRows: validation.gate.treeRows,
            },
            backup,
            sha256Before: target.sha256,
            sha256After,
            profile: options.profile,
            target: target.patchPath,
            treeSource: tree.source,
            fileDiff: fileDiff === '' ? null : fileDiff,
            treeDiff: tree.text === '' ? null : tree.text,
          },
          null,
          2,
        ),
      );
      return EXIT_OK;
    }

    writeOut(`profile      ${options.profile}`);
    writeOut(`target       ${target.patchPath}${target.live ? ' (LIVE, --i-know)' : ' (копия)'}`);
    writeOut('');
    writeOut('ops');
    writeOut(renderOpsTable(result.outcomes));
    writeOut('');
    writeOut('file diff');
    writeOut(fileDiff === '' ? '(нет изменений: файл уже в этом состоянии)' : fileDiff);
    writeOut('');
    writeOut('gate');
    for (const line of gateLines(validation)) writeOut(line);
    writeOut('');
    writeOut(`applied      ${changed ? 'yes' : 'no (идемпотентный повтор)'}`);
    writeOut(`backup       ${backup ?? '—'}`);
    writeOut(`sha256Before ${target.sha256 ?? '—'}`);
    writeOut(`sha256After  ${sha256After ?? '—'}`);
    if (tree.text !== '') {
      writeOut('');
      writeOut('tree diff');
      writeOut(tree.text);
    }
    return EXIT_OK;
  } catch (error) {
    return reportError(error);
  }
}

function lastBackup(targetPath: string): string | null {
  return listBackups(targetPath)[0] ?? null;
}

/** `diff`: compare the current file with its newest backup. */
export function runDiff(options: WriteCommandOptions): number {
  try {
    const target = resolveWriteTarget({
      profile: options.profile,
      ...(options.env === undefined ? {} : { env: options.env }),
      targetCopy: options.targetCopy,
      iKnow: true,
    });
    const backup = lastBackup(target.patchPath);
    if (backup === null) {
      writeErr(`error: бэкапов нет: ${path.join(path.dirname(target.patchPath), 'backups')}`);
      return EXIT_USAGE;
    }
    const current = fs.readFileSync(target.patchPath, 'utf8');
    const previous = fs.readFileSync(backup, 'utf8');
    const diff = unifiedDiff(previous, current, {
      fromFile: backup,
      toFile: target.patchPath,
    });
    if (options.format === 'json') {
      writeOut(
        JSON.stringify(
          {
            target: target.patchPath,
            backup,
            changed: diff !== '',
            fileDiff: diff === '' ? null : diff,
            sha256Backup: sha256File(backup),
            sha256Current: sha256File(target.patchPath),
          },
          null,
          2,
        ),
      );
      return EXIT_OK;
    }
    writeOut(`target  ${target.patchPath}`);
    writeOut(`backup  ${backup}`);
    writeOut('');
    writeOut(diff === '' ? '(изменений с последнего бэкапа нет)' : diff);
    return EXIT_OK;
  } catch (error) {
    return reportError(error);
  }
}

/** `rollback`: restore the newest backup or an explicit file, byte for byte. */
export function runRollback(options: WriteCommandOptions): number {
  try {
    const target = resolveWriteTarget({
      profile: options.profile,
      ...(options.env === undefined ? {} : { env: options.env }),
      targetCopy: options.targetCopy,
      iKnow: options.iKnow === true,
    });
    if (options.last === true && options.to !== null && options.to !== undefined) {
      throw new TargetError('BACKUP_CHOICE', 'выберите одно: --last или --to <file>');
    }
    const backup =
      options.to !== null && options.to !== undefined
        ? path.resolve(options.to)
        : lastBackup(target.patchPath);
    if (backup === null) {
      throw new TargetError('BACKUP_MISSING', 'бэкапов нет: откатывать нечего');
    }
    const result = restoreBackup(target.patchPath, backup, {
      ...(options.rename === undefined ? {} : { rename: options.rename }),
    });

    if (options.format === 'json') {
      writeOut(JSON.stringify({ restored: true, ...result, target: target.patchPath }, null, 2));
      return EXIT_OK;
    }
    writeOut(`target       ${target.patchPath}`);
    writeOut(`backup       ${result.backup}`);
    writeOut(`sha256Before ${result.sha256Before ?? '—'}`);
    writeOut(`sha256After  ${result.sha256After}`);
    writeOut('restored     yes (sha256 файла совпадает с бэкапом)');
    return EXIT_OK;
  } catch (error) {
    return reportError(error);
  }
}
