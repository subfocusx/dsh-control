/**
 * Deployment plan for the tool mask (`plan deploy` / `apply deploy`).
 *
 * One deployment does three things and nothing else:
 *
 *   1. installs the plugin package `dsh-tool-visibility` into the profile
 *      (`dsh plugin add <repo>/plugin`) — this changes `package.json` and
 *      `node_modules`, so it is not part of the atomic patch write;
 *   2. inserts **one host row** (`id: tool-visibility`) at the top level of the
 *      profile patch with the per-preset policies; the row targets the entry the
 *      plugin's own bundle layer inserts and replaces its `config` wholesale;
 *   3. gives four presets a skill mask: stub `SKILL.md` files under
 *      `<profile>/skill-masks/<preset>/` plus that directory **first** in
 *      `customSkillDirs`, with the preset's current pool preserved.
 *
 * `chief` is deliberately not masked (coordinator), the global `mcp-manager`
 * row and the MCP servers' env are not touched, and no service is restarted.
 *
 * The expected tool/token numbers below are **not measured by this run**: they
 * come from the live stand acceptance of 2026-11-30 (docs/plugin-acceptance.md,
 * docs/plugin-acceptance-mcp-full.md, evidence/*.json) and are labelled as such
 * everywhere they are printed.
 */

import path from 'node:path';

import { type Row } from './compose.ts';
import { declarePresets } from './presets.ts';
import {
  MaskError,
  buildCandidateCatalog,
  officeSkillCatalog,
  planMasks,
  readPresetSkillState,
  resolvePoolDir,
  type MaskPlan,
} from './skill-mask.ts';
import { declaredSkillRoots } from './skills-scan.ts';
import type { Env } from './paths.ts';
import type { WriteOp } from './ops.ts';
import { parseCordisYaml } from './yaml.ts';

/** npm package of the mask plugin. */
export const DEPLOY_PLUGIN_PACKAGE = 'dsh-tool-visibility';
/** Row id the plugin's bundle patch inserts; the profile row targets it. */
export const DEPLOY_PLUGIN_ROW_ID = 'tool-visibility';
/** Plugin directory inside this repository (the `dsh plugin add` argument). */
export const DEPLOY_PLUGIN_DIR = 'plugin';

/** Presets the MCP mask applies to. `chief` is intentionally absent. */
export const DEPLOY_MASKED_PRESETS = ['researcher', 'coder', 'analyst', 'tester'] as const;
/** Every preset the plan reports on. */
export const DEPLOY_REPORTED_PRESETS = ['researcher', 'coder', 'analyst', 'tester', 'chief'] as const;

/**
 * Skill allow-lists: exactly the current content of each preset's pool, so the
 * mask hides nothing the role already had.
 */
export const DEPLOY_ALLOW: Record<string, string[]> = {
  researcher: ['quick-research', 'universal-analysis'],
  coder: [
    'systematic-debugging',
    'stitch-mcp',
    'frontend-backend-link-check',
    'frontend-design',
    'plan-mod',
  ],
  analyst: ['universal-analysis', 'marketing-agentic-search-optimizer', 'google-ads-audit'],
  tester: [
    'systematic-debugging',
    'universal-testing',
    'frontend-backend-link-check',
    'responsive-visual-qa',
  ],
};

/** Measured tool/token effect of `deny: ["$mcp"]`, per preset. */
export type ExpectedEffect = {
  tools: { before: number; after: number };
  tokens: { before: number; after: number };
  note?: string;
};

/** Numbers from the stand acceptance, not from this run. */
export const DEPLOY_EXPECTED: Record<string, ExpectedEffect> = {
  researcher: { tools: { before: 218, after: 74 }, tokens: { before: 38452, after: 14626 } },
  coder: { tools: { before: 222, after: 78 }, tokens: { before: 39671, after: 15845 } },
  analyst: { tools: { before: 222, after: 78 }, tokens: { before: 39311, after: 15485 } },
  tester: { tools: { before: 225, after: 81 }, tokens: { before: 39910, after: 16085 } },
  chief: {
    tools: { before: 229, after: 229 },
    tokens: { before: 41418, after: 41418 },
    note: 'без политики: MCP остаётся',
  },
};

