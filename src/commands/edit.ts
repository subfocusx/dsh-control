/**
 * `edit` — one batch of changes to one preset, applied as a whole.
 *
 * The editor in the panel is a grid of switches, so the CLI underneath it must
 * not be a sequence of single-purpose commands: a person turning MCP off and two
 * skills on expects *one* plan, *one* diff, *one* backup and *one* undo. This
 * command composes the already-tested plans of the write layer:
 *
 *   - MCP: `--mcp on|off` rewrites the preset's `deny` as a whole;
 *     `--server <name>=on|off` adds or removes that server's pattern
 *     (`mcp__<server>__*`), which the plugin matches against tool names, so a
 *     single server can stay masked while the rest is open;
 *   - skills: `--skill <name>=on|off` lifts or writes the mask stub, and making a
 *     skill reachable appends its pool directory to `customSkillDirs`;
 *   - everything lands in one patch edit plus a list of file steps, and a repeat
 *     with the same values reports `idempotent: true` with an empty diff.
 *
 * Plan by default; `--apply` adds the usual chain — gate, atomic commit with a
 * rotated backup, sha256 before/after, and an undo manifest that also names the
 * files and directories the change created or removed.
 *
 * @module dsh-control/commands/edit
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { planDiff, planReport } from '../lib/plan-report.ts';
import { readMcpPolicy, type McpPolicyFacts } from '../lib/mcp-policy.ts';
import { applyOps, type WriteOp, type OpOutcome } from '../lib/ops.ts';
import { type Env } from '../lib/paths.ts';
import { resolveReadTarget, resolveWriteTarget, TargetError } from '../lib/target.ts';
import { validatePatch, type ValidationResult } from '../lib/validate.ts';
import { commitPatch, sha256, sha256File } from '../lib/write.ts';
import {
  maskDirFor,
  maskStubPath,
  renderMaskStub,
  resolvePoolDir,
  readPresetSkillState,
} from '../lib/skill-mask.ts';
import { isMaskDir, runFileSteps, type FileRun, type FileStep } from '../lib/skill-controls.ts';
import { parseCordisYaml } from '../lib/yaml.ts';
import { collectSkillUniverse } from '../lib/skill-catalog.ts';
import { writeManifest } from '../lib/undo.ts';
import type { EngineRun } from '../lib/compose.ts';

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

/** One switch the editor turned. */
export type EditToggle = { name: string; value: boolean };

export type EditOptions = {
  profile: string;
  preset: string | null;
  /** `on` | `off` | `null` (leave MCP alone). */
  mcp: string | null;
  servers: EditToggle[];
  skills: EditToggle[];
  targetCopy: string | null;
  iKnow?: boolean;
  apply?: boolean;
  format?: 'table' | 'json';
  env?: Env;
  enginePath?: string | null;
  runEngine?: EngineRun;
  tmpDir?: string;
  timeoutMs?: number;
  /** Attempts per engine call inside the gate (transient failures are retried). */
  attempts?: number;
  pauseMs?: number;
  budgetMs?: number;
  now?: () => Date;
  rename?: (from: string, to: string) => void;
};

/** State of one switch before and after the edit. */
export type SwitchLine = { name: string; before: boolean; after: boolean };

export type EditPlan = {
  preset: string;
  mcp: {
    /** `hidden` when the whole MCP surface is denied, `available` otherwise. */
    before: 'hidden' | 'available';
    after: 'hidden' | 'available';
    denyBefore: string[] | null;
    denyAfter: string[] | null;
  };
  servers: SwitchLine[];
  skills: SwitchLine[];
  /** Patch text after every op was applied, for the diff. */
  text: string;
  outcomes: OpOutcome[];
  steps: FileStep[];
  changes: { kind: 'patch' | 'file' | 'dir'; summary: string }[];
  /** Files this plan deletes, with their text, so undo can put them back. */
  removals: { dir: string; file: string; content: string }[];
  notes: string[];
  warnings: string[];
  changed: boolean;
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
    return ['McpControlError', 'OpError', 'YamlError', 'PathError', 'SkillControlError'].includes(error.name);
  }
  return false;
}

/** `on`/`off` (and the usual synonyms) as a boolean. */
export function parseToggle(raw: string): boolean | null {
  const value = raw.trim().toLowerCase();
  if (['on', 'true', '1', 'yes', 'вкл', 'да'].includes(value)) return true;
  if (['off', 'false', '0', 'no', 'выкл', 'нет'].includes(value)) return false;
  return null;
}

