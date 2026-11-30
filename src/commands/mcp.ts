/**
 * `mcp set` — open or close the MCP surface of one preset (docs/controls.md).
 *
 * Plan by default, write only with `--apply`, and the write is the usual chain:
 * gate (`--dump-config` on a mirror of the target) → atomic commit with a rotated
 * backup → sha256 before/after. The plan is a pure function of the patch text, so
 * a repeat run prints "без изменений" and writes nothing.
 */

import fs from 'node:fs';
import process from 'node:process';

import { planDiff, planReport } from '../lib/plan-report.ts';
import { isMcpState, planMcpAccess, compareOtherPresets, type McpPlan, type McpState } from '../lib/mcp-policy.ts';
import { applyOps, type OpOutcome } from '../lib/ops.ts';
import { type Env } from '../lib/paths.ts';
import { resolveReadTarget, resolveWriteTarget, TargetError } from '../lib/target.ts';
import { validatePatch, type ValidationResult } from '../lib/validate.ts';
import { commitPatch, sha256File } from '../lib/write.ts';
import type { EngineRun } from '../lib/compose.ts';

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

export type McpSetOptions = {
  profile: string;
  preset: string | null;
  /** `hidden` | `available`; anything else is a usage error. */
  state: string | null;
  targetCopy: string | null;
  iKnow?: boolean;
  apply?: boolean;
  format?: 'table' | 'json';
  env?: Env;
  /* Test seams, same shape as the write-layer commands. */
  enginePath?: string | null;
  runEngine?: EngineRun;
  tmpDir?: string;
  timeoutMs?: number;
  now?: () => Date;
  rename?: (from: string, to: string) => void;
};