/** Where the expected numbers come from; printed next to them. */
export const DEPLOY_EXPECTED_SOURCE =
  'ожидаемые, из приёмки на стенде 2026-11-30 (docs/plugin-acceptance.md, ' +
  'docs/plugin-acceptance-mcp-full.md, evidence/plugin-acceptance*-2026-11-30.json): не замер этого прогона';

/** A deployment step failed before anything was written. */
export class DeployError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'DeployError';
    this.code = code;
  }
}

/* --------------------------------------------------------------- pnpm flags */

/** pnpm flag that points the install at an explicit content-addressable store. */
export const PNPM_STORE_FLAG = '--store-dir';
/** pnpm flag that copies instead of hard-linking from the store (cross-device safe). */
export const PNPM_IMPORT_METHOD_FLAG = '--package-import-method=copy';

/**
 * Ordinary pnpm store location under `$HOME`.
 *
 * pnpm keeps `~/.local/share/pnpm/store` on Linux; the deployment prints that
 * path in its bypass hint because a copy outside `$HOME` makes pnpm choose a
 * store next to the copy (`/tmp/.pnpm-store`) and abort with
 * `ERR_PNPM_UNEXPECTED_STORE`.
 */
export function defaultPnpmStore(home: string): string {
  return path.join(home, '.local', 'share', 'pnpm', 'store');
}

/**
 * pnpm error code of a failed install (`ERR_PNPM_UNEXPECTED_STORE`, …), or null.
 *
 * The code headline is the first thing pnpm prints and the first thing a tail
 * cut loses, so the deployment prints it separately from the stderr tail.
 */
export function pnpmErrorCode(output: string): string | null {
  const match = /ERR_PNPM_[A-Z0-9_]+/.exec(output);
  return match === null ? null : match[0];
}

/** Last `lines` non-empty lines of a text, without trailing whitespace. */
export function tailText(text: string, lines: number): string[] {
  const all = text
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  return all.slice(-Math.max(1, lines));
}

/**
 * Ready-to-paste bypass for a failed `pnpm` inside `dsh plugin add`.
 *
 * pnpm v12 in this mode ignores `.npmrc` and `npm_config_*` (the config comes
 * from `pnpm-workspace.yaml`), so the only workable bypass is CLI flags; editing
 * `pnpm-workspace.yaml` in a live profile is not acceptable. The
 * `XDG_RUNTIME_DIR` note is added only when the output shows the runtime/lock
 * symptom, so it does not become noise in every failure.
 */
export function pnpmInstallHints(options: { home: string; output: string; profile: string; pluginSource: string }): string[] {
  const store = defaultPnpmStore(options.home);
  const flags =
    `--pnpm-flag=${PNPM_STORE_FLAG}=${store} ` +
    `--pnpm-flag=${PNPM_IMPORT_METHOD_FLAG}`;
  const hints = [
    'подсказка: pnpm в этом режиме не читает .npmrc и npm_config_* (конфиг берётся из pnpm-workspace.yaml), ' +
      `поэтому store задаётся только флагами CLI: ${flags}`,
    `подсказка: та же установка с обходом: dsh plugin --profile ${options.profile} add ` +
      `${options.pluginSource} ${PNPM_STORE_FLAG} ${store} ${PNPM_IMPORT_METHOD_FLAG}`,
  ];
  if (/operation-lock|\/run\/user/.test(options.output)) {
    hints.push(
      'подсказка: в выводе есть operation-lock или /run/user — pnpm не смог взять runtime-каталог ' +
        'пользователя; задайте XDG_RUNTIME_DIR=<каталог, куда есть запись> (например, ' +
        '$HOME/.cache/xdg-runtime) или запустите установку из обычной сессии пользователя',
    );
  }
  return hints;
}

/* ------------------------------------------------------------------- policy */

