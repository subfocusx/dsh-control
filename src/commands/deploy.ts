/**
 * `plan deploy` / `apply deploy` — the full tool-mask deployment.
 *
 * `plan deploy` is strictly read-only and works on the live profile by default
 * (`--target-copy` is optional and only redirects the *read*):
 *
 *   1. reads the profile patch and plans the skill masks of four presets;
 *   2. builds the candidate patch in memory (one host row + four
 *      `customSkillDirs` changes) and prints its unified diff;
 *   3. composes the tree before/after on a throwaway mirror and prints the
 *      per-preset row diff;
 *   4. prints the expected tool/token effect (labelled as stand acceptance
 *      numbers, never as a measurement of this run), the risks and the rollback.
 *
 * `apply deploy` does what the plan says and nothing else: install the plugin
 * package, run the validation gate on a mirror, commit the patch atomically with
 * a backup, then write the stub files. Any failure restores what this command
 * already did; the installed package is reported with its exact removal command
 * instead of being removed automatically.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  composeProfile,
  defaultRunEngine,
  resolveEnginePath,
  type ComposeResult,
  type EngineRun,
  type EngineRunResult,
  type Row,
} from '../lib/compose.ts';
import { unifiedDiff } from '../lib/diff.ts';
import {
  DEPLOY_EXPECTED,
  DEPLOY_EXPECTED_SOURCE,
  DEPLOY_MASKED_PRESETS,
  DEPLOY_PLUGIN_DIR,
  DEPLOY_PLUGIN_PACKAGE,
  DEPLOY_PLUGIN_ROW_ID,
  DeployError,
  deployNotDoing,
  deployOps,
  deployRisks,
  deployRollback,
  globalFacts,
  planDeployMasks,
  pnpmErrorCode,
  pnpmInstallHints,
  presetDiffs,
  presetStates,
  readPolicyState,
  tailText,
  type DeployGlobalFacts,
  type DeployMask,
  type DeployPolicyState,
  type DeployPresetDiff,
} from '../lib/deploy.ts';
import { applyOps, type OpOutcome } from '../lib/ops.ts';
import { homeDir, resolveDshHome, type Env } from '../lib/paths.ts';
import { applyMaskPlan, type MaskWriteResult } from '../lib/skill-mask.ts';
import { resolveReadTarget, resolveWriteTarget, TargetError } from '../lib/target.ts';
import { validatePatch, type ValidationResult } from '../lib/validate.ts';
import { commitPatch, restoreBackup, sha256File } from '../lib/write.ts';

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

export type PluginAddRunner = (input: {
  engine: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  timeoutMs: number;
}) => EngineRunResult;

export type DeployCommandOptions = {
  profile: string;
  /** Optional for `plan deploy` (read-only); required for `apply deploy`. */
  targetCopy: string | null;
  iKnow?: boolean;
  format?: 'table' | 'json';
  env?: Env;
  /** Plugin package directory; defaults to `<repo>/plugin`. */
  pluginSource?: string;
  /**
   * Extra pnpm flags appended after the package argument of
   * `dsh plugin --profile <p> add <pkg>` (e.g. `--store-dir=<path>`).
   *
   * pnpm v12 ignores `.npmrc`/`npm_config_*` here, so a copy outside `$HOME`
   * can only be installed with CLI flags.
   */
  pnpmFlags?: string[];
  now?: () => Date;
  /** Test seams, same shape as the write-layer commands. */
  enginePath?: string | null;
  runEngine?: EngineRun;
  runPluginAdd?: PluginAddRunner;
  tmpDir?: string;
  timeoutMs?: number;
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
    error instanceof DeployError ||
    error instanceof TargetError ||
    (error instanceof Error &&
      (error.name === 'OpError' || error.name === 'YamlError' || error.name === 'MaskError'))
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

/* ------------------------------------------------------------------- inputs */

function pluginSourcePath(pluginSource: string | undefined): string {
  if (pluginSource !== undefined && pluginSource.trim().length > 0) return path.resolve(pluginSource);
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', DEPLOY_PLUGIN_DIR);
}

/**
 * The install command as it is printed and executed.
 *
 * pnpm flags go **after** the package argument: `pnpm add <pkg> --store-dir=…`
 * keeps `<pkg>` as the only positional argument and is accepted by pnpm.
 */
export function pluginAddCommand(profile: string, pluginSource: string, pnpmFlags: string[] = []): string {
  return [`dsh plugin --profile ${profile} add ${pluginSource}`, ...pnpmFlags].join(' ');
}