function writeOut(text: string): void {
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

function writeErr(text: string): void {
  process.stderr.write(text.endsWith('\n') ? text : `${text}\n`);
}

function isUsageError(error: unknown): boolean {
  if (error instanceof TargetError) return true;
  if (error instanceof Error) {
    return ['McpControlError', 'OpError', 'YamlError', 'PathError'].includes(error.name);
  }
  return false;
}

function reportError(error: unknown): number {
  writeErr(`error: ${error instanceof Error ? error.message : String(error)}`);
  return isUsageError(error) ? EXIT_USAGE : EXIT_ERROR;
}

function renderOutcomes(outcomes: OpOutcome[]): string {
  return outcomes.map((outcome) => `${outcome.status}  ${outcome.op}  ${outcome.target}`).join('\n');
}

function denyText(list: string[] | null): string {
  if (list === null) return '(политики нет: MCP доступен)';
  if (list.length === 0) return '[] (пустой список)';
  return JSON.stringify(list);
}

function printPlan(
  plan: McpPlan,
  others: { preset: string; same: boolean }[],
  diff: string,
  outcomes: OpOutcome[],
): void {
  writeOut(`preset       ${plan.preset}`);
  writeOut(`state        ${plan.state}`);
  writeOut(`row          tool-visibility (верхний уровень)`);
  writeOut(`deny before  ${denyText(plan.denyBefore)}`);
  writeOut(`deny after   ${denyText(plan.denyAfter)}`);
  const broken = others.filter((entry) => !entry.same);
  writeOut(
    broken.length === 0
      ? `others       не меняются: ${others.map((entry) => entry.preset).join(', ') || '—'}`
      : `others       ИЗМЕНЯЮТСЯ: ${broken.map((entry) => entry.preset).join(', ')}`,
  );
  for (const note of plan.notes) writeOut(`note         ${note}`);
  writeOut('');
  writeOut('ops');
  writeOut(outcomes.length === 0 ? 'unchanged  (писать нечего: политика уже в нужном состоянии)' : renderOutcomes(outcomes));
  writeOut('');
  writeOut('file diff');
  writeOut(diff === '' ? '(нет изменений: файл уже в этом состоянии)' : diff);
}

/**
 * One line per real consequence of the plan, for the panel's change list.
 * @param plan - the MCP plan.
 * @returns change entries; empty when the plan changes nothing.
 */
export function mcpChanges(plan: McpPlan): { kind: 'patch'; summary: string }[] {
  if (!plan.changed) return [];
  if (plan.state === 'hidden') {
    return [
      {
        kind: 'patch',
        summary:
          plan.denyBefore === null
            ? 'появится политика пресета: deny: ["$mcp"]'
            : `deny дополнится $mcp (было: ${plan.denyBefore.join(', ')})`,
      },
    ];
  }
  return [{ kind: 'patch', summary: 'ключ policies.<preset> удаляется целиком, строка tool-visibility остаётся' }];
}

/** `mcp set --preset <id> --state hidden|available [--apply]`. */
export function runMcpSet(options: McpSetOptions): number {
  const format = options.format ?? 'table';
  const apply = options.apply === true;
  try {
    const preset = (options.preset ?? '').trim();
    if (preset.length === 0) {
      throw new TargetError('PRESET_REQUIRED', 'нужен --preset <id>');
    }
    const rawState = options.state;
    if (rawState === null || rawState === undefined || !isMcpState(rawState)) {
      throw new TargetError('STATE_REQUIRED', 'нужен --state hidden|available');
    }
    const state: McpState = rawState;

    // A plan only reads: without --apply it may look at the live profile, which
    // is exactly what the panel needs. The write path keeps the copy-only guard.
    const target = apply
      ? resolveWriteTarget({
          profile: options.profile,
          ...(options.env === undefined ? {} : { env: options.env }),
          targetCopy: options.targetCopy,
          iKnow: options.iKnow === true,
        })
      : resolveReadTarget({
          profile: options.profile,
          ...(options.env === undefined ? {} : { env: options.env }),
          targetCopy: options.targetCopy,
        });
    const beforeText = fs.readFileSync(target.patchPath, 'utf8');
    const plan = planMcpAccess(beforeText, preset, state);

    const applied = applyOps(beforeText, plan.ops, { label: target.patchPath });
    if (!applied.ok) {
      for (const outcome of applied.outcomes) {
        if (outcome.status === 'error') {
          writeErr(`error: ${outcome.op} (${outcome.target}): ${outcome.message ?? 'ошибка'}`);
        }
      }
      return EXIT_USAGE;
    }

    const others = compareOtherPresets(beforeText, applied.text, preset);
    const broken = others.filter((entry) => !entry.same);
    if (broken.length > 0) {
      writeErr(
        `error: правка задела политики других пресетов: ${broken.map((entry) => entry.preset).join(', ')}; ` +
          'файл не изменён',
      );
      return EXIT_USAGE;
    }

    const changed = applied.text !== beforeText;
    const diff = planDiff(beforeText, applied.text, target.patchPath);

    if (!apply) {
      if (format === 'json') {
        const report = planReport({
          command: 'mcp set',
          profile: options.profile,
          patchPath: target.patchPath,
          live: target.live,
          target: {
            preset,
            action: state === 'hidden' ? 'mcp-hidden' : 'mcp-available',
            state,
            row: { id: 'tool-visibility', scope: 'top-level' },
            denyBefore: plan.denyBefore,
            denyAfter: plan.denyAfter,
            others,
          },
          changes: mcpChanges(plan),
          diff,
          notes: plan.notes,
          warnings: plan.warnings,
          ops: applied.outcomes,
          changed,
          sha256Before: target.sha256,
          sha256After: sha256File(target.patchPath),
        });
        writeOut(JSON.stringify(report, null, 2));
        return EXIT_OK;
      }
      writeOut(`profile      ${options.profile}`);
      writeOut(`target       ${target.patchPath}${target.live ? ' (LIVE, --i-know)' : ' (копия)'}`);
      writeOut(`mode         plan (ничего не записано; запись только с --apply)`);
      printPlan(plan, others, diff, applied.outcomes);
      return EXIT_OK;
    }

    const validation: ValidationResult = validatePatch({
      profile: options.profile,
      profileDir: target.dir,
      patchText: applied.text,
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.enginePath === undefined ? {} : { enginePath: options.enginePath }),
      ...(options.runEngine === undefined ? {} : { runEngine: options.runEngine }),
      ...(options.tmpDir === undefined ? {} : { tmpDir: options.tmpDir }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    });
    if (!validation.ok) {
      for (const note of validation.diagnostics) writeErr(`note: ${note}`);
      for (const error of validation.errors) writeErr(`gate: ${error}`);
      writeErr('error: гейт валидации не пройден: файл не изменён');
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
      const commit = commitPatch(target.patchPath, applied.text, {
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.rename === undefined ? {} : { rename: options.rename }),
      });
      backup = commit.backup;
      sha256After = commit.sha256After;
    } else {
      sha256After = sha256File(target.patchPath);
    }

    if (format === 'json') {
      writeOut(
        JSON.stringify(
          {
            meta: { readOnly: false, command: 'mcp set', dryRun: false },
            command: 'mcp set',
            readOnly: false,
            applied: changed,
            changed,
            profile: options.profile,
            target: target.patchPath,
            live: target.live,
            preset,
            state,
            row: { id: 'tool-visibility', scope: 'top-level' },
            denyBefore: plan.denyBefore,
            denyAfter: plan.denyAfter,
            others,
            gate: {
              dumpConfig: validation.gate.dumpConfig,
              dumpConfigSchema: validation.gate.dumpConfigSchema,
              treeRows: validation.gate.treeRows,
            },
            ops: applied.outcomes,
            backup,
            sha256Before: target.sha256,
            sha256After,
            diff: diff === '' ? null : diff,
            fileDiff: diff === '' ? null : diff,
            notes: plan.notes,
            warnings: plan.warnings,
          },
          null,
          2,
        ),
      );
      return EXIT_OK;
    }

    writeOut(`profile      ${options.profile}`);
    writeOut(`target       ${target.patchPath}${target.live ? ' (LIVE, --i-know)' : ' (копия)'}`);
    writeOut(`mode         apply`);
    printPlan(plan, others, diff, applied.outcomes);
    writeOut('');
    writeOut(`applied      ${changed ? 'yes' : 'no (идемпотентный повтор)'}`);
    writeOut(`gate         dumpConfig=${validation.gate.dumpConfig} dumpConfigSchema=${validation.gate.dumpConfigSchema}`);
    writeOut(`backup       ${backup ?? '—'}`);
    writeOut(`sha256Before ${target.sha256 ?? '—'}`);
    writeOut(`sha256After  ${sha256After ?? '—'}`);
    return EXIT_OK;
  } catch (error) {
    return reportError(error);
  }
}