/**
 * Parse `--server name=on` and the two-token `--server name on` form.
 * @param argv - arguments after the flag, in order.
 * @param index - index of the first argument after the flag.
 * @returns the toggle and how many tokens were consumed.
 */
export function parseToggleArgs(argv: string[], index: number): { toggle: EditToggle; consumed: number } | { error: string } {
  const name = (argv[index] ?? '').trim();
  if (name.length === 0) return { error: 'нужно имя: --server <name>=on|off' };
  const equal = name.indexOf('=');
  if (equal > 0) {
    const value = parseToggle(name.slice(equal + 1));
    if (value === null) return { error: `непонятное значение "${name.slice(equal + 1)}": нужно on|off` };
    return { toggle: { name: name.slice(0, equal), value }, consumed: 1 };
  }
  const value = parseToggle(argv[index + 1] ?? '');
  if (value === null) return { error: `непонятное значение "${argv[index + 1] ?? ''}": нужно on|off` };
  return { toggle: { name, value }, consumed: 2 };
}

/** Whole-surface pattern the plugin expands; a policy carries these as written. */
const WHOLE_MCP = ['$mcp', 'mcp__*'];

/** The pattern that masks exactly one server. */
export function serverPattern(server: string): string {
  return `mcp__${server}__*`;
}

/**
 * Compute the new `deny` list of a preset.
 *
 * `off` writes the whole-surface alias and drops the per-server patterns it
 * already covers; `on` removes every whole-surface spelling and then applies the
 * per-server switches. An empty result deletes the key instead of writing `[]`.
 * @param current - the `deny` list as it is now (`null` when the preset has no policy).
 * @param options - the switches.
 * @returns the new list, or `null` to remove the key.
 */
export function nextDeny(
  current: string[] | null,
  options: { mcp: boolean | null; servers: EditToggle[] },
): string[] | null {
  const base = current === null ? [] : [...current];
  const isWhole = (pattern: string): boolean => WHOLE_MCP.includes(pattern);
  const wasWhole = base.some(isWhole);
  if (options.mcp === false) return ['$mcp'];
  // MCP untouched: the list survives as written. A server switch on top of a
  // whole-surface mask changes nothing, so it is not written either.
  if (options.mcp === null && wasWhole) return base.length === 0 ? null : base;
  let list = base.filter((pattern) => !isWhole(pattern));
  for (const server of options.servers) {
    const pattern = serverPattern(server.name);
    const present = list.includes(pattern);
    if (!server.value && !present) list.push(pattern);
    if (server.value && present) list = list.filter((entry) => entry !== pattern);
  }
  return list.length === 0 ? null : list;
}

/** One op that writes the whole deny list (or removes the key). */
function denyOps(preset: string, next: string[] | null): WriteOp[] {
  if (next === null) {
    return [{ op: 'removeConfigKey', scope: 'top-level', row: 'tool-visibility', path: ['policies', preset] }];
  }
  return [{ op: 'setTopLevelRowConfigField', row: 'tool-visibility', path: ['policies', preset, 'deny'], value: next }];
}

/** Whether a deny list closes the whole MCP surface (`$mcp` or `mcp__*`). */
function deniesWholeMcp(deny: string[] | null): boolean {
  return deny !== null && deny.some((pattern) => WHOLE_MCP.includes(pattern));
}

/** Everything the preset's pools make reachable, as absolute directories. */
function presetDirs(patchText: string, preset: string, profileDir: string, env: Env): string[] {
  const state = readPresetSkillState(patchText, preset);
  return state.dirs.map((dir) => resolvePoolDir(dir, { profileDir, env }));
}

/**
 * Build one plan out of every switch.
 * @param options - the request, resolved against a target.
 * @returns the plan and the text it produces.
 */