function composePair(
  options: DeployCommandOptions,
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
  return {
    before: composeProfile({ ...base, patchText: beforeText }),
    after: composeProfile({ ...base, patchText: afterText }),
  };
}

/* ------------------------------------------------------------------ reports */

type DeployStep = {
  id: string;
  title: string;
  details: string[];
  /** The command this step runs, when it runs one. */
  command?: string;
  changes?: string;
};

function buildSteps(options: {
  profile: string;
  pluginSource: string;
  masks: DeployMask[];
  policyBefore: DeployPolicyState;
  pnpmFlags?: string[];
}): DeployStep[] {
  const pnpmFlags = options.pnpmFlags ?? [];
  const steps: DeployStep[] = [
    {
      id: 'install-package',
      title: `установка пакета плагина ${DEPLOY_PLUGIN_PACKAGE}`,
      command: pluginAddCommand(options.profile, options.pluginSource, pnpmFlags),
      details: [
        'выполняет apply deploy; сам план ничего не устанавливает',
        'изменяет package.json (dependencies + dsh.profile.bundles) и node_modules профиля',
        'идемпотентно: если пакет уже в зависимостях и в node_modules, шаг пропускается',
        pnpmFlags.length > 0
          ? `pnpm-флаги (после пути пакета): ${pnpmFlags.join(' ')}`
          : 'pnpm-флаги не заданы: pnpm возьмёт store по умолчанию ($HOME/.local/share/pnpm/store, ' +
            'а для копии вне $HOME — рядом с копией, что даёт ERR_PNPM_UNEXPECTED_STORE); ' +
            'обход — --pnpm-flag=--store-dir=<store> --pnpm-flag=--package-import-method=copy',
      ],
      changes: 'package.json, node_modules',
    },
    {
      id: 'host-row',
      title: `вставка хост-строки ${DEPLOY_PLUGIN_ROW_ID} верхнего уровня`,
      details: [
        options.policyBefore.present
          ? 'строка tool-visibility в патче уже есть: сравнивается с целевой (та же — «уже так», другая — конфликт)'
          : 'строки tool-visibility в патче нет: будет добавлена в конец файла, не внутри пресета',
        `name: ${DEPLOY_PLUGIN_PACKAGE} — это и есть монтаж: строка перекрывает config вставленной бандл-строки целиком`,
        `policies: ${DEPLOY_MASKED_PRESETS.join(', ')} → deny ["$mcp"]; chief — без политики`,
        'stripMcpPromptSection не задаётся → авто-режим: текст про MCP-ресурсы убирается тем же deny',
      ],
      changes: 'cordis.patch.yml (верхний уровень)',
    },
  ];

  for (const mask of options.masks) {
    const counts = mask.plan.counts;
    steps.push({
      id: `mask-${mask.preset}`,
      title: `маска скиллов ${mask.preset}: заглушки + customSkillDirs`,
      details: [
        `allow (текущий пул): ${mask.allow.join(', ')}`,
        `заглушек: создать ${String(counts.create)}, обновить ${String(counts.update)}, ` +
          `без изменений ${String(counts.unchanged)}, удалить ${String(counts.remove)}`,
        `customSkillDirs: [${(mask.plan.currentDirs ?? []).join(', ')}] → ` +
          `[${mask.plan.nextDirs.join(', ')}]`,
        'каталог заглушек ставится первым: внутри провайдера решает порядок (first-wins)',
      ],
      changes: `${mask.plan.maskDir} + cordis.patch.yml (customSkillDirs)`,
    });
  }

  steps.push({
    id: 'not-doing',
    title: 'чего деплой не делает',
    details: deployNotDoing(),
  });

  return steps;
}

function renderSteps(steps: DeployStep[]): string {
  const lines: string[] = [];
  steps.forEach((step, index) => {
    lines.push(`${String(index + 1)}. ${step.id}  ${step.title}`);
    for (const detail of step.details) lines.push(`   ${detail}`);
    if (step.command !== undefined) lines.push(`   команда: ${step.command}`);
  });
  return lines.join('\n');
}

