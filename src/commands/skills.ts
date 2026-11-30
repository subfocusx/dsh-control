/**
 * `skills catalog|grant|revoke|undo` — the skill handles (docs/controls.md).
 *
 * All four agree on three rules: they print a plan unless `--apply` is passed,
 * the validation gate runs *before* any file appears on disk, and every applied
 * run leaves an undo manifest that `skills undo` replays (patch backup plus the
 * files and directories the run created or removed).
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import type { EngineRun } from '../lib/compose.ts';
import { unifiedDiff } from '../lib/diff.ts';
import { applyOps } from '../lib/ops.ts';
import { resolveDshHome, type Env } from '../lib/paths.ts';
import {
  SKILL_POOL_ROOT,
  isSkillMode,
  planSkillCatalog,
  planSkillGrant,
  planSkillRevoke,
  runFileSteps,
  writableRoots,
  type RevokePlan,
  type GrantPlan,
  type SkillPlan,
} from '../lib/skill-controls.ts';
import { resolveWriteTarget, TargetError } from '../lib/target.ts';
import { applyManifest, latestManifest, markManifestApplied, readManifest, writeManifest, UndoError } from '../lib/undo.ts';
import { validatePatch, type ValidationResult } from '../lib/validate.ts';
import { commitPatch, sha256File } from '../lib/write.ts';

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

type Common = {
  profile: string;
  targetCopy: string | null;
  iKnow?: boolean;
  apply?: boolean;
  format?: 'table' | 'json';
  env?: Env;
  enginePath?: string | null;
  runEngine?: EngineRun;
  tmpDir?: string;
  timeoutMs?: number;
  now?: () => Date;
  rename?: (from: string, to: string) => void;
};

export type SkillsCatalogOptions = Common & {
  preset: string | null;
  add: string[];
  remove: string[];
};

export type SkillsGrantOptions = Common & {
  preset: string | null;
  skill: string | null;
  from?: string | null;
  mode?: string | null;
};

export type SkillsRevokeOptions = Common & {
  preset: string | null;
  skill: string | null;
};

export type SkillsUndoOptions = Common & {
  manifest?: string | null;
  last?: boolean;
};

function writeOut(text: string): void {
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

function writeErr(text: string): void {
  process.stderr.write(text.endsWith('\n') ? text : `${text}\n`);
}

function isUsageError(error: unknown): boolean {
  if (error instanceof TargetError || error instanceof UndoError) return true;
  if (error instanceof Error) {
    return ['SkillControlError', 'MaskError', 'OpError', 'YamlError', 'PathError'].includes(error.name);
  }
  return false;
}

function reportError(error: unknown): number {
  writeErr(`error: ${error instanceof Error ? error.message : String(error)}`);
  return isUsageError(error) ? EXIT_USAGE : EXIT_ERROR;
}

function dirsText(dirs: string[]): string {
  return dirs.length === 0 ? '[]' : JSON.stringify(dirs);
}

function gateLines(validation: ValidationResult): string[] {
  return [
    `gate.dumpConfig        ${validation.gate.dumpConfig}`,
    `gate.dumpConfigSchema  ${validation.gate.dumpConfigSchema}`,
    `gate.treeRows          ${validation.gate.treeRows === null ? '—' : String(validation.gate.treeRows)}`,
  ];
}

/** Roots an applied skill run may write into (checked again by `skills undo`). */
function writeRoots(profileDir: string, env: Env): string[] {
  return [profileDir, path.join(resolveDshHome(env), SKILL_POOL_ROOT)];
}

function applyCommon(options: Common, targetDir: string | null): {
  env: Env;
  apply: boolean;
  format: 'table' | 'json';
} {
  void targetDir;
  return {
    env: options.env ?? process.env,
    apply: options.apply === true,
    format: options.format ?? 'table',
  };
}

/* ------------------------------------------------------------------ catalog */

