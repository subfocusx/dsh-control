/**
 * `mask skills` — data-only skill masks for one preset (docs/v0-plan.md, R2).
 *
 * The command turns one allow-list into files plus one existing write-layer
 * operation:
 *
 *   1. read the preset's skill configuration from the target profile patch;
 *   2. build the candidate catalogue (pools, default roots, host `office*`);
 *   3. deny = candidates \ allow, then generate a stub `SKILL.md` per denied name
 *      under `<profile>/skill-masks/<preset>/<name>/`;
 *   4. put the stub directory **first** in `customSkillDirs` through
 *      `setPresetSkillDirs` — the order is what makes the mask win;
 *   5. run the validation gate, then back up and write the patch atomically.
 *
 * Nothing is written in plan mode, and the gate runs *before* any stub touches
 * the disk, so a broken patch leaves the copy byte-identical.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import type { EngineRun } from '../lib/compose.ts';
import { unifiedDiff } from '../lib/diff.ts';
import { applyOps, type OpOutcome } from '../lib/ops.ts';
import { type Env } from '../lib/paths.ts';
import {
  MaskError,
  applyMaskPlan,
  buildCandidateCatalog,
  maskDirFor,
  officeSkillCatalog,
  parseAllowList,
  planMasks,
  readPresetSkillState,
  type CandidateSource,
  type MaskPlan,
} from '../lib/skill-mask.ts';
import { resolveWriteTarget, TargetError } from '../lib/target.ts';
import { validatePatch, type ValidationResult } from '../lib/validate.ts';
import { commitPatch, sha256File } from '../lib/write.ts';

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

export type MaskSkillsOptions = {
  profile: string;
  /** Preset id; `mask` writes nothing for an unspecified preset. */
  preset?: string | null;
  /** Raw `--allow` value (`a,b,c`), or null when the flag is absent. */
  allow?: string | null;
  /** Explicit "hide everything" flag. */
  allowNone?: boolean;
  targetCopy: string | null;
  iKnow?: boolean;
  /** `--apply` writes; the default is a plan-only run. */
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

function exitFor(error: unknown): number {
  if (
    error instanceof MaskError ||
    error instanceof TargetError ||
    (error instanceof Error && (error.name === 'OpError' || error.name === 'YamlError'))
  ) {
    return EXIT_USAGE;
  }
  if (error instanceof Error && error.name === 'PathError') return EXIT_ERROR;
  return EXIT_ERROR;
}

function reportError(error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);
  writeErr(`error: ${message}`);
  return exitFor(error);
}

function sourceCounts(plan: MaskPlan): Record<string, number> {
  const counts: Record<CandidateSource, number> = {
    'preset-pool': 0,
    'user-dsh': 0,
    'user-agents': 0,
    'host-office': 0,
  };
  for (const candidate of plan.candidates) counts[candidate.source] += 1;
  return counts;
}

function dirsText(dirs: string[] | null): string {
  return dirs === null ? '(строки skill-filesystem нет)' : JSON.stringify(dirs);
}

function renderOutcomes(outcomes: OpOutcome[]): string {
  return outcomes
    .map((outcome) => `${outcome.status}  ${outcome.op}  ${outcome.target}`)
    .join('\n');
}

function printPlanBody(plan: MaskPlan, apply: boolean): void {
  const counts = sourceCounts(plan);
  writeOut(`profile      ${plan.profile}`);
  writeOut(`preset       ${plan.preset}`);
  writeOut(`mode         ${apply ? 'apply' : 'plan (ничего не записано; запись только с --apply)'}`);
  writeOut(`mask dir     ${plan.maskDir}`);
  writeOut(
    `candidates   ${String(plan.candidates.length)} ` +
      `(preset-pool ${String(counts['preset-pool'])}, user-dsh ${String(counts['user-dsh'])}, ` +
      `user-agents ${String(counts['user-agents'])}, host-office ${String(counts['host-office'])})`,
  );
  writeOut(
    `office       ${
      plan.officeOrigin === 'assumed' ? 'assumed (известный список)' : 'package (из установленного пакета)'
    }`,
  );
  writeOut(
    `allow        ${String(plan.allow.length)}${plan.allow.length === 0 ? ' (скрыть всё, --allow-none)' : `: ${plan.allow.join(', ')}`}`,
  );
  writeOut(`deny         ${String(plan.deny.length)}`);
  writeOut(
    `stubs        create ${String(plan.counts.create)}, update ${String(plan.counts.update)}, ` +
      `unchanged ${String(plan.counts.unchanged)}, remove ${String(plan.counts.remove)}`,
  );
  writeOut(`skill row    ${plan.skillFilesystemRow}`);
  writeOut(`customSkillDirs before ${dirsText(plan.currentDirs)}`);
  writeOut(`customSkillDirs after  ${dirsText(plan.nextDirs)}${plan.dirsChanged ? '' : ' (без изменений)'}`);

  const created = plan.stubs.filter((stub) => stub.state === 'create').map((stub) => stub.name);
  const updated = plan.stubs.filter((stub) => stub.state === 'update').map((stub) => stub.name);
  if (created.length > 0) writeOut(`create       ${created.join(', ')}`);
  if (updated.length > 0) writeOut(`update       ${updated.join(', ')}`);
  if (plan.stale.length > 0) writeOut(`remove       ${plan.stale.map((entry) => entry.name).join(', ')}`);
  for (const note of plan.notes) writeOut(`note         ${note}`);
}