function renderStubSummary(masks: DeployMask[]): string {
  const lines: string[] = [];
  for (const mask of masks) {
    const counts = mask.plan.counts;
    lines.push(
      `${mask.preset.padEnd(11)}будет создано ${String(counts.create)} ${filesWord(counts.create)} в ${mask.plan.maskDir}/ ` +
        `(update ${String(counts.update)}, unchanged ${String(counts.unchanged)}, remove ${String(counts.remove)})`,
    );
    const names = mask.plan.stubs.filter((stub) => stub.state !== 'unchanged').map((stub) => stub.name);
    if (names.length > 0) lines.push(`${' '.repeat(11)}${names.join(', ')}`);
  }
  return lines.join('\n');
}

function numberText(value: { before: number; after: number }): string {
  return `${String(value.before)} → ${String(value.after)}`;
}

/** Russian plural for "файл": 1 файл, 2 файла, 5 файлов. */
function filesWord(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'файл';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'файла';
  return 'файлов';
}

function renderTreeDiff(options: {
  diffs: DeployPresetDiff[];
  source: string;
  globalBefore: DeployGlobalFacts;
  globalAfter: DeployGlobalFacts;
}): string {
  const lines: string[] = [];
  lines.push(
    `global      dsh-mcp-client rows ${String(options.globalBefore.mcpClientRows)} → ` +
      `${String(options.globalAfter.mcpClientRows)}; ` +
      `mcp-manager: ${options.globalAfter.mcpManagerRows.join(', ') || '—'} (глобальная строка, не меняется)`,
  );
  for (const diff of options.diffs) {
    if (!diff.found) {
      lines.push(`${diff.preset.padEnd(11)}пресет не найден в собранном дереве`);
      continue;
    }
    lines.push(diff.preset);
    if (diff.unchanged) {
      lines.push(
        `  без изменений (tool rows ${numberText(diff.toolRows)}, policy —, customSkillDirs прежний)`,
      );
      continue;
    }
    lines.push(`  tool rows        ${numberText(diff.toolRows)}`);
    lines.push(`  plugin rows      ${numberText(diff.pluginRows)}`);
    lines.push(
      `  dsh-mcp-client   ${numberText(diff.mcpClientRows)} (в пресетах строк нет: MCP даёт глобальная строка)`,
    );
    for (const dir of diff.skillDirsBefore) lines.push(`  customSkillDirs   ${dir}`);
    for (const dir of diff.addedDirs) lines.push(`                  + ${dir} (первым)`);
    for (const dir of diff.removedDirs) lines.push(`                  - ${dir}`);
    lines.push(`  policy           ${diff.policyBefore ?? '—'} → ${diff.policyAfter ?? '—'}`);
  }
  lines.push(`source      ${options.source}`);
  return lines.join('\n');
}

function renderExpected(): string {
  const rows: string[][] = [['PRESET', 'TOOLS', 'TOKENS', 'Δ TOKENS']];
  const presets = [...DEPLOY_MASKED_PRESETS, 'chief'];
  for (const preset of presets) {
    const effect = DEPLOY_EXPECTED[preset];
    if (effect === undefined) continue;
    const delta = effect.tokens.before - effect.tokens.after;
    rows.push([
      preset,
      numberText(effect.tools),
      `${effect.tokens.before.toLocaleString('ru-RU')} → ${effect.tokens.after.toLocaleString('ru-RU')}`,
      delta === 0 ? (effect.note ?? '0') : `−${delta.toLocaleString('ru-RU')}`,
    ]);
  }
  const widths = rows[0].map((cell, index) =>
    Math.max(cell.length, ...rows.map((row) => (row[index] ?? '').length)),
  );
  const pad = (value: string, width: number): string => value + ' '.repeat(Math.max(0, width - value.length));
  const table = rows
    .map((row) => row.map((cell, index) => pad(cell, widths[index])).join('  '))
    .join('\n');
  return `${table}\n${DEPLOY_EXPECTED_SOURCE}\n` +
    'числа — схемы инструментов; маска скиллов дополнительно сокращает каталог скиллов, в эти числа она не входит';
}

function renderOutcomes(outcomes: OpOutcome[]): string {
  return outcomes.map((outcome) => `${outcome.status}  ${outcome.op}  ${outcome.target}`).join('\n');
}

/**
 * Notes for the plan, without repeating the compose source line (it is printed
 * in the tree-diff header) and with an explicit explanation of why the host row
 * is not in the composed tree yet.
 */