export function buildEditPlan(options: {
  patchText: string;
  preset: string;
  mcp: boolean | null;
  servers: EditToggle[];
  skills: EditToggle[];
  profileDir: string;
  env: Env;
}): EditPlan {
  const notes: string[] = [];
  const warnings: string[] = [];
  const changes: EditPlan['changes'] = [];
  const steps: FileStep[] = [];
  const removals: EditPlan['removals'] = [];
  const outcomes: OpOutcome[] = [];
  let text = options.patchText;

  const facts: McpPolicyFacts = readMcpPolicy(text, options.preset);
  const denyBefore = facts.entry === null ? null : [...facts.entry.deny];
  const mcpBefore = deniesWholeMcp(denyBefore);
  const mcpSwitch = options.mcp === null ? mcpBefore : options.mcp;
  const next = nextDeny(denyBefore, { mcp: options.mcp, servers: options.servers });
  const denyChanged = JSON.stringify(next) !== JSON.stringify(denyBefore);
  if (denyChanged) {
    const applied = applyOps(text, denyOps(options.preset, next), { label: 'edit' });
    if (!applied.ok) {
      const failed = applied.outcomes.find((outcome) => outcome.status === 'error');
      throw new TargetError('OP_FAILED', `${failed?.op ?? 'op'}: ${failed?.message ?? 'не применено'}`);
    }
    text = applied.text;
    outcomes.push(...applied.outcomes);
    changes.push({
      kind: 'patch',
      summary:
        next === null
          ? 'политика пресета снимется: ключ policies.<preset> удаляется'
          : `deny станет: ${JSON.stringify(next)}`,
    });
  }

  /** Whether one server's tools reach the model under a given deny list. */
  const serverOn = (deny: string[] | null, name: string): boolean =>
    deny === null || (!deniesWholeMcp(deny) && !deny.includes(serverPattern(name)));
  const serverLines: SwitchLine[] = [];
  void mcpSwitch;

  const maskRoot = maskDirFor(options.profileDir, options.preset);
  const dirs = presetDirs(text, options.preset, options.profileDir, options.env);
  const universe = collectSkillUniverse(options.env);
  const skillLines: SwitchLine[] = [];
  for (const skill of options.skills) {
    const stub = maskStubPath(options.profileDir, options.preset, skill.name);
    const maskedBefore = fs.existsSync(stub);
    if (!skill.value) {
      if (!maskedBefore) {
        steps.push({ kind: 'mkdir', path: path.dirname(stub) });
        steps.push({ kind: 'write', path: stub, content: renderMaskStub(skill.name) });
        changes.push({ kind: 'file', summary: `заглушка маски: ${stub}` });
      }
      skillLines.push({ name: skill.name, before: !maskedBefore, after: false });
      continue;
    }
    // Turning a skill on: lift the mask, and make it reachable when it only
    // lives in another preset's pool.
    if (maskedBefore) {
      // Undo needs the text: a mask stub is a real file, and "removed" without
      // contents cannot be put back.
      let text = '';
      try {
        text = fs.readFileSync(stub, 'utf8');
      } catch {
        text = '';
      }
      removals.push({ dir: path.dirname(stub), file: stub, content: text });
      steps.push({ kind: 'remove', path: stub, recursive: true, content: [{ path: stub, content: text }] });
      changes.push({ kind: 'file', summary: `удаляется заглушка маски: ${stub}` });
      // A mask directory that holds nothing but the stub is left empty and would
      // stay behind as debris; drop it together with the stub.
      const dir = path.dirname(stub);
      try {
        if (fs.readdirSync(dir).length === 1) {
          steps.push({ kind: 'remove', path: dir, recursive: true, content: [] });
          changes.push({ kind: 'dir', summary: `удаляется пустой каталог маски: ${dir}` });
        }
      } catch {
        // The directory is already gone or unreadable: the stub step is enough.
      }
    }
    // "Reachable" must mean "in a real pool", not "as a stub in the mask
    // directory": a masked skill exists there by definition, and counting it
    // would make the mask look like a pool.
    const maskAbs = path.resolve(maskRoot);
    const reachable = dirs.some((dir) => {
      if (path.resolve(dir) === maskAbs || isMaskDir(path.resolve(dir), options.preset)) return false;
      return fs.existsSync(path.join(dir, skill.name));
    });
    if (!reachable) {
      // Which directory to add, when the preset's pools do not hold the skill:
      // its own pool first, then any other pool, then the user root, then the
      // agents root. The choice is deterministic so a repeat run is a no-op.
      const elsewhere = (universe.get(skill.name) ?? []).map((entry) => ({ dir: entry.dir, kind: entry.kind }));
      const rank = (entry: { dir: string; kind: string }): number => {
        if (entry.kind === 'pool' && path.basename(entry.dir) === options.preset) return 0;
        if (entry.kind === 'pool') return 1;
        if (entry.kind === 'user') return 2;
        return 3;
      };
      const chosen = [...elsewhere].sort((left, right) => rank(left) - rank(right))[0];
      const pool = chosen === undefined ? undefined : chosen.dir;
      if (pool === undefined) {
        warnings.push(`скилл "${skill.name}" не найден ни в одном каталоге: снимается только маска`);
      } else {
        const nextDirs = [...new Set([...readPresetSkillState(text, options.preset).dirs, pool])];
        const applied = applyOps(text, [{ op: 'setPresetSkillDirs', preset: options.preset, dirs: nextDirs }], { label: 'edit' });
        if (applied.ok) {
          text = applied.text;
          outcomes.push(...applied.outcomes);
          changes.push({ kind: 'patch', summary: `в customSkillDirs добавляется ${pool}` });
        } else {
          warnings.push(`каталог ${pool} не добавлен: ${applied.outcomes.find((o) => o.status === 'error')?.message ?? 'ошибка'}`);
        }
      }
    }
    skillLines.push({ name: skill.name, before: !maskedBefore && reachable, after: true });
  }

  const factsAfter = readMcpPolicy(text, options.preset);
  const denyAfter = factsAfter.entry === null ? null : [...factsAfter.entry.deny];
  const mcpAfter = deniesWholeMcp(denyAfter);
  for (const server of options.servers) {
    serverLines.push({
      name: server.name,
      before: serverOn(denyBefore, server.name),
      after: serverOn(denyAfter, server.name),
    });
  }
  const changed = text !== options.patchText || steps.length > 0;
  return {
    preset: options.preset,
    mcp: {
      before: mcpBefore ? 'hidden' : 'available',
      after: mcpAfter ? 'hidden' : 'available',
      denyBefore,
      denyAfter,
    },
    servers: serverLines,
    skills: skillLines,
    text,
    outcomes,
    steps,
    changes,
    removals,
    notes,
    warnings,
    changed,
  };
}