/** `mask skills`: plan by default, write only with `--apply`. */
export function runMaskSkills(options: MaskSkillsOptions): number {
  const env = options.env ?? process.env;
  const apply = options.apply === true;
  const format = options.format ?? 'table';

  try {
    const preset = (options.preset ?? '').trim();
    if (preset.length === 0) {
      throw new MaskError('PRESET_REQUIRED', 'нужен --preset <id>: маска строится для одного пресета');
    }

    const rawAllow = options.allow ?? null;
    const allowNone = options.allowNone === true;
    if (rawAllow !== null && allowNone) {
      throw new MaskError('ALLOW_CONFLICT', 'выберите одно: --allow <a,b,c> или --allow-none');
    }
    if (rawAllow === null && !allowNone) {
      throw new MaskError(
        'ALLOW_REQUIRED',
        'нужен --allow <a,b,c> со списком разрешённых скиллов; скрыть всё целиком — явный --allow-none',
      );
    }
    const allow = parseAllowList(rawAllow);
    if (rawAllow !== null && allow.length === 0) {
      throw new MaskError(
        'ALLOW_EMPTY',
        'пустой --allow: чтобы скрыть всё, передайте явный --allow-none',
      );
    }

    const target = resolveWriteTarget({
      profile: options.profile,
      ...(options.env === undefined ? {} : { env: options.env }),
      targetCopy: options.targetCopy,
      iKnow: options.iKnow === true,
    });
    const beforeText = fs.readFileSync(target.patchPath, 'utf8');

    const state = readPresetSkillState(beforeText, preset);
    if (!state.found) {
      throw new MaskError('PRESET_NOT_FOUND', `пресет "${preset}" не найден в ${target.patchPath}`);
    }
    if (state.unresolved.length > 0) {
      throw new MaskError(
        'POOL_UNRESOLVED',
        `customSkillDirs содержит !!js (${state.unresolved.join(', ')}): каталог скиллов известен только в рантайме, ` +
          'маска по нему не строится',
      );
    }

    const office = officeSkillCatalog({
      env,
      profile: options.profile,
      ...(options.enginePath === undefined ? {} : { enginePath: options.enginePath }),
    });
    const catalog = buildCandidateCatalog({
      poolDirs: state.dirs ?? [],
      env,
      profileDir: target.dir,
      includeDefaultRoots: state.includeDefaultRoots,
      office,
    });

    const plan = planMasks({
      profile: options.profile,
      preset,
      profileDir: target.dir,
      allow,
      candidates: catalog.candidates,
      roots: catalog.roots,
      currentDirs: state.dirs,
      skillFilesystemRow: state.hasRow ? 'present' : 'absent',
      officeOrigin: office.origin,
      env,
      notes: catalog.notes,
    });

    const ops = [{ op: 'setPresetSkillDirs', preset, dirs: plan.nextDirs } as const];
    const applied = applyOps(beforeText, [...ops], { label: target.patchPath });
    if (!applied.ok) {
      for (const outcome of applied.outcomes) {
        if (outcome.status === 'error') {
          writeErr(`error: ${outcome.op} (${outcome.target}): ${outcome.message ?? 'ошибка'}`);
        }
      }
      return EXIT_USAGE;
    }
    const patchChanged = applied.text !== beforeText;

    if (!apply) {
      const fileDiff = unifiedDiff(beforeText, applied.text, {
        fromFile: `${target.patchPath} (current)`,
        toFile: `${target.patchPath} (planned)`,
      });
      if (format === 'json') {
        writeOut(
          JSON.stringify(
            {
              dryRun: true,
              applied: false,
              profile: options.profile,
              preset,
              target: target.patchPath,
              maskDir: plan.maskDir,
              candidates: { total: plan.candidates.length, bySource: sourceCounts(plan), roots: plan.roots },
              officeOrigin: plan.officeOrigin,
              allow: plan.allow,
              deny: plan.deny,
              stubs: {
                create: plan.stubs.filter((stub) => stub.state === 'create').map((stub) => stub.name),
                update: plan.stubs.filter((stub) => stub.state === 'update').map((stub) => stub.name),
                unchanged: plan.counts.unchanged,
                remove: plan.stale.map((entry) => entry.name),
              },
              customSkillDirs: { before: plan.currentDirs, after: plan.nextDirs, changed: plan.dirsChanged },
              ops: applied.outcomes,
              fileDiff: fileDiff === '' ? null : fileDiff,
              notes: plan.notes,
            },
            null,
            2,
          ),
        );
        return EXIT_OK;
      }
      printPlanBody(plan, false);
      writeOut('');
      writeOut('file diff');
      writeOut(fileDiff === '' ? '(нет изменений: customSkillDirs уже в нужном состоянии)' : fileDiff);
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
      writeErr('error: гейт валидации не пройден: заглушки не созданы, патч не изменён');
      const after = sha256File(target.patchPath);
      if (after !== target.sha256) {
        writeErr(
          `error: ВНИМАНИЕ: sha256 целевого патча изменился (${String(target.sha256)} → ${String(after)})`,
        );
        return EXIT_ERROR;
      }
      return EXIT_USAGE;
    }

    // Gate is green: stub files may now appear on disk.
    const written = applyMaskPlan(plan);

    let backup: string | null = null;
    let sha256After = target.sha256;
    if (patchChanged) {
      const commit = commitPatch(target.patchPath, applied.text, {
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.rename === undefined ? {} : { rename: options.rename }),
      });
      backup = commit.backup;
      sha256After = commit.sha256After;
    } else {
      sha256After = sha256File(target.patchPath);
    }

    const fileDiff = unifiedDiff(beforeText, applied.text, {
      fromFile: `${target.patchPath} (current)`,
      toFile: `${target.patchPath} (new)`,
    });
    const changed = patchChanged || written.changedFiles > 0;

    if (format === 'json') {
      writeOut(
        JSON.stringify(
          {
            dryRun: false,
            applied: changed,
            patchChanged,
            profile: options.profile,
            preset,
            target: target.patchPath,
            maskDir: plan.maskDir,
            candidates: { total: plan.candidates.length, bySource: sourceCounts(plan), roots: plan.roots },
            officeOrigin: plan.officeOrigin,
            allow: plan.allow,
            deny: plan.deny,
            stubs: {
              created: written.created,
              updated: written.updated,
              removed: written.removed,
              unchanged: plan.counts.unchanged,
            },
            changedFiles: written.changedFiles,
            customSkillDirs: { before: plan.currentDirs, after: plan.nextDirs, changed: plan.dirsChanged },
            gate: {
              dumpConfig: validation.gate.dumpConfig,
              dumpConfigSchema: validation.gate.dumpConfigSchema,
              treeRows: validation.gate.treeRows,
            },
            ops: applied.outcomes,
            backup,
            sha256Before: target.sha256,
            sha256After,
            fileDiff: fileDiff === '' ? null : fileDiff,
            notes: plan.notes,
          },
          null,
          2,
        ),
      );
      return EXIT_OK;
    }

    printPlanBody(plan, true);
    writeOut('');
    writeOut('ops');
    writeOut(renderOutcomes(applied.outcomes));
    writeOut('');
    writeOut('file diff');
    writeOut(fileDiff === '' ? '(нет изменений: customSkillDirs уже в нужном состоянии)' : fileDiff);
    writeOut('');
    writeOut('gate');
    writeOut(`gate.dumpConfig        ${validation.gate.dumpConfig}`);
    writeOut(`gate.dumpConfigSchema  ${validation.gate.dumpConfigSchema}`);
    for (const note of validation.diagnostics) writeOut(`gate.note              ${note}`);
    writeOut('');
    writeOut(`created stubs ${String(written.created.length)}`);
    writeOut(`updated stubs ${String(written.updated.length)}`);
    writeOut(`removed stubs ${String(written.removed.length)}`);
    writeOut(`changed files ${String(written.changedFiles)}`);
    writeOut(`applied       ${changed ? 'yes' : 'no (идемпотентный повтор: ни файла, ни патча)'}`);
    writeOut(`backup        ${backup ?? '—'}`);
    writeOut(`sha256Before  ${target.sha256 ?? '—'}`);
    writeOut(`sha256After   ${sha256After ?? '—'}`);
    return EXIT_OK;
  } catch (error) {
    return reportError(error);
  }
}

/** Exported for the CLI help and for tests that assert the mask directory layout. */
export function describeMaskTarget(profileDir: string, preset: string): string {
  return maskDirFor(profileDir, preset);
}

/** Convenience for callers that only need the path of one stub. */
export function maskPath(profileDir: string, preset: string, name: string): string {
  return path.join(maskDirFor(profileDir, preset), name, 'SKILL.md');
}