function planNotes(
  maskNotes: string[],
  beforeDiagnostics: string[],
  afterDiagnostics: string[],
  options: { mounted: boolean },
): string[] {
  const engineNotes = [...new Set([...beforeDiagnostics, ...afterDiagnostics])].filter(
    (note) => !note.startsWith('источник: composed'),
  );
  const notes = [...new Set([...maskNotes, ...engineNotes])];
  if (!options.mounted) {
    notes.push(
      `строка "${DEPLOY_PLUGIN_ROW_ID}" в собранном дереве пока отсутствует: пакет не установлен, ` +
        'и лоадер пропускает перекрывающую строку. Её монтаж проверяет apply deploy по --dump-config ' +
        'после установки пакета',
    );
  }
  return notes;
}

/* --------------------------------------------------------------------- plan */

export function runPlanDeploy(options: DeployCommandOptions): number {
  const env = options.env ?? process.env;
  const format = options.format ?? 'table';

  try {
    const target = resolveReadTarget({
      profile: options.profile,
      ...(options.env === undefined ? {} : { env: options.env }),
      targetCopy: options.targetCopy,
    });
    const beforeText = fs.readFileSync(target.patchPath, 'utf8');
    const shaBefore = sha256File(target.patchPath);

    const masks = planDeployMasks({
      patchText: beforeText,
      profile: options.profile,
      profileDir: target.dir,
      env,
      ...(options.enginePath === undefined ? {} : { enginePath: options.enginePath }),
    });
    const ops = deployOps(masks.masks);
    const applied = applyOps(beforeText, ops, { label: target.patchPath });
    if (!applied.ok) {
      for (const outcome of applied.outcomes) {
        if (outcome.status === 'error') {
          writeErr(`error: ${outcome.op} (${outcome.target}): ${outcome.message ?? 'ошибка'}`);
        }
      }
      return EXIT_USAGE;
    }
    const afterText = applied.text;

    const fileDiff = unifiedDiff(beforeText, afterText, {
      fromFile: `${target.patchPath} (current)`,
      toFile: `${target.patchPath} (planned)`,
    });

    const { before, after } = composePair(options, target.dir, beforeText, afterText);
    const policyBefore = readPolicyState(beforeText);
    const policyAfter = readPolicyState(afterText);
    const diffs = presetDiffs({
      before: presetStates(before.tree),
      after: presetStates(after.tree),
      policyBefore,
      policyAfter,
    });

    const steps = buildSteps({
      profile: options.profile,
      pluginSource: pluginSourcePath(options.pluginSource),
      masks: masks.masks,
      policyBefore,
      ...(options.pnpmFlags === undefined ? {} : { pnpmFlags: options.pnpmFlags }),
    });
    const risks = deployRisks({
      patchPath: target.patchPath,
      pluginSource: pluginSourcePath(options.pluginSource),
    });
    const rollback = deployRollback({
      profile: options.profile,
      patchPath: target.patchPath,
      maskDirs: masks.masks.map((mask) => mask.plan.maskDir),
    });

    // Read-only proof: the plan itself must not have changed the patch.
    const readOnly = sha256File(target.patchPath) === shaBefore;

    if (format === 'json') {
      writeOut(
        JSON.stringify(
          {
            command: 'plan deploy',
            applied: false,
            readOnly,
            profile: options.profile,
            target: target.patchPath,
            live: target.live,
            sha256Before: shaBefore,
            sha256After: sha256File(target.patchPath),
            plugin: {
              package: DEPLOY_PLUGIN_PACKAGE,
              rowId: DEPLOY_PLUGIN_ROW_ID,
              source: pluginSourcePath(options.pluginSource),
            },
            pnpm: { flags: options.pnpmFlags ?? [] },
            steps,
            notDoing: deployNotDoing(),
            ops: applied.outcomes,
            fileDiff: fileDiff === '' ? null : fileDiff,
            stubs: masks.masks.map((mask) => ({
              preset: mask.preset,
              dir: mask.plan.maskDir,
              allow: mask.allow,
              deny: mask.plan.deny,
              counts: mask.plan.counts,
              create: mask.plan.stubs.filter((stub) => stub.state === 'create').map((stub) => stub.name),
              customSkillDirs: { before: mask.plan.currentDirs, after: mask.plan.nextDirs },
              poolHidden: mask.poolHidden,
            })),
            tree: {
              sourceAfter: after.source,
              sourceBefore: before.source,
              global: { before: globalFacts(before.tree), after: globalFacts(after.tree) },
              presets: diffs,
            },
            expected: {
              source: DEPLOY_EXPECTED_SOURCE,
              presets: DEPLOY_EXPECTED,
            },
            risks,
            rollback,
            notes: [...masks.notes, ...before.diagnostics, ...after.diagnostics],
          },
          null,
          2,
        ),
      );
      return readOnly ? EXIT_OK : EXIT_ERROR;
    }

    writeOut(`profile      ${options.profile}`);
    writeOut(
      `target       ${target.patchPath}${target.live ? ' (LIVE, только чтение)' : ' (копия профиля)'}`,
    );
    writeOut('mode         plan (ничего не записано; запись только через apply deploy)');
    writeOut(`plugin       ${DEPLOY_PLUGIN_PACKAGE} ← ${pluginSourcePath(options.pluginSource)} (не установлен планом)`);
    writeOut(
      `pnpm flags   ${
        (options.pnpmFlags ?? []).length > 0
          ? (options.pnpmFlags ?? []).join(' ')
          : 'не заданы (pnpm возьмёт store по умолчанию; для копии вне $HOME добавьте --pnpm-flag=--store-dir=<store> --pnpm-flag=--package-import-method=copy)'
      }`,
    );
    writeOut(`policy row   id: ${DEPLOY_PLUGIN_ROW_ID}, name: ${DEPLOY_PLUGIN_PACKAGE}`);
    writeOut(`sha256       ${shaBefore ?? '—'} (до и после плана должен совпасть)`);
    writeOut('');
    writeOut('steps');
    writeOut(renderSteps(steps));
    writeOut('');
    writeOut('ops');
    writeOut(renderOutcomes(applied.outcomes));
    writeOut('');
    writeOut('file diff');
    writeOut(fileDiff === '' ? '(нет изменений: патч уже в целевом состоянии)' : fileDiff);
    writeOut('');
    writeOut('stub files (сводка, файлы планом не создаются)');
    writeOut(renderStubSummary(masks.masks));
    writeOut('');
    writeOut('tree diff (собранное дерево движка, до/после)');
    writeOut(
      renderTreeDiff({
        diffs,
        source: `${after.source}, движок ${after.engine ?? 'не найден'}`,
        globalBefore: globalFacts(before.tree),
        globalAfter: globalFacts(after.tree),
      }),
    );
    writeOut('');
    writeOut('expected effect (не замер этого прогона)');
    writeOut(renderExpected());
    writeOut('');
    writeOut('risks');
    for (const risk of risks) writeOut(`- ${risk}`);
    writeOut('');
    writeOut('rollback');
    for (const line of rollback) writeOut(`- ${line}`);
    writeOut('');
    for (const note of planNotes(masks.notes, before.diagnostics, after.diagnostics, {
      mounted: after.tree.some((row) => row !== null && typeof row === 'object' && row['id'] === DEPLOY_PLUGIN_ROW_ID),
    })) {
      writeOut(`note         ${note}`);
    }
    writeOut(`readOnly     ${readOnly ? 'yes (sha256 патча до/после совпадает)' : 'NO: файл изменился во время плана'}`);
    return readOnly ? EXIT_OK : EXIT_ERROR;
  } catch (error) {
    return reportError(error);
  }
}