function printPlan(plan: EditPlan, diff: string, target: { patchPath: string; live: boolean }): void {
  writeOut(`preset       ${plan.preset}`);
  writeOut(`target       ${target.patchPath}${target.live ? ' (LIVE, --i-know)' : ' (копия)'}`);
  writeOut(`mode         plan (ничего не записано; запись только с --apply)`);
  writeOut(`mcp          ${plan.mcp.before === 'hidden' ? 'скрыт' : 'доступен'} → ${plan.mcp.after === 'hidden' ? 'скрыт' : 'доступен'}`);
  writeOut(`deny before  ${plan.mcp.denyBefore === null ? '(политики нет)' : JSON.stringify(plan.mcp.denyBefore)}`);
  writeOut(`deny after   ${plan.mcp.denyAfter === null ? '(политики нет)' : JSON.stringify(plan.mcp.denyAfter)}`);
  for (const server of plan.servers) {
    writeOut(`server       ${server.name}: ${server.before ? 'on' : 'off'} → ${server.after ? 'on' : 'off'}`);
  }
  for (const skill of plan.skills) {
    writeOut(`skill        ${skill.name}: ${skill.before ? 'on' : 'off'} → ${skill.after ? 'on' : 'off'}`);
  }
  for (const note of plan.notes) writeOut(`note         ${note}`);
  for (const warning of plan.warnings) writeOut(`warning      ${warning}`);
  writeOut('');
  writeOut('ops');
  writeOut(plan.outcomes.length === 0 ? 'unchanged  (писать нечего)' : plan.outcomes.map((o) => `${o.status}  ${o.op}  ${o.target}`).join('\n'));
  if (plan.steps.length > 0) {
    writeOut('');
    writeOut('files');
    for (const step of plan.steps) {
      writeOut(step.kind === 'write' ? `write  ${step.path}` : step.kind === 'mkdir' ? `mkdir  ${step.path}` : `${step.kind}  ${step.path}`);
    }
  }
  writeOut('');
  writeOut('file diff');
  writeOut(diff === '' ? '(нет изменений: файл уже в этом состоянии)' : diff);
}