/** `skills catalog --preset <id> --add <dir> --remove <dir> [--apply]`. */
export function runSkillsCatalog(options: SkillsCatalogOptions): number {
  try {
    const { env, apply, format } = applyCommon(options, null);
    const preset = (options.preset ?? '').trim();
    if (preset.length === 0) throw new TargetError('PRESET_REQUIRED', 'нужен --preset <id>');
    if (options.add.length === 0 && options.remove.length === 0) {
      throw new TargetError('NOTHING_TO_DO', 'нужен хотя бы один --add <dir> или --remove <dir>');
    }

    const target = resolveWriteTarget({
      profile: options.profile,
      ...(options.env === undefined ? {} : { env: options.env }),
      targetCopy: options.targetCopy,
      iKnow: options.iKnow === true,
    });
    const beforeText = fs.readFileSync(target.patchPath, 'utf8');
    const plan = planSkillCatalog({
      patchText: beforeText,
      preset,
      profileDir: target.dir,
      env,
      add: options.add,
      remove: options.remove,
      writable: writableRoots({ profileDir: target.dir, env, live: target.live }),
    });

    const applied = applyOps(beforeText, plan.ops, { label: target.patchPath });
    if (!applied.ok) {
      for (const outcome of applied.outcomes) {
        if (outcome.status === 'error') writeErr(`error: ${outcome.op}: ${outcome.message ?? 'ошибка'}`);
      }
      return EXIT_USAGE;
    }
    const diff = unifiedDiff(beforeText, applied.text, {
      fromFile: `${target.patchPath} (current)`,
      toFile: `${target.patchPath} (${apply ? 'new' : 'planned'})`,
    });

    const body = (): void => {
      writeOut(`preset        ${plan.preset}`);
      writeOut(`mask dir      ${plan.maskDir}`);
      writeOut(`dirs before   ${dirsText(plan.currentDirs)}`);
      writeOut(`dirs after    ${dirsText(plan.nextDirs)}${plan.changed ? '' : ' (без изменений)'}`);
      for (const note of plan.notes) writeOut(`note          ${note}`);
      writeOut('');
      writeOut('file diff');
      writeOut(diff === '' ? '(нет изменений: customSkillDirs уже в этом состоянии)' : diff);
    };

    if (!apply) {
      if (format === 'json') {
        writeOut(
          JSON.stringify(
            {
              meta: { readOnly: false, command: 'skills catalog', dryRun: true },
              applied: false,
              changed: plan.changed,
              profile: options.profile,
              target: target.patchPath,
              live: target.live,
              preset,
              maskDir: plan.maskDir,
              customSkillDirs: { before: plan.currentDirs, after: plan.nextDirs },
              added: plan.added,
              removed: plan.removed,
              ops: applied.outcomes,
              fileDiff: diff === '' ? null : diff,
              notes: plan.notes,
              sha256Before: target.sha256,
              sha256After: sha256File(target.patchPath),
            },
            null,
            2,
          ),
        );
        return EXIT_OK;
      }
      writeOut(`profile       ${options.profile}`);
      writeOut(`target        ${target.patchPath}${target.live ? ' (LIVE, --i-know)' : ' (копия)'}`);
      writeOut('mode          plan (ничего не записано; запись только с --apply)');
      body();
      return EXIT_OK;
    }

    const validation = validatePatch({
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
      return EXIT_USAGE;
    }

    const commit = plan.changed
      ? commitPatch(target.patchPath, applied.text, {
          ...(options.now === undefined ? {} : { now: options.now }),
          ...(options.rename === undefined ? {} : { rename: options.rename }),
        })
      : null;
    const sha256After = commit === null ? sha256File(target.patchPath) : commit.sha256After;
    const manifest = commit === null
      ? null
      : writeManifest(
          target.dir,
          {
            command: 'skills catalog',
            profile: options.profile,
            createdAt: (options.now ?? (() => new Date()))().toISOString(),
            roots: writeRoots(target.dir, env),
            patch: {
              path: target.patchPath,
              backup: commit.backup,
              sha256Before: target.sha256,
              sha256After,
            },
            createdDirs: [],
            createdFiles: [],
            removed: [],
          },
          options.now === undefined ? {} : { now: options.now },
        );

    if (format === 'json') {
      writeOut(
        JSON.stringify(
          {
            meta: { readOnly: false, command: 'skills catalog', dryRun: false },
            applied: plan.changed,
            changed: plan.changed,
            profile: options.profile,
            target: target.patchPath,
            live: target.live,
            preset,
            maskDir: plan.maskDir,
            customSkillDirs: { before: plan.currentDirs, after: plan.nextDirs },
            added: plan.added,
            removed: plan.removed,
            gate: {
              dumpConfig: validation.gate.dumpConfig,
              dumpConfigSchema: validation.gate.dumpConfigSchema,
              treeRows: validation.gate.treeRows,
            },
            ops: applied.outcomes,
            backup: commit?.backup ?? null,
            manifest,
            sha256Before: target.sha256,
            sha256After,
            fileDiff: diff === '' ? null : diff,
            notes: plan.notes,
          },
          null,
          2,
        ),
      );
      return EXIT_OK;
    }

    writeOut(`profile       ${options.profile}`);
    writeOut(`target        ${target.patchPath}${target.live ? ' (LIVE, --i-know)' : ' (копия)'}`);
    writeOut('mode          apply');
    body();
    writeOut('');
    for (const line of gateLines(validation)) writeOut(line);
    writeOut(`applied       ${plan.changed ? 'yes' : 'no (идемпотентный повтор)'}`);
    writeOut(`backup        ${commit?.backup ?? '—'}`);
    writeOut(`undo          ${manifest ?? '— (писать было нечего)'}`);
    writeOut(`sha256Before  ${target.sha256 ?? '—'}`);
    writeOut(`sha256After   ${sha256After ?? '—'}`);
    return EXIT_OK;
  } catch (error) {
    return reportError(error);
  }
}

/* ------------------------------------------------------------ grant / revoke */

function printSkillPlan(plan: SkillPlan): void {
  writeOut(`preset        ${plan.preset}`);
  writeOut(`skill         ${plan.skill}`);
  if (plan.command === 'grant') {
    writeOut(`mode          ${plan.mode}`);
    writeOut(`source        ${plan.source.dir}`);
    writeOut(`source origin ${plan.source.origin}`);
    writeOut(`target        ${plan.target}${plan.targetExists ? ' (уже существует)' : ''}`);
    writeOut(`masked        ${plan.masked ? `да, заглушка ${plan.maskStubDir ?? ''} будет снята` : 'нет'}`);
  } else {
    writeOut(`stub          ${plan.stubPath}${plan.stubExists ? ' (уже на месте)' : ''}`);
  }
  writeOut(`dirs before   ${dirsText(plan.currentDirs)}`);
  writeOut(`dirs after    ${dirsText(plan.nextDirs)}${plan.dirsChanged ? '' : ' (без изменений)'}`);
  const creates = plan.steps.filter((step) => step.kind !== 'remove');
  const removes = plan.steps.filter((step) => step.kind === 'remove');
  writeOut(
    `on disk       ${
      plan.steps.length === 0
        ? 'ничего не меняется'
        : `${String(creates.length)} создать, ${String(removes.length)} удалить`
    }`,
  );
  for (const step of plan.steps) {
    if (step.kind === 'mkdir') writeOut(`  mkdir       ${step.path}`);
    else if (step.kind === 'copy') writeOut(`  copy        ${step.from} → ${step.to}`);
    else if (step.kind === 'link') writeOut(`  symlink     ${step.to} → ${step.from}`);
    else if (step.kind === 'write') writeOut(`  write       ${step.path}`);
    else writeOut(`  remove      ${step.path}${step.recursive ? ' (рекурсивно)' : ''}`);
  }
  for (const note of plan.notes) writeOut(`note          ${note}`);
}

/** Shared tail of `grant`/`revoke`: gate, files, commit, manifest. */
function commitSkillPlan(options: Common & { command: string }, context: {
  targetDir: string;
  patchPath: string;
  patchShaBefore: string | null;
  live: boolean;
  beforeText: string;
  afterText: string;
  plan: SkillPlan;
  env: Env;
  apply: boolean;
  format: 'table' | 'json';
}): number {
  const { plan } = context;
  const applied = applyOps(context.beforeText, plan.ops, { label: context.patchPath });
  if (!applied.ok) {
    for (const outcome of applied.outcomes) {
      if (outcome.status === 'error') writeErr(`error: ${outcome.op}: ${outcome.message ?? 'ошибка'}`);
    }
    return EXIT_USAGE;
  }
  const diff = unifiedDiff(context.beforeText, applied.text, {
    fromFile: `${context.patchPath} (current)`,
    toFile: `${context.patchPath} (${context.apply ? 'new' : 'planned'})`,
  });

  if (!context.apply) {
    if (context.format === 'json') {
      writeOut(
        JSON.stringify(
          {
            meta: { readOnly: false, command: options.command, dryRun: true },
            applied: false,
            changed: plan.changed,
            profile: options.profile,
            target: context.patchPath,
            live: context.live,
            plan,
            ops: applied.outcomes,
            fileDiff: diff === '' ? null : diff,
            steps: plan.steps,
            sha256Before: context.patchShaBefore,
            sha256After: sha256File(context.patchPath),
          },
          null,
          2,
        ),
      );
      return EXIT_OK;
    }
    writeOut(`profile       ${options.profile}`);
    writeOut(`target        ${context.patchPath}${context.live ? ' (LIVE, --i-know)' : ' (копия)'}`);
    writeOut('mode          plan (ничего не записано; запись только с --apply)');
    printSkillPlan(plan);
    writeOut('');
    writeOut('file diff');
    writeOut(diff === '' ? '(патч не меняется)' : diff);
    return EXIT_OK;
  }

  const validation = validatePatch({
    profile: options.profile,
    profileDir: context.targetDir,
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
    writeErr('error: гейт валидации не пройден: файлы не созданы, патч не изменён');
    const after = sha256File(context.patchPath);
    if (after !== context.patchShaBefore) {
      writeErr(`error: ВНИМАНИЕ: sha256 патча изменился (${String(context.patchShaBefore)} → ${String(after)})`);
      return EXIT_ERROR;
    }
    return EXIT_USAGE;
  }

  const fileRun = runFileSteps(plan.steps);
  const commit = applied.text !== context.beforeText
    ? commitPatch(context.patchPath, applied.text, {
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.rename === undefined ? {} : { rename: options.rename }),
      })
    : null;
  const sha256After = commit === null ? sha256File(context.patchPath) : commit.sha256After;

  const manifest = plan.changed
    ? writeManifest(
        context.targetDir,
        {
          command: options.command,
          profile: options.profile,
          createdAt: (options.now ?? (() => new Date()))().toISOString(),
          roots: writeRoots(context.targetDir, context.env),
          patch: {
            path: context.patchPath,
            backup: commit?.backup ?? null,
            sha256Before: context.patchShaBefore,
            sha256After,
          },
          createdDirs: fileRun.createdDirs,
          createdFiles: fileRun.createdFiles,
          removed: fileRun.removed,
        },
        options.now === undefined ? {} : { now: options.now },
      )
    : null;

  if (context.format === 'json') {
    writeOut(
      JSON.stringify(
        {
          meta: { readOnly: false, command: options.command, dryRun: false },
          applied: plan.changed,
          changed: plan.changed,
          profile: options.profile,
          target: context.patchPath,
          live: context.live,
          plan,
          gate: {
            dumpConfig: validation.gate.dumpConfig,
            dumpConfigSchema: validation.gate.dumpConfigSchema,
            treeRows: validation.gate.treeRows,
          },
          ops: applied.outcomes,
          created: { dirs: fileRun.createdDirs, files: fileRun.createdFiles.map((file) => file.path) },
          removed: fileRun.removed.map((entry) => entry.path),
          backup: commit?.backup ?? null,
          manifest,
          sha256Before: context.patchShaBefore,
          sha256After,
          fileDiff: diff === '' ? null : diff,
        },
        null,
        2,
      ),
    );
    return EXIT_OK;
  }

  writeOut(`profile       ${options.profile}`);
  writeOut(`target        ${context.patchPath}${context.live ? ' (LIVE, --i-know)' : ' (копия)'}`);
  writeOut('mode          apply');
  printSkillPlan(plan);
  writeOut('');
  for (const line of gateLines(validation)) writeOut(line);
  writeOut(`created dirs  ${String(fileRun.createdDirs.length)}${fileRun.createdDirs.length === 0 ? '' : `: ${fileRun.createdDirs.join(', ')}`}`);
  writeOut(`created files ${String(fileRun.createdFiles.length)}${fileRun.createdFiles.length === 0 ? '' : `: ${fileRun.createdFiles.map((file) => file.path).join(', ')}`}`);
  writeOut(`removed       ${String(fileRun.removed.length)}${fileRun.removed.length === 0 ? '' : `: ${fileRun.removed.map((entry) => entry.path).join(', ')}`}`);
  writeOut(`applied       ${plan.changed ? 'yes' : 'no (идемпотентный повтор)'}`);
  writeOut(`backup        ${commit?.backup ?? '— (патч не менялся)'}`);
  writeOut(`undo          ${manifest ?? '—'}`);
  writeOut(`sha256Before  ${context.patchShaBefore ?? '—'}`);
  writeOut(`sha256After   ${sha256After ?? '—'}`);
  return EXIT_OK;
}

/** `skills grant --preset <id> --skill <name> [--from <dir>] [--mode copy|link] [--apply]`. */
export function runSkillsGrant(options: SkillsGrantOptions): number {
  try {
    const { env, apply, format } = applyCommon(options, null);
    const preset = (options.preset ?? '').trim();
    if (preset.length === 0) throw new TargetError('PRESET_REQUIRED', 'нужен --preset <id>');
    const skill = (options.skill ?? '').trim();
    if (skill.length === 0) throw new TargetError('SKILL_REQUIRED', 'нужен --skill <name>');
    const mode = options.mode ?? 'copy';
    if (!isSkillMode(mode)) throw new TargetError('BAD_MODE', `неизвестный режим: "${mode}" (copy или link)`);

    const target = resolveWriteTarget({
      profile: options.profile,
      ...(options.env === undefined ? {} : { env: options.env }),
      targetCopy: options.targetCopy,
      iKnow: options.iKnow === true,
    });
    const beforeText = fs.readFileSync(target.patchPath, 'utf8');
    const plan: GrantPlan = planSkillGrant({
      patchText: beforeText,
      preset,
      skill,
      profileDir: target.dir,
      env,
      mode,
      from: options.from ?? null,
      writable: writableRoots({ profileDir: target.dir, env, live: target.live }),
      live: target.live,
    });
    return commitSkillPlan(
      { ...options, command: 'skills grant' },
      {
        targetDir: target.dir,
        patchPath: target.patchPath,
        patchShaBefore: target.sha256,
        live: target.live,
        beforeText,
        afterText: beforeText,
        plan,
        env,
        apply,
        format,
      },
    );
  } catch (error) {
    return reportError(error);
  }
}

/** `skills revoke --preset <id> --skill <name> [--apply]`. */
export function runSkillsRevoke(options: SkillsRevokeOptions): number {
  try {
    const { env, apply, format } = applyCommon(options, null);
    const preset = (options.preset ?? '').trim();
    if (preset.length === 0) throw new TargetError('PRESET_REQUIRED', 'нужен --preset <id>');
    const skill = (options.skill ?? '').trim();
    if (skill.length === 0) throw new TargetError('SKILL_REQUIRED', 'нужен --skill <name>');

    const target = resolveWriteTarget({
      profile: options.profile,
      ...(options.env === undefined ? {} : { env: options.env }),
      targetCopy: options.targetCopy,
      iKnow: options.iKnow === true,
    });
    const beforeText = fs.readFileSync(target.patchPath, 'utf8');
    const plan: RevokePlan = planSkillRevoke({
      patchText: beforeText,
      preset,
      skill,
      profileDir: target.dir,
      env,
      writable: writableRoots({ profileDir: target.dir, env, live: target.live }),
      live: target.live,
    });
    return commitSkillPlan(
      { ...options, command: 'skills revoke' },
      {
        targetDir: target.dir,
        patchPath: target.patchPath,
        patchShaBefore: target.sha256,
        live: target.live,
        beforeText,
        afterText: beforeText,
        plan,
        env,
        apply,
        format,
      },
    );
  } catch (error) {
    return reportError(error);
  }
}

/* --------------------------------------------------------------------- undo */

/** `skills undo --last | --manifest <file>` — replay one undo manifest. */
export function runSkillsUndo(options: SkillsUndoOptions): number {
  try {
    const format = options.format ?? 'table';
    const target = resolveWriteTarget({
      profile: options.profile,
      ...(options.env === undefined ? {} : { env: options.env }),
      targetCopy: options.targetCopy,
      iKnow: options.iKnow === true,
    });
    const file =
      options.manifest !== null && options.manifest !== undefined
        ? path.resolve(options.manifest)
        : latestManifest(target.dir);
    if (file === null) {
      throw new UndoError('MANIFEST_MISSING', `манифестов отката нет: ${path.join(target.dir, '.dsh-control', 'undo')}`);
    }
    const manifest = readManifest(file);
    const result = applyManifest(file);
    const replayed = markManifestApplied(file);
    const expected = manifest.patch?.sha256Before ?? null;
    const actual = sha256File(target.patchPath);

    if (format === 'json') {
      writeOut(
        JSON.stringify(
          {
            meta: { readOnly: false, command: 'skills undo', dryRun: false },
            applied: true,
            manifest: file,
            command_: manifest.command,
            removed: { files: result.removedFiles, dirs: result.removedDirs },
            restored: { files: result.restoredFiles, dirs: result.restoredDirs },
            patch: {
              path: manifest.patch?.path ?? null,
              restored: result.patchRestored,
              sha256Expected: expected,
              sha256Actual: actual,
              identical: expected === null ? null : expected === actual,
            },
          },
          null,
          2,
        ),
      );
      return EXIT_OK;
    }

    writeOut(`manifest      ${file} → ${path.basename(replayed)}`);
    writeOut(`command       ${manifest.command}`);
    writeOut(`removed files ${String(result.removedFiles.length)}${result.removedFiles.length === 0 ? '' : `: ${result.removedFiles.join(', ')}`}`);
    writeOut(`removed dirs  ${String(result.removedDirs.length)}${result.removedDirs.length === 0 ? '' : `: ${result.removedDirs.join(', ')}`}`);
    writeOut(`restored      ${String(result.restoredFiles.length + result.restoredDirs.length)}`);
    writeOut(`patch         ${result.patchRestored ? 'восстановлен из бэкапа' : 'без изменений'}`);
    writeOut(`sha256Before  ${expected ?? '—'}`);
    writeOut(`sha256After   ${actual ?? '—'}`);
    writeOut(`identical     ${expected === null ? 'n/a' : expected === actual ? 'yes' : 'no'}`);
    return EXIT_OK;
  } catch (error) {
    return reportError(error);
  }
}