/* -------------------------------------------------------------------- apply */

function pluginInstalled(profileDir: string): boolean {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, unknown>;
    };
    const dependency = manifest.dependencies?.[DEPLOY_PLUGIN_PACKAGE];
    if (typeof dependency !== 'string') return false;
    return fs.existsSync(path.join(profileDir, 'node_modules', DEPLOY_PLUGIN_PACKAGE, 'package.json'));
  } catch {
    return false;
  }
}

/**
 * `$DSH_HOME` whose `profiles/<profile>` **is** the write target.
 *
 * `dsh plugin --profile <p> add` resolves the profile from `$DSH_HOME`, so a
 * copy must live at `<root>/profiles/<profile>`; anything else would install the
 * package into a different profile.
 */
function dshHomeForProfileDir(profileDir: string): string | null {
  const resolved = path.resolve(profileDir);
  const parent = path.dirname(resolved);
  return path.basename(parent) === 'profiles' ? path.dirname(parent) : null;
}

function childEnvironment(env: Env, dshHome: string | null): Record<string, string> {
  const childEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries({ ...process.env, ...env })) {
    if (typeof value === 'string' && !key.startsWith('DSH_CONTROL_')) childEnv[key] = value;
  }
  if (dshHome !== null) childEnv.DSH_HOME = dshHome;
  const dshBin = path.join(resolveDshHome(env), 'bin');
  if (fs.existsSync(dshBin)) {
    const current = childEnv.PATH ?? '';
    childEnv.PATH = current.length === 0 ? dshBin : `${dshBin}${path.delimiter}${current}`;
  }
  childEnv.HOME = homeDir(env);
  return childEnv;
}