/** `plan edit` / `apply edit` with the same syntax. */
export function runEdit(options: EditOptions): number {
  const format = options.format ?? 'table';
  const apply = options.apply === true;
  const env = options.env ?? process.env;
  try {
    const preset = (options.preset ?? '').trim();
    if (preset.length === 0) throw new TargetError('PRESET_REQUIRED', 'нужен --preset <id>');
    if (options.mcp !== null && parseToggle(options.mcp) === null) {
      throw new TargetError('MCP_VALUE', 'нужен --mcp on|off');
    }
    const mcp = options.mcp === null ? null : parseToggle(options.mcp);

    const target = apply
      ? resolveWriteTarget({
          profile: options.profile,
          ...(options.env === undefined ? {} : { env }),
          targetCopy: options.targetCopy,
          iKnow: options.iKnow === true,
        })
      : resolveReadTarget({ profile: options.profile, ...(options.env === undefined ? {} : { env }), targetCopy: options.targetCopy });
    const beforeText = fs.readFileSync(target.patchPath, 'utf8');

    const plan = buildEditPlan({
      patchText: beforeText,
      preset,
      mcp,
      servers: options.servers,
      skills: options.skills,
      profileDir: target.dir,
      env,
    });
    const diff = planDiff(beforeText, plan.text, target.patchPath);
    const idempotent = plan.text === beforeText && plan.steps.length === 0;

    if (!apply) {
      if (format === 'json') {
        const report = planReport({
          command: 'edit',
          profile: options.profile,
          patchPath: target.patchPath,
          live: target.live,
          target: { preset, action: 'edit', mcp: plan.mcp, servers: plan.servers, skills: plan.skills },
          changes: plan.changes,
          diff,
          notes: plan.notes,
          warnings: plan.warnings,
          ops: plan.outcomes,
          changed: !idempotent,
          steps: plan.steps.map((step) => ({ kind: step.kind, path: 'path' in step ? step.path : '' })),
          sha256Before: target.sha256,
          sha256After: sha256File(target.patchPath),
        });
        // The editor reads these four blocks directly, so they are top level:
        // the switches before/after, the diff, and what would be written where.
        const pathOf = (step: { path?: string }): string => step.path ?? '';
        const isDirPath = (target: string): boolean => {
          try {
            return target.length > 0 && fs.statSync(target).isDirectory();
          } catch {
            return false;
          }
        };
        const touched = plan.steps.filter((step) => step.kind !== 'mkdir').map((step) => pathOf(step));
        const files = touched.filter((target) => !isDirPath(target));
        const dirs = [
          ...plan.steps.filter((step) => step.kind === 'mkdir').map((step) => pathOf(step)),
          ...touched.filter((target) => isDirPath(target)),
        ];
        const shaped = {
          ...report,
          mcp: plan.mcp,
          servers: plan.servers,
          skills: plan.skills,
          idempotent,
          wouldWrite: {
            ...report.wouldWrite,
            files,
            dirs: [...report.wouldWrite.dirs, ...dirs],
          },
        };
        writeOut(JSON.stringify(shaped, null, 2));
        return EXIT_OK;
      }
      printPlan(plan, diff, target);
      return EXIT_OK;
    }

    // Stages on stderr, one line each, in the order they really happen. The panel
    // shows them while the CLI works: an apply can take tens of seconds because
    // the gate runs the engine twice, and a silent screen looks like a hang.
    writeErr(`stage: writing`);
    const validation: ValidationResult = validatePatch({
      profile: options.profile,
      profileDir: target.dir,
      patchText: plan.text,
      ...(options.env === undefined ? {} : { env }),
      ...(options.enginePath === undefined ? {} : { enginePath: options.enginePath }),
      ...(options.runEngine === undefined ? {} : { runEngine: options.runEngine }),
      ...(options.tmpDir === undefined ? {} : { tmpDir: options.tmpDir }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.attempts === undefined ? {} : { attempts: options.attempts }),
      ...(options.pauseMs === undefined ? {} : { pauseMs: options.pauseMs }),
      ...(options.budgetMs === undefined ? {} : { budgetMs: options.budgetMs }),
      onStage: (stage: { label: string; attempt: number; attempts: number }) => {
        writeErr(`stage: ${stage.label === 'schema' ? 'gate-schema' : 'gate-config'} ${String(stage.attempt)}/${String(stage.attempts)}`);
      },
    });
    if (!validation.ok) {
      const quiet = validation.engineCalls.filter((call) => call.transient !== null);
      const code = quiet.length > 0 ? 'gate-engine-quiet' : 'gate-failed';
      const message =
        quiet.length > 0
          ? 'проверка патча не завершилась: движок не ответил за отведённое время. Файл не изменён — повторите применение'
          : 'гейт валидации не прошёл: файл не изменён';
      for (const note of validation.diagnostics) writeErr(`note: ${note}`);
      for (const error of validation.errors) writeErr(`gate: ${error}`);
      writeErr(`error: ${message}`);
      if (format === 'json') {
        writeOut(JSON.stringify({
          command: 'edit',
          ok: false,
          readOnly: false,
          written: false,
          applied: false,
          profile: options.profile,
          target: target.patchPath,
          live: target.live,
          preset,
          error: {
            code,
            message,
            reasons: validation.errors,
            command: `node ${process.argv[1] ?? 'src/cli.ts'} apply edit --preset ${preset}${mcp === null ? '' : ` --mcp ${mcp}`} --format json --apply${target.live ? ' --i-know' : ''}`,
            gate: {
              dumpConfig: validation.gate.dumpConfig,
              dumpConfigSchema: validation.gate.dumpConfigSchema,
              treeRows: validation.gate.treeRows,
            },
            engine: validation.engineCalls,
            exhausted: validation.exhausted,
            attempts: validation.engineCalls.reduce((sum, call) => sum + call.attempts, 0),
          },
        }, null, 2));
      }
      return EXIT_USAGE;
    }

    const commit = plan.text === beforeText ? null : commitPatch(target.patchPath, plan.text, {
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.rename === undefined ? {} : { rename: options.rename }),
    });
    const fileRun: FileRun = plan.steps.length === 0 ? { createdDirs: [], createdFiles: [], removed: [] } : runFileSteps(plan.steps);
    const sha256After = commit === null ? sha256File(target.patchPath) : commit.sha256After;

    const manifest = commit === null && plan.steps.length === 0
      ? null
      : writeManifest(
          target.dir,
          {
            command: 'edit',
            profile: options.profile,
            createdAt: (options.now ?? (() => new Date()))().toISOString(),
            roots: [target.dir],
            patch: {
              path: target.patchPath,
              backup: commit?.backup ?? null,
              sha256Before: target.sha256,
              sha256After,
            },
            createdDirs: fileRun.createdDirs,
            createdFiles: fileRun.createdFiles,
            // Undo recreates files from directory entries: for each removed stub
            // the entry is its mask directory, holding the stub text.
            removed: plan.removals.map((entry) => ({ path: entry.dir, content: [{ path: entry.file, content: entry.content }] })),
          },
          options.now === undefined ? {} : { now: options.now },
        );

    // Post-write verification. The gate above checked the *candidate text*; this
    // checks what actually landed: the file must still be byte-identical to the
    // text that passed the gate, and it must still parse as a patch list. A
    // failure here means the profile was changed and not confirmed, which is a
    // different situation for the reader than "nothing happened": the way out is
    // the backup, not a retry.
    writeErr(`stage: verify`);
    const verification = verifyWritten({
      patchPath: target.patchPath,
      expected: plan.text,
      expectedSha: sha256After,
      steps: fileRun,
    });

    if (format === 'json') {
      writeOut(JSON.stringify({
        command: 'edit',
        readOnly: false,
        // Nothing to write is not a write: an idempotent apply touches no file.
        written: commit !== null,
        verified: verification.ok,
        applied: !idempotent,
        profile: options.profile,
        target: target.patchPath,
        live: target.live,
        preset,
        action: 'edit',
        mcp: plan.mcp,
        servers: plan.servers,
        skills: plan.skills,
        changed: !idempotent,
        idempotent,
        diff: diff === '' ? null : diff,
        changes: plan.changes,
        ops: plan.outcomes,
        backup: commit?.backup ?? null,
        manifest,
        gate: {
          dumpConfig: validation.gate.dumpConfig,
          dumpConfigSchema: validation.gate.dumpConfigSchema,
          treeRows: validation.gate.treeRows,
        },
        sha256Before: target.sha256,
        sha256After,
        rollback: commit?.backup === null || commit?.backup === undefined
          ? null
          : `dsh-control rollback --profile ${options.profile} --to ${commit.backup}`,
        verification,
        notes: plan.notes,
        warnings: plan.warnings,
      }, null, 2));
      if (!verification.ok) {
        for (const problem of verification.problems) writeErr(`verify: ${problem}`);
        writeErr(
          'error: запись выполнена, но проверка после записи не прошла: ' +
            `${verification.problems[0] ?? 'причина не установлена'}; бэкап ${commit?.backup ?? '(нет)'}; ` +
            `откат: dsh-control rollback --profile ${options.profile} --to ${String(commit?.backup ?? '<файл>')}`,
        );
        return EXIT_ERROR;
      }
      return EXIT_OK;
    }

    writeOut(`profile       ${options.profile}`);
    writeOut(`target        ${target.patchPath}${target.live ? ' (LIVE)' : ' (копия)'}`);
    writeOut(`applied       ${idempotent ? 'no (изменений нет)' : 'yes'}`);
    writeOut(`mcp           ${plan.mcp.before === 'hidden' ? 'скрыт' : 'доступен'} → ${plan.mcp.after === 'hidden' ? 'скрыт' : 'доступен'}`);
    for (const skill of plan.skills) writeOut(`skill         ${skill.name}: ${skill.before ? 'on' : 'off'} → ${skill.after ? 'on' : 'off'}`);
    writeOut(`backup        ${commit?.backup ?? '(не создавалась: писать нечего)'}`);
    writeOut(`manifest      ${manifest ?? '(не создавался)'}`);
    writeOut(`sha256        ${String(target.sha256)} → ${String(sha256After)}`);
    writeOut(`verified      ${verification.ok ? 'yes' : 'no'}`);
    for (const problem of verification.problems) writeOut(`verify        ${problem}`);
    return verification.ok ? EXIT_OK : EXIT_ERROR;
  } catch (error) {
    const usage = isUsageError(error);
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof TargetError ? String((error as TargetError).code ?? 'target') : usage ? 'usage' : 'edit-failed';
    writeErr(`error: ${message}`);
    if (options.format === 'json') {
      // A refusal is an answer too: the panel can only act on what it can read,
      // and an exit code alone says nothing about the way out.
      writeOut(JSON.stringify({
        command: 'edit',
        ok: false,
        written: false,
        applied: false,
        preset: options.preset ?? null,
        error: {
          code,
          message,
          reasons: [message],
          command: `node ${process.argv[1] ?? 'src/cli.ts'} apply edit --preset ${String(options.preset ?? '')} --format json --apply --i-know`,
        },
      }, null, 2));
    }
    return usage ? EXIT_USAGE : EXIT_ERROR;
  }
}