/** The host row: one row mounts the plugin and carries every policy. */
export function deployPolicyRow(): Record<string, unknown> {
  const policies: Record<string, unknown> = {};
  for (const preset of DEPLOY_MASKED_PRESETS) policies[preset] = { deny: ['$mcp'] };
  return { id: DEPLOY_PLUGIN_ROW_ID, name: DEPLOY_PLUGIN_PACKAGE, config: { policies } };
}

/** Policy state of one patch text, for the before/after columns. */
export type DeployPolicyState = {
  /** The host row is declared (as a bare entry or inside an `insert:` list). */
  present: boolean;
  /** `name` of the declared row, when it has one. */
  name: string | null;
  /** `config.policies` as declared, or null. */
  policies: Record<string, unknown> | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Read the `tool-visibility` row of a patch text without evaluating anything. */
export function readPolicyState(patchText: string): DeployPolicyState {
  let parsed: unknown;
  try {
    parsed = parseCordisYaml(patchText, { label: 'профильный патч' }).value;
  } catch {
    return { present: false, name: null, policies: null };
  }
  if (!Array.isArray(parsed)) return { present: false, name: null, policies: null };

  const consider = (row: unknown): DeployPolicyState | null => {
    if (!isRecord(row) || row['id'] !== DEPLOY_PLUGIN_ROW_ID) return null;
    const config = isRecord(row['config']) ? row['config'] : {};
    const policies = isRecord(config['policies']) ? config['policies'] : null;
    return {
      present: true,
      name: typeof row['name'] === 'string' ? row['name'] : null,
      policies,
    };
  };

  for (const entry of parsed) {
    if (!isRecord(entry)) continue;
    const direct = consider(entry);
    if (direct !== null) return direct;
    if (Array.isArray(entry['insert'])) {
      for (const row of entry['insert']) {
        const found = consider(row);
        if (found !== null) return found;
      }
    }
  }
  return { present: false, name: null, policies: null };
}

/** Compact one-line rendering of one policy entry, or null. */
export function formatPolicy(policy: unknown): string | null {
  if (!isRecord(policy)) return null;
  const parts: string[] = [];
  for (const key of ['allow', 'deny', 'stripMcpPromptSection', 'onUnknown']) {
    if (policy[key] === undefined) continue;
    parts.push(`${key} ${JSON.stringify(policy[key])}`);
  }
  return parts.length === 0 ? '{}' : parts.join(', ');
}

/* -------------------------------------------------------------------- masks */

/** One preset's mask as planned, with the drift report for its allow-list. */
export type DeployMask = {
  preset: string;
  allow: string[];
  plan: MaskPlan;
  /** Names the pool publishes that the allow-list does not cover (they get hidden). */
  poolHidden: string[];
  /** Allow names that no preset pool publishes (they come from a default root). */
  allowOutsidePool: string[];
};

export type DeployMasksResult = {
  masks: DeployMask[];
  notes: string[];
};

/**
 * Plan the skill masks for the four masked presets.
 *
 * The allow-list is the declared one, and a drift between it and the pool is
 * reported instead of silently accepted: a name added to the pool later would be
 * hidden by the mask, which is exactly what "равно текущему пулу" must prevent.
 */
export function planDeployMasks(options: {
  patchText: string;
  profile: string;
  profileDir: string;
  env: Env;
  enginePath?: string | null;
}): DeployMasksResult {
  const office = officeSkillCatalog({
    env: options.env,
    profile: options.profile,
    ...(options.enginePath === undefined ? {} : { enginePath: options.enginePath }),
  });
  const masks: DeployMask[] = [];
  const notes: string[] = [];

  for (const preset of DEPLOY_MASKED_PRESETS) {
    const allow = [...DEPLOY_ALLOW[preset]].sort((left, right) => left.localeCompare(right));
    const state = readPresetSkillState(options.patchText, preset);
    if (!state.found) {
      throw new DeployError('PRESET_NOT_FOUND', `пресет "${preset}" не найден в патче: деплой неоднозначен`);
    }
    if (state.unresolved.length > 0) {
      throw new DeployError(
        'POOL_UNRESOLVED',
        `у пресета "${preset}" customSkillDirs содержит !!js (${state.unresolved.join(', ')}): ` +
          'пул известен только в рантайме, маска по нему не строится',
      );
    }

    const catalog = buildCandidateCatalog({
      poolDirs: state.dirs ?? [],
      env: options.env,
      profileDir: options.profileDir,
      includeDefaultRoots: state.includeDefaultRoots,
      office,
    });

    const plan = planMasks({
      profile: options.profile,
      preset,
      profileDir: options.profileDir,
      allow,
      candidates: catalog.candidates,
      roots: catalog.roots,
      currentDirs: state.dirs,
      skillFilesystemRow: state.hasRow ? 'present' : 'absent',
      officeOrigin: office.origin,
      env: options.env,
      notes: [],
    });

    const allowSet = new Set(allow);
    // After a deployment the preset's `customSkillDirs` starts with
    // `<profile>/skill-masks/<preset>`, a directory this tool fills with stubs on
    // purpose. Scanning it as a pool would report every stub as drift ("pool has
    // names outside the allow-list") on every repeat run, so the drift check looks
    // at the real pools only: a name added to `skill-pools/<preset>` later must
    // still be reported, while the mask directory must never be.
    const maskDir = path.resolve(path.join(options.profileDir, 'skill-masks', preset));
    const driftDirs = (state.dirs ?? []).filter(
      (dir) => resolvePoolDir(dir, { profileDir: options.profileDir, env: options.env }) !== maskDir,
    );
    const driftCatalog =
      driftDirs.length === (state.dirs ?? []).length
        ? catalog
        : buildCandidateCatalog({
            poolDirs: driftDirs,
            env: options.env,
            profileDir: options.profileDir,
            includeDefaultRoots: false,
            office,
          });
    const poolHidden = driftCatalog.candidates
      .filter((candidate) => candidate.sources.includes('preset-pool') && !allowSet.has(candidate.name))
      .map((candidate) => candidate.name);
    const allowOutsidePool = allow.filter(
      (name) =>
        !driftCatalog.candidates.some(
          (candidate) => candidate.name === name && candidate.sources.includes('preset-pool'),
        ),
    );

    if (poolHidden.length > 0) {
      notes.push(
        `внимание: в пуле пресета "${preset}" есть имена вне allow-списка (${poolHidden.join(', ')}): ` +
          'маска их скроет. Обновите allow-список в src/lib/deploy.ts, если это не задумано',
      );
    }
    if (allowOutsidePool.length > 0) {
      notes.push(
        `allow "${preset}" содержит имена не из пула пресета (${allowOutsidePool.join(', ')}): ` +
          'они берутся из ~/.dsh/skills или ~/.agents/skills',
      );
    }
    notes.push(...plan.notes.filter((note) => !notes.includes(note)));

    masks.push({ preset, allow, plan, poolHidden, allowOutsidePool });
  }

  return { masks, notes };
}

/** Operations of one deployment, in the order the patch is changed. */
export function deployOps(masks: DeployMask[]): WriteOp[] {
  const ops: WriteOp[] = masks.map((mask) => ({
    op: 'setPresetSkillDirs',
    preset: mask.preset,
    dirs: mask.plan.nextDirs,
  }));
  ops.push({ op: 'addTopLevelPluginRow', row: deployPolicyRow() });
  return ops;
}

/* --------------------------------------------------------------------- tree */

/** Declared facts of one preset in one composed tree. */
export type DeployPresetState = {
  preset: string;
  found: boolean;
  pluginRows: number;
  toolRows: number;
  mcpClientRows: number;
  skillDirs: string[];
  skillDirsUnresolved: string[];
};

/** Composed-tree facts for the reported presets. */
export function presetStates(tree: Row[]): Map<string, DeployPresetState> {
  const declarations = new Map(declarePresets(tree).map((declaration) => [declaration.id, declaration]));
  const states = new Map<string, DeployPresetState>();
  for (const preset of DEPLOY_REPORTED_PRESETS) {
    const declaration = declarations.get(preset);
    if (declaration === undefined) {
      states.set(preset, {
        preset,
        found: false,
        pluginRows: 0,
        toolRows: 0,
        mcpClientRows: 0,
        skillDirs: [],
        skillDirsUnresolved: [],
      });
      continue;
    }
    const skillDirs: string[] = [];
    const skillDirsUnresolved: string[] = [];
    for (const config of declaration.skillConfigs) {
      const declared = declaredSkillRoots(config);
      skillDirs.push(...declared.custom);
      skillDirsUnresolved.push(...declared.unresolved);
    }
    states.set(preset, {
      preset,
      found: true,
      pluginRows: declaration.plugins.length,
      toolRows: declaration.toolRows.length,
      mcpClientRows: declaration.plugins.filter((plugin) => plugin.name === '@deepseek-ai/dsh-mcp-client').length,
      skillDirs,
      skillDirsUnresolved,
    });
  }
  return states;
}

/** Global MCP facts of a composed tree (rows, not per-preset plugins). */
export type DeployGlobalFacts = {
  mcpClientRows: number;
  mcpManagerRows: string[];
};

/** Count the MCP host rows, so "not changed" is a fact about the tree. */
export function globalFacts(tree: Row[]): DeployGlobalFacts {
  const walk = (rows: unknown, visit: (row: Row) => void): void => {
    if (!Array.isArray(rows)) return;
    for (const entry of rows) {
      if (!isRecord(entry)) continue;
      visit(entry);
      if (entry['group'] === true && Array.isArray(entry['config'])) walk(entry['config'], visit);
    }
  };
  let mcpClientRows = 0;
  const mcpManagerRows: string[] = [];
  walk(tree, (row) => {
    if (row['name'] === '@deepseek-ai/dsh-mcp-client') mcpClientRows += 1;
    if (row['name'] === '@deepseek-ai/dsh-mcp-manager') {
      mcpManagerRows.push(typeof row['id'] === 'string' ? row['id'] : '@deepseek-ai/dsh-mcp-manager');
    }
  });
  return { mcpClientRows, mcpManagerRows };
}

/** One preset's before/after row, as the plan prints it. */
export type DeployPresetDiff = {
  preset: string;
  found: boolean;
  toolRows: { before: number; after: number };
  pluginRows: { before: number; after: number };
  mcpClientRows: { before: number; after: number };
  skillDirsBefore: string[];
  skillDirsAfter: string[];
  addedDirs: string[];
  removedDirs: string[];
  policyBefore: string | null;
  policyAfter: string | null;
  /** Nothing relevant changed for this preset. */
  unchanged: boolean;
};

/** Build the per-preset before/after rows of the tree diff. */
export function presetDiffs(options: {
  before: Map<string, DeployPresetState>;
  after: Map<string, DeployPresetState>;
  policyBefore: DeployPolicyState;
  policyAfter: DeployPolicyState;
}): DeployPresetDiff[] {
  const diffs: DeployPresetDiff[] = [];
  for (const preset of DEPLOY_REPORTED_PRESETS) {
    const before = options.before.get(preset);
    const after = options.after.get(preset);
    const policyBefore = options.policyBefore.policies === null
      ? null
      : formatPolicy(options.policyBefore.policies[preset]);
    const policyAfter = options.policyAfter.policies === null
      ? null
      : formatPolicy(options.policyAfter.policies[preset]);

    const skillDirsBefore = before?.skillDirs ?? [];
    const skillDirsAfter = after?.skillDirs ?? [];
    const addedDirs = skillDirsAfter.filter((dir) => !skillDirsBefore.includes(dir));
    const removedDirs = skillDirsBefore.filter((dir) => !skillDirsAfter.includes(dir));

    const diff: DeployPresetDiff = {
      preset,
      found: after?.found ?? false,
      toolRows: { before: before?.toolRows ?? 0, after: after?.toolRows ?? 0 },
      pluginRows: { before: before?.pluginRows ?? 0, after: after?.pluginRows ?? 0 },
      mcpClientRows: { before: before?.mcpClientRows ?? 0, after: after?.mcpClientRows ?? 0 },
      skillDirsBefore,
      skillDirsAfter,
      addedDirs,
      removedDirs,
      policyBefore,
      policyAfter,
      unchanged: false,
    };
    diff.unchanged =
      diff.found &&
      diff.toolRows.before === diff.toolRows.after &&
      diff.pluginRows.before === diff.pluginRows.after &&
      diff.mcpClientRows.before === diff.mcpClientRows.after &&
      addedDirs.length === 0 &&
      removedDirs.length === 0 &&
      diff.skillDirsBefore.length === diff.skillDirsAfter.length &&
      policyBefore === policyAfter;
    diffs.push(diff);
  }
  return diffs;
}

/* ------------------------------------------------------------- text blocks */

/** What the plan deliberately does not do. */
export function deployNotDoing(): string[] {
  return [
    'chief: без политики и без маски — координатор видит MCP и весь свой пул скиллов',
    'глобальная строка mcp-manager и env MCP-серверов: не меняются, ни один сервер не выключается',
    'пресеты базы (standard, ptc, minimal, cordis) и другие профили: не трогаются',
    'dsh.service не перезапускается и сессии не завершаются этой командой',
    'stripMcpPromptSection не задаётся: остаётся авто-режим (true, потому что deny закрывает MCP)',
  ];
}

/** Risks of the deployment, as printed by the plan. */
export function deployRisks(options: { patchPath: string; pluginSource: string }): string[] {
  return [
    'установка пакета меняет package.json и node_modules профиля: это отдельный шаг вне атомарной ' +
      'записи патча, откат файла патча его не удаляет',
    'маска инструментов — рантайм-ограничение: она действует на агента с момента создания; ' +
      'уже открытые сессии сохраняют прежний набор до перезапуска или новой сессии',
    'маска скиллов — видимость, не безопасность: bash и чтение файлов её не заменяют; ' +
      'инструменты офиса монтируются отдельной строкой',
    `заглушки живут в ${options.patchPath.replace(/cordis\.patch\.yml$/, 'skill-masks/')}: ` +
      'при изменении мастер-каталога скиллов их надо перегенерировать повторным apply deploy',
    'гейт прогоняет --dump-config и --dump-config-schema на зеркале: пре-существующие ' +
      'диагностики схемы не блокируют, блокируют только новые',
    `источник плагина — ${options.pluginSource}; установка идёт через pnpm внутри профиля, ` +
      'ей нужен шим pnpm в PATH (иначе код 127), а цель установки обязана лежать как ' +
      '<root>/profiles/<profile> — иначе dsh plugin поставит пакет не в ту копию',
  ];
}

/** How to undo one deployment, as printed by the plan. */
export function deployRollback(options: {
  profile: string;
  patchPath: string;
  maskDirs: string[];
}): string[] {
  const lines = [
    `патч: бэкап создаётся в ${options.patchPath.replace(/cordis\.patch\.yml$/, 'backups/')} ` +
      'перед записью; откат — node src/cli.ts rollback --last --profile ' +
      `${options.profile} --target-copy <каталог профиля> (+ --i-know для живого)`,
    `пакет: dsh plugin --profile ${options.profile} remove ${DEPLOY_PLUGIN_PACKAGE}` +
      ' (снимает зависимость, бандл-слой и каталог из node_modules)',
  ];
  for (const dir of options.maskDirs) {
    lines.push(`заглушки: удалить ${dir} (или перегенерировать с другим allow-списком)`);
  }
  lines.push(
    'после откатa нужен перезапуск сервиса: рестарт dsh.service завершает текущие сессии; ' +
      'база сессий и история сохраняются, но незавершённый ход обрывается',
  );
  return lines;
}

/** Re-exported so callers do not have to import skill-mask for the error type. */
export { MaskError };