/** `dsh plugin --profile <p> add <dir>`: pnpm inside the profile, never a boot. */
function installPlugin(options: {
  profile: string;
  profileDir: string;
  dshHome: string | null;
  pluginSource: string;
  env: Env;
  enginePath?: string | null;
  run?: PluginAddRunner;
  timeoutMs: number;
  /** Extra pnpm flags, appended after the package argument. */
  pnpmFlags?: string[];
}): EngineRunResult {
  const engine = options.enginePath === undefined ? resolveEnginePath(options.env) : options.enginePath;
  if (engine === null) {
    throw new DeployError(
      'ENGINE_NOT_FOUND',
      'движок DSH не найден: `dsh plugin add` запустить нечем (укажите DSH_CONTROL_ENGINE)',
    );
  }
  const args = [
    'plugin',
    '--profile',
    options.profile,
    'add',
    options.pluginSource,
    ...(options.pnpmFlags ?? []),
  ];
  const run = options.run ?? defaultRunEngine;
  return run({
    engine,
    args,
    env: childEnvironment(options.env, options.dshHome),
    cwd: options.profileDir,
    timeoutMs: options.timeoutMs,
  });
}

export function runApplyDeploy(options: DeployCommandOptions): number {
  const env = options.env ?? process.env;
  const format = options.format ?? 'table';
  const timeoutMs = options.timeoutMs ?? 600_000;

  try {
    const target = resolveWriteTarget({
      profile: options.profile,
      ...(options.env === undefined ? {} : { env: options.env }),
      targetCopy: options.targetCopy,
      iKnow: options.iKnow === true,
    });
    const beforeText = fs.readFileSync(target.patchPath, 'utf8');
    const packagePath = path.join(target.dir, 'package.json');
    const packageBefore = sha256File(packagePath);
    const pluginSource = pluginSourcePath(options.pluginSource);

    const masks = planDeployMasks({
      patchText: beforeText,
      profile: options.profile,
      profileDir: target.dir,
      env,
      ...(options.enginePath === undefined ? {} : { enginePath: options.enginePath }),
    });
    const applied = applyOps(beforeText, deployOps(masks.masks), { label: target.patchPath });
    if (!applied.ok) {
      for (const outcome of applied.outcomes) {
        if (outcome.status === 'error') {
          writeErr(`error: ${outcome.op} (${outcome.target}): ${outcome.message ?? 'ошибка'}`);
        }
      }
      return EXIT_USAGE;
    }
    const afterText = applied.text;
    const patchChanged = afterText !== beforeText;

    const steps: string[] = [];
    let installed = pluginInstalled(target.dir);
    const dshHome = dshHomeForProfileDir(target.dir);
    if (!installed && dshHome === null) {
      throw new DeployError(
        'TARGET_NOT_UNDER_PROFILES',
        `каталог ${target.dir} не имеет формы <root>/profiles/<profile>: ` +
          '`dsh plugin` поставит пакет в другой профиль. Скопируйте так: ' +
          `mkdir -p <root>/profiles && cp -a ${target.dir} <root>/profiles/web и повторите с --target-copy <root>/profiles/web`,
      );
    }
    const installRan = !installed;
    if (installed) {
      steps.push(`install      пропущен: ${DEPLOY_PLUGIN_PACKAGE} уже в зависимостях и node_modules`);
    } else {
      const install = installPlugin({
        profile: options.profile,
        profileDir: target.dir,
        dshHome,
        pluginSource,
        env,
        ...(options.enginePath === undefined ? {} : { enginePath: options.enginePath }),
        ...(options.runPluginAdd === undefined ? {} : { run: options.runPluginAdd }),
        ...(options.pnpmFlags === undefined ? {} : { pnpmFlags: options.pnpmFlags }),
        timeoutMs,
      });
      const output = `${install.stdout}${install.stderr}`.trim();
      if (install.error !== undefined || install.status !== 0) {
        const status = install.status === null || install.status === undefined ? '—' : String(install.status);
        const stderrTail = tailText(install.stderr.length > 0 ? install.stderr : install.stdout, 8);
        writeErr(
          `error: установка пакета не удалась: ${DEPLOY_PLUGIN_PACKAGE} НЕ установлен, патч не изменён ` +
            `(ни cordis.patch.yml, ни заглушки, ни бэкап), код возврата ${status}` +
            `${install.error === undefined ? '' : ` (${install.error})`}`,
        );
        const errorCode = pnpmErrorCode(output);
        if (errorCode !== null) writeErr(`error: pnpm: ${errorCode}`);
        if (stderrTail.length > 0) {
          writeErr(`error: хвост pnpm (последние ${String(stderrTail.length)} строк):`);
          for (const line of stderrTail) writeErr(`  ${line}`);
        }
        writeErr(
          `error: повторить вручную: ${pluginAddCommand(options.profile, pluginSource, options.pnpmFlags ?? [])}`,
        );
        for (const hint of pnpmInstallHints({
          home: homeDir(env),
          output,
          profile: options.profile,
          pluginSource,
        })) {
          writeErr(`error: ${hint}`);
        }
        return EXIT_ERROR;
      }
      // Verify the effect instead of trusting the exit code.
      installed = pluginInstalled(target.dir);
      steps.push(
        `install      ${installed ? 'ok' : 'команда вернула 0, но пакета в node_modules нет'}: ` +
          pluginAddCommand(options.profile, pluginSource, options.pnpmFlags ?? []),
      );
      if (output.length > 0) {
        for (const line of output.split('\n').slice(-3)) steps.push(`             ${line}`);
      }
    }

    const validation: ValidationResult = validatePatch({
      profile: options.profile,
      profileDir: target.dir,
      patchText: afterText,
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.enginePath === undefined ? {} : { enginePath: options.enginePath }),
      ...(options.runEngine === undefined ? {} : { runEngine: options.runEngine }),
      ...(options.tmpDir === undefined ? {} : { tmpDir: options.tmpDir }),
      timeoutMs: Math.min(timeoutMs, 60_000),
    });

    const mounted =
      validation.ok &&
      validation.treeAfter !== null &&
      validation.treeAfter.some(
        (row: Row) => row !== null && typeof row === 'object' && row['id'] === DEPLOY_PLUGIN_ROW_ID,
      );

    if (!validation.ok || !mounted) {
      for (const note of validation.diagnostics) writeErr(`note: ${note}`);
      for (const error of validation.errors) writeErr(`gate: ${error}`);
      if (validation.ok && !mounted) {
        writeErr(
          `gate: строка "${DEPLOY_PLUGIN_ROW_ID}" не появилась в --dump-config: плагин установлен, но не смонтирован`,
        );
      }
      writeErr('error: гейт валидации не пройден: патч не изменён, заглушки не созданы');
      if (installed && !pluginInstalled(target.dir)) installed = false;
      if (installed) {
        writeErr(
          `error: пакет ${DEPLOY_PLUGIN_PACKAGE} установлен, но не откатывается автоматически: ` +
            `dsh plugin --profile ${options.profile} remove ${DEPLOY_PLUGIN_PACKAGE}`,
        );
      }
      return EXIT_USAGE;
    }

    let backup: string | null = null;
    let shaAfter = target.sha256;
    if (patchChanged) {
      const commit = commitPatch(target.patchPath, afterText, {
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.rename === undefined ? {} : { rename: options.rename }),
      });
      backup = commit.backup;
      shaAfter = commit.sha256After;
    } else {
      shaAfter = sha256File(target.patchPath);
    }

    let written: MaskWriteResult;
    try {
      written = applyMaskPlan(masks.masks[0].plan);
      for (const mask of masks.masks.slice(1)) {
        const result = applyMaskPlan(mask.plan);
        written = {
          created: [...written.created, ...result.created],
          updated: [...written.updated, ...result.updated],
          removed: [...written.removed, ...result.removed],
          changedFiles: written.changedFiles + result.changedFiles,
        };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      writeErr(`error: запись заглушек не удалась: ${message}`);
      if (backup !== null) {
        const restored = restoreBackup(target.patchPath, backup, {
          ...(options.rename === undefined ? {} : { rename: options.rename }),
        });
        shaAfter = restored.sha256After;
        writeErr(`error: патч возвращён из бэкапа: ${backup} (sha256 ${restored.sha256After})`);
      }
      writeErr(
        `error: возможные частично записанные заглушки: ${masks.masks
          .map((mask) => mask.plan.maskDir)
          .join(', ')} (патч на них не ссылается, можно удалить)`,
      );
      if (installed) {
        writeErr(
          `error: пакет ${DEPLOY_PLUGIN_PACKAGE} остаётся установленным: ` +
            `dsh plugin --profile ${options.profile} remove ${DEPLOY_PLUGIN_PACKAGE}`,
        );
      }
      return EXIT_ERROR;
    }

    const policyBefore = readPolicyState(beforeText);
    const policyAfter = readPolicyState(afterText);
    const diffs = presetDiffs({
      before: presetStates(validation.treeBefore ?? []),
      after: presetStates(validation.treeAfter ?? []),
      policyBefore,
      policyAfter,
    });
    const globalDiff = {
      before: globalFacts(validation.treeBefore ?? []),
      after: globalFacts(validation.treeAfter ?? []),
    };
    const fileDiff = unifiedDiff(beforeText, afterText, {
      fromFile: `${target.patchPath} (current)`,
      toFile: `${target.patchPath} (new)`,
    });
    const packageAfter = sha256File(packagePath);
    const rollback = deployRollback({
      profile: options.profile,
      patchPath: target.patchPath,
      maskDirs: masks.masks.map((mask) => mask.plan.maskDir),
    });

    if (format === 'json') {
      writeOut(
        JSON.stringify(
          {
            command: 'apply deploy',
            applied: patchChanged || written.changedFiles > 0,
            profile: options.profile,
            target: target.patchPath,
            live: target.live,
            plugin: { package: DEPLOY_PLUGIN_PACKAGE, installed, source: pluginSource },
            install: { ran: installRan, steps, pnpmFlags: options.pnpmFlags ?? [] },
            gate: {
              dumpConfig: validation.gate.dumpConfig,
              dumpConfigSchema: validation.gate.dumpConfigSchema,
              treeRows: validation.gate.treeRows,
              mounted,
            },
            ops: applied.outcomes,
            fileDiff: fileDiff === '' ? null : fileDiff,
            stubs: masks.masks.map((mask) => ({
              preset: mask.preset,
              dir: mask.plan.maskDir,
              allow: mask.allow,
              deny: mask.plan.deny,
            })),
            written,
            tree: {
              global: globalDiff,
              presets: diffs,
            },
            backup,
            sha256Before: target.sha256,
            sha256After: shaAfter,
            packageSha256Before: packageBefore,
            packageSha256After: packageAfter,
            rollback,
            notes: masks.notes,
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
    writeOut('steps executed');
    for (const line of steps) writeOut(line);
    writeOut('');
    writeOut('ops');
    writeOut(renderOutcomes(applied.outcomes));
    writeOut('');
    writeOut('file diff');
    writeOut(fileDiff === '' ? '(нет изменений: патч уже в целевом состоянии)' : fileDiff);
    writeOut('');
    writeOut('gate');
    writeOut(`gate.dumpConfig        ${validation.gate.dumpConfig}`);
    writeOut(`gate.dumpConfigSchema  ${validation.gate.dumpConfigSchema}`);
    writeOut(`gate.treeRows          ${validation.gate.treeRows === null ? '—' : String(validation.gate.treeRows)}`);
    writeOut(`gate.mounted           ${mounted ? 'yes (строка tool-visibility в --dump-config)' : 'no'}`);
    for (const note of validation.diagnostics) writeOut(`gate.note              ${note}`);
    writeOut('');
    writeOut('stub files');
    writeOut(`created       ${String(written.created.length)}`);
    writeOut(`updated       ${String(written.updated.length)}`);
    writeOut(`removed       ${String(written.removed.length)}`);
    writeOut('');
    writeOut('tree diff (собранное дерево движка, до/после)');
    writeOut(
      renderTreeDiff({
        diffs,
        source: validation.engine === null ? 'unknown' : `${validation.engine} --dump-config`,
        globalBefore: globalDiff.before,
        globalAfter: globalDiff.after,
      }),
    );
    writeOut('');
    writeOut(`applied       ${patchChanged || written.changedFiles > 0 ? 'yes' : 'no (идемпотентный повтор)'}`);
    writeOut(`backup        ${backup ?? '—'}`);
    writeOut(`sha256Before  ${target.sha256 ?? '—'}`);
    writeOut(`sha256After   ${shaAfter ?? '—'}`);
    writeOut(`package.json  ${packageBefore ?? '—'} → ${packageAfter ?? '—'}`);
    writeOut('');
    writeOut('rollback');
    for (const line of rollback) writeOut(`- ${line}`);
    for (const note of masks.notes) writeOut(`note          ${note}`);
    return EXIT_OK;
  } catch (error) {
    return reportError(error);
  }
}