/**
 * Check what the write left on disk.
 *
 * The gate validated a candidate *text*; this validates the *result*: the patch
 * must be byte-identical to that text, it must parse as a patch list, and every
 * file step must have landed. Anything else is "written but not confirmed".
 * @param args - expected text, its hash and the file outcomes.
 * @returns `{ok, problems}`; empty `problems` means the write is confirmed.
 */
export function verifyWritten(args: {
  patchPath: string;
  expected: string;
  expectedSha: string;
  steps: FileRun;
}): { ok: boolean; problems: string[]; sha256: string | null } {
  const problems: string[] = [];
  let actual: string | null = null;
  try {
    actual = fs.readFileSync(args.patchPath, 'utf8');
  } catch (error) {
    problems.push(`патч не читается после записи: ${error instanceof Error ? error.message : String(error)}`);
  }
  const actualSha = actual === null ? null : sha256(actual);
  if (actual !== null && actualSha !== args.expectedSha) {
    problems.push(`sha256 на диске ${String(actualSha)} не совпал с проверенным ${args.expectedSha}`);
  }
  if (actual !== null && actual !== args.expected) {
    problems.push('содержимое на диске отличается от текста, который прошёл гейт');
  }
  if (actual !== null) {
    try {
      const parsed = parseCordisYaml(actual, { label: 'после записи' });
      if (!Array.isArray(parsed.value)) problems.push('после записи патч не является списком');
    } catch (error) {
      problems.push(`после записи патч не разбирается: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  for (const dir of args.steps.createdDirs) {
    if (!fs.existsSync(dir)) problems.push(`каталог не создан: ${dir}`);
  }
  for (const file of args.steps.createdFiles) {
    if (!fs.existsSync(file.path)) problems.push(`файл не создан: ${file.path}`);
  }
  for (const removal of args.steps.removed) {
    if (fs.existsSync(removal.path)) problems.push(`файл не удалён: ${removal.path}`);
  }
  return { ok: problems.length === 0, problems, sha256: actualSha };
}
