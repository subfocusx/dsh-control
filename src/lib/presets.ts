/**
 * Preset extraction from a composed (or profile-only) tree.
 *
 * A preset is a plugin row named `@deepseek-ai/dsh-agent-preset`; its
 * `config.plugins[]` is the capability set (docs/v0-plan.md, package A). This
 * module reads only what the tree states:
 *
 *   skills  `@deepseek-ai/dsh-skill-filesystem` → `customSkillDirs`,
 *           `includeDefaultRoots`; presence of `@deepseek-ai/dsh-tool-skill`;
 *           `office*` skills are a host provider (`@deepseek-ai/dsh-skill-office`),
 *           never scanned from disk;
 *   tools   `@deepseek-ai/dsh-tool-*` rows, `tool-fs` flags, `tool-web.fetch`,
 *           `dsh-mcp-client` rows, any `restrict` config;
 *   model   `@deepseek-ai/dsh-tool-subagent` → `agentOptions` and
 *           `agentPreset`/`allowedAgentPresets`; a preset that nothing spawns
 *           falls back to the profile's `agent-default-model` row;
 *   isolation  groups carrying `isolate`.
 *
 * Nothing here invents values: absent facts stay `null` and get a note.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import { AGENT_PRESET_NAME, type Row } from './compose.ts';
import {
  resolveDshHome,
  resolveAgentsHome,
  resolveProfileDir,
  homeDir,
  type Env,
} from './paths.ts';
import {
  declaredSkillRoots,
  scanSkillRoots,
  type SkillScanRoot,
  type ScannedSkill,
} from './skills-scan.ts';
import { isJsExpr } from './yaml.ts';
import { collectMcpPolicies, collectMcpServers, mcpReportFor } from './mcp.ts';
import { catalogForPreset, collectSkillUniverse, type SkillUniverse } from './skill-catalog.ts';
import { measuredFor, type Ledger } from './ledger.ts';
import type {
  FsFlags,
  IsolationReport,
  ModelReport,
  ModelSpawn,
  PresetReport,
  ToolsReport,
} from './report.ts';

/** Package name of the office skill host provider. */
export const OFFICE_PROVIDER = '@deepseek-ai/dsh-skill-office';

/**
 * Skills published by `@deepseek-ai/dsh-skill-office` when its asset directory
 * cannot be read. Kept in sync with `SKILL_NAMES` in that package
 * (`dsh-skill-office/src/index.ts:11`).
 */
export const OFFICE_SKILL_FALLBACK = ['office', 'office-docx', 'office-pptx', 'office-xlsx'] as const;

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asConfig(row: Row): Record<string, unknown> | undefined {
  const config = row.config;
  return isRow(config) ? config : undefined;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Walk rows recursively, descending into `group: true` rows whose `config` is a
 * child row list. Preset plugin lists are passed as `rows` directly.
 */
export function walkRows(rows: unknown, visit: (row: Row) => void): void {
  if (!Array.isArray(rows)) return;
  for (const entry of rows) {
    if (!isRow(entry)) continue;
    visit(entry);
    if (entry.group === true && Array.isArray(entry.config)) walkRows(entry.config, visit);
  }
}

/**
 * Walk the whole tree including the plugin lists of preset rows.
 *
 * `walkRows` only descends into `group: true` rows; a preset's capabilities live
 * in `config.plugins[]`, which the model/office indexes must see as well.
 */
export function walkTreeRows(rows: unknown, visit: (row: Row) => void): void {
  walkRows(rows, (row) => {
    visit(row);
    if (row.name === AGENT_PRESET_NAME) walkTreeRows(asConfig(row)?.plugins, visit);
  });
}

/** Tool rows declared by one preset (including rows nested in groups). */
function isToolRow(row: Row): boolean {
  return typeof row.name === 'string' && row.name.startsWith('@deepseek-ai/dsh-tool-');
}

/** Declared facts of one preset, before any filesystem scanning. */
export type PresetDeclaration = {
  rowId: string;
  id: string;
  name: string | null;
  order: number | null;
  plugins: Row[];
  skillConfigs: (Record<string, unknown> | undefined)[];
  hasToolSkillRow: boolean;
  toolRows: Row[];
  groupRows: Row[];
};

/** Extract preset declarations in tree order. */
export function declarePresets(tree: Row[]): PresetDeclaration[] {
  const presets: PresetDeclaration[] = [];
  walkRows(tree, (row) => {
    if (row.name !== AGENT_PRESET_NAME) return;
    const config = asConfig(row);
    if (config === undefined) return;
    const id = asString(config.id);
    if (id === null) return;

    const plugins: Row[] = [];
    walkRows(config.plugins, (plugin) => plugins.push(plugin));
    const skillConfigs = plugins
      .filter((plugin) => plugin.name === '@deepseek-ai/dsh-skill-filesystem')
      .map((plugin) => asConfig(plugin));

    presets.push({
      rowId: asString(row.id) ?? id,
      id,
      name: asString(config.name),
      order: asNumber(config.order),
      plugins,
      skillConfigs,
      hasToolSkillRow: plugins.some((plugin) => plugin.name === '@deepseek-ai/dsh-tool-skill'),
      toolRows: plugins.filter(isToolRow),
      groupRows: plugins.filter((plugin) => plugin.group === true && isRow(plugin['isolate'])),
    });
  });
  return presets;
}

/** Host-provided skills published by the office provider. */
export type OfficeProvider = {
  /** Row id of the provider row, or null when the tree has none. */
  rowId: string | null;
  skills: string[];
  /** Where the skill names came from. */
  origin: 'package-assets' | 'known-set' | 'absent';
};

/**
 * Detect the office provider row and its published skills.
 *
 * Office skills are registered by a host provider, so they are never scanned
 * from a skill directory. The names come from the provider package's `assets/`
 * directory when it resolves; otherwise the package's known set is used and the
 * report says so.
 */
export function detectOfficeProvider(
  tree: Row[],
  env: Env = process.env,
  profile?: string,
  enginePath: string | null = null,
): OfficeProvider {
  let rowId: string | null = null;
  walkTreeRows(tree, (row) => {
    if (row.name === OFFICE_PROVIDER && rowId === null) rowId = asString(row.id) ?? OFFICE_PROVIDER;
  });
  if (rowId === null) return { rowId: null, skills: [], origin: 'absent' };

  const pkg = resolveOfficePackage(env, profile, enginePath);
  if (pkg !== null && pkg.assets !== null) {
    const skills = officePackageSkills(pkg.assets);
    if (skills.length > 0) return { rowId, skills, origin: 'package-assets' };
  }
  return { rowId, skills: [...OFFICE_SKILL_FALLBACK], origin: 'known-set' };
}

/** An office provider package found on this machine. */
export type OfficePackage = {
  /** Absolute package root (real path). */
  root: string;
  /** Absolute `assets/` directory inside the package, or null when it has none. */
  assets: string | null;
};

/** Directories a package is looked up from, most specific first. */
function packageSearchRoots(env: Env, profile?: string, enginePath: string | null = null): string[] {
  const roots: string[] = [];
  if (profile !== undefined) roots.push(resolveProfileDir(profile, env));
  roots.push(resolveDshHome(env), homeDir(env));
  const engine = enginePath ?? env.DSH_CONTROL_ENGINE?.trim();
  if (engine !== undefined && engine !== null && engine.length > 0) roots.push(path.dirname(engine));
  // `DSH_INSTALL_DIR` points at the installed `@deepseek-ai/dsh` package; Node's
  // `node_modules` lookup from there reaches the bundled skill packages.
  const install = env.DSH_INSTALL_DIR?.trim();
  if (install !== undefined && install.length > 0) roots.push(install);
  return [...new Set(roots)];
}

/** Read a package root; null when the directory carries no `package.json`. */
function readPackageRoot(dir: string): OfficePackage | null {
  try {
    const root = fs.realpathSync(dir);
    if (!fs.existsSync(path.join(root, 'package.json'))) return null;
    const assets = path.join(root, 'assets');
    return { root, assets: fs.existsSync(assets) ? assets : null };
  } catch {
    return null;
  }
}

/**
 * Locate the installed office provider package.
 *
 * Two independent routes, in this order per search root: a plain
 * `<root>/node_modules/<package>` probe, then Node's own module resolution
 * (`createRequire` → `resolve`), which walks up `node_modules` from the root.
 * Nothing is imported, so a package with unmet peer dependencies still resolves.
 */
export function resolveOfficePackage(
  env: Env,
  profile?: string,
  enginePath: string | null = null,
): OfficePackage | null {
  for (const root of packageSearchRoots(env, profile, enginePath)) {
    const direct = readPackageRoot(path.join(root, 'node_modules', OFFICE_PROVIDER));
    if (direct !== null) return direct;
    try {
      const require = createRequire(path.join(root, 'noop.js'));
      const found = readPackageRoot(path.dirname(require.resolve(`${OFFICE_PROVIDER}/package.json`)));
      if (found !== null) return found;
    } catch {
      // Try the next root.
    }
  }
  return null;
}

/** First `name:` of a `SKILL.md` YAML frontmatter, when it is a valid skill name. */
function skillNameFromFrontmatter(file: string, fallback: string): string {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw);
    const declared = frontmatter?.[1] === undefined
      ? undefined
      : /^name:[ \t]*['"]?([^'"\r\n]+?)['"]?[ \t]*$/mu.exec(frontmatter[1])?.[1]?.trim();
    return declared !== undefined && declared.length > 0 ? declared : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Skill names a package publishes through its `assets/` directory.
 *
 * The office package ships no separate skill manifest: its catalog is exactly
 * `assets/<name>/SKILL.md` (the package's own `apply()` reads those files). The
 * name is taken from the frontmatter when it is present and valid, so a renamed
 * folder cannot smuggle a non-kebab-case name in.
 */
export function officePackageSkills(assetsDir: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(assetsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(assetsDir, entry.name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const name = skillNameFromFrontmatter(file, entry.name);
    if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) names.push(name);
  }
  return [...new Set(names)].sort((left, right) => left.localeCompare(right));
}

/** Absolute `assets/` directory of the office provider package, or null. */
export function resolveOfficeAssets(env: Env, profile?: string, enginePath: string | null = null): string | null {
  return resolveOfficePackage(env, profile, enginePath)?.assets ?? null;
}

/** True when two skill-name sets carry the same names. */
export function sameSkillSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const set = new Set(left);
  return right.every((name) => set.has(name));
}

type SpawnTarget = {
  rowId: string;
  provider: string | null;
  model: string | null;
  reasoningEffort: string | null;
  allowedAgentPresets: string[] | null;
};

function agentOptionsOf(config: Record<string, unknown> | undefined): {
  provider: string | null;
  model: string | null;
  reasoningEffort: string | null;
} {
  const options = config?.['agentOptions'];
  const map = isRow(options) ? options : undefined;
  return {
    provider: asString(map?.provider),
    model: asString(map?.model),
    reasoningEffort: asString(map?.reasoningEffort),
  };
}

function allowedAgentPresetsOf(config: Record<string, unknown> | undefined): string[] | null {
  const value = config?.['allowedAgentPresets'];
  if (!Array.isArray(value)) return null;
  const list = value.filter((entry): entry is string => typeof entry === 'string');
  return list.length === 0 ? null : list;
}

/** Index of `tool-subagent` rows by the preset they spawn. */
function indexSpawnTargets(tree: Row[]): Map<string, SpawnTarget> {
  const index = new Map<string, SpawnTarget>();
  walkTreeRows(tree, (row) => {
    if (row.name !== '@deepseek-ai/dsh-tool-subagent') return;
    const config = asConfig(row);
    const target = asString(config?.['agentPreset']);
    if (target === null || index.has(target)) return;
    index.set(target, {
      rowId: asString(row.id) ?? '@deepseek-ai/dsh-tool-subagent',
      ...agentOptionsOf(config),
      allowedAgentPresets: allowedAgentPresetsOf(config),
    });
  });
  return index;
}

function defaultModelRow(tree: Row[]): { rowId: string; provider: string | null; model: string | null; reasoningEffort: string | null } | null {
  let found: { rowId: string; provider: string | null; model: string | null; reasoningEffort: string | null } | null = null;
  walkTreeRows(tree, (row) => {
    if (found !== null || row.name !== '@deepseek-ai/dsh-agent-default-model') return;
    const config = asConfig(row) ?? {};
    // This row carries provider/model/reasoningEffort directly, not under agentOptions.
    const options = {
      provider: asString(config.provider),
      model: asString(config.model),
      reasoningEffort: asString(config.reasoningEffort),
    };
    found = { rowId: asString(row.id) ?? '@deepseek-ai/dsh-agent-default-model', ...options };
  });
  return found;
}

function registryDefaults(tree: Row[]): { defaultPreset: string | null; selectedDefault: string | null } {
  let defaults: { defaultPreset: string | null; selectedDefault: string | null } = {
    defaultPreset: null,
    selectedDefault: null,
  };
  walkTreeRows(tree, (row) => {
    if (row.name === '@deepseek-ai/dsh-agent-preset-registry') {
      const config = asConfig(row);
      defaults = {
        defaultPreset: asString(config?.default),
        selectedDefault: asString(config?.selectedDefault),
      };
    }
  });
  return defaults;
}

function spawnsOf(declaration: PresetDeclaration): ModelSpawn[] {
  const spawns: ModelSpawn[] = [];
  for (const plugin of declaration.plugins) {
    if (plugin.name !== '@deepseek-ai/dsh-tool-subagent') continue;
    const config = asConfig(plugin);
    spawns.push({
      rowId: asString(plugin.id) ?? '@deepseek-ai/dsh-tool-subagent',
      agentPreset: asString(config?.['agentPreset']),
      ...agentOptionsOf(config),
    });
  }
  return spawns;
}

/** Resolve the model a preset runs on, or null when the tree does not say. */
export function resolvePresetModel(
  declaration: PresetDeclaration,
  index: {
    spawnTargets: Map<string, SpawnTarget>;
    defaultModel: ReturnType<typeof defaultModelRow>;
    registry: ReturnType<typeof registryDefaults>;
  },
): ModelReport | null {
  const spawns = spawnsOf(declaration);
  const target = index.spawnTargets.get(declaration.id);
  if (target !== undefined) {
    return {
      provider: target.provider,
      model: target.model,
      reasoningEffort: target.reasoningEffort,
      origin: 'tool-subagent',
      declaredBy: target.rowId,
      agentPreset: declaration.id,
      allowedAgentPresets: target.allowedAgentPresets,
      spawns,
    };
  }
  const isRegistryDefault =
    index.registry.selectedDefault === declaration.id || index.registry.defaultPreset === declaration.id;
  if (isRegistryDefault && index.defaultModel !== null) {
    return {
      provider: index.defaultModel.provider,
      model: index.defaultModel.model,
      reasoningEffort: index.defaultModel.reasoningEffort,
      origin: 'agent-default-model',
      declaredBy: index.defaultModel.rowId,
      agentPreset: declaration.id,
      allowedAgentPresets: null,
      spawns,
    };
  }
  return null;
}

function fsFlagsOf(declaration: PresetDeclaration, notes: string[]): FsFlags {
  const row = declaration.toolRows.find((candidate) => candidate.name === '@deepseek-ai/dsh-tool-fs');
  if (row === undefined) {
    notes.push('tool-fs не объявлен в пресете: флаги файловых инструментов неизвестны');
    return { read: null, write: null, edit: null };
  }
  const config = asConfig(row) ?? {};
  const flag = (key: string): boolean | null => {
    const value = config[key];
    if (typeof value === 'boolean') return value;
    if (value === undefined) return null;
    if (isJsExpr(value)) {
      notes.push(`tool-fs.${key} задан !!js — значение известно только в рантайме`);
      return null;
    }
    return null;
  };
  return { read: flag('read'), write: flag('write'), edit: flag('edit') };
}

function collectRestrict(declaration: PresetDeclaration): null | 'unknown' {
  let found = false;
  for (const plugin of declaration.plugins) {
    const config = asConfig(plugin);
    if (config !== undefined && Object.hasOwn(config, 'restrict')) found = true;
  }
  return found ? 'unknown' : null;
}

function isolationOf(declaration: PresetDeclaration): IsolationReport[] {
  const entries: IsolationReport[] = [];
  for (const group of declaration.groupRows) {
    // `isolate` sits next to `config` on the group row, not inside it.
    const isolateRow = group['isolate'];
    const isolate = isRow(isolateRow) ? Object.keys(isolateRow) : [];
    const rows: string[] = [];
    walkRows(group.config, (child) => rows.push(asString(child.name) ?? asString(child.id) ?? '?'));
    entries.push({ group: asString(group.id) ?? '?', isolate, rows });
  }
  return entries;
}

/** Everything needed to assemble a preset report. */
export type AssembleContext = {
  env: Env;
  /** Profile name, used to resolve the office provider package. */
  profile: string;
  /** Engine entry point, used to resolve the office provider package. */
  enginePath: string | null;
  office: OfficeProvider;
  /** MCP servers and per-preset policies, computed once per tree. */
  mcp: { servers: ReturnType<typeof collectMcpServers>; policies: ReturnType<typeof collectMcpPolicies> };
  /** Last measured journal, or null when there is none. */
  ledger: Ledger | null;
  /** Tree-wide skill catalogue, computed once per profile. */
  skillUniverse?: SkillUniverse;
  /** Tree-wide model indexes, computed once by {@link createModelIndex}. */
  modelIndex: {
    spawnTargets: Map<string, SpawnTarget>;
    defaultModel: ReturnType<typeof defaultModelRow>;
    registry: ReturnType<typeof registryDefaults>;
  };
};

/** Build the model index once per tree. */
export function createModelIndex(tree: Row[]): AssembleContext['modelIndex'] {
  return {
    spawnTargets: indexSpawnTargets(tree),
    defaultModel: defaultModelRow(tree),
    registry: registryDefaults(tree),
  };
}

/** The mask directory of one preset, if its pools declare one. */
function maskRootOf(pool: string[], preset: string): string | null {
  const marker = path.join('skill-masks', preset);
  const found = pool.find((dir) => dir.endsWith(marker));
  return found ?? null;
}

function uniqueSorted(names: string[]): string[] {
  return [...new Set(names)].sort((left, right) => left.localeCompare(right));
}

function assembleSkills(
  declaration: PresetDeclaration,
  context: AssembleContext,
): { skills: PresetReport['skills']; notes: string[] } {
  const notes: string[] = [];
  const pool: string[] = [];
  const unresolved: string[] = [];
  let includeDefaultRoots = true;

  if (declaration.skillConfigs.length === 0) {
    notes.push('строка skill-filesystem в пресете не объявлена: каталоги скиллов не заданы');
  }
  for (const config of declaration.skillConfigs) {
    const declared = declaredSkillRoots(config);
    pool.push(...declared.custom);
    unresolved.push(...declared.unresolved);
    includeDefaultRoots = includeDefaultRoots && declared.includeDefaultRoots;
  }

  const roots: SkillScanRoot[] = pool.map((dir) => ({ path: dir, source: 'custom' as const }));
  if (includeDefaultRoots) {
    roots.push(
      { path: path.join(resolveDshHome(context.env), 'skills'), source: 'user-dsh', skipSystem: true },
      { path: path.join(resolveAgentsHome(context.env), 'skills'), source: 'user-agents' },
    );
  } else {
    notes.push('includeDefaultRoots=false: ~/.dsh/skills и ~/.agents/skills не сканируются');
  }

  const scan = scanSkillRoots(roots);
  const modelVisible: ScannedSkill[] = scan.skills.filter((skill) => skill.modelInvocable);
  const hidden: ScannedSkill[] = scan.skills.filter((skill) => !skill.modelInvocable);

  for (const root of scan.roots) {
    if (!root.exists) notes.push(`каталог скиллов не найден: ${root.path}`);
  }
  notes.push(...scan.warnings);
  for (const expression of unresolved) {
    notes.push(`customSkillDirs содержит !!js (${expression}): каталог известен только в рантайме`);
  }

  const sourceCounts: Record<string, number> = {};
  for (const root of scan.roots) {
    sourceCounts[root.source] = (sourceCounts[root.source] ?? 0) + root.skills;
  }
  if (context.office.rowId !== null) {
    sourceCounts[`host:${OFFICE_PROVIDER}`] = context.office.skills.length;
    notes.push(
      `office-скиллы приходят от Host-провайдера ${OFFICE_PROVIDER} (${context.office.origin}), с диска не сканируются`,
    );
    if (
      context.office.origin === 'package-assets' &&
      !sameSkillSet(context.office.skills, OFFICE_SKILL_FALLBACK)
    ) {
      notes.push(
        `пакет ${OFFICE_PROVIDER} публикует другой набор office-скиллов, чем известный список: ` +
          `[${context.office.skills.join(', ')}] вместо [${OFFICE_SKILL_FALLBACK.join(', ')}]; ` +
          'использован пакетный набор',
      );
    }
  }

  if (!declaration.hasToolSkillRow) {
    notes.push('строка tool-skill не объявлена: скиллы не доступны модели через инструмент');
  }

  return {
    skills: {
      assigned: uniqueSorted(modelVisible.map((skill) => skill.name)),
      pool: [...new Set(pool)],
      hostProvided: context.office.rowId === null ? [] : uniqueSorted(context.office.skills),
      hiddenByPolicy: uniqueSorted(hidden.map((skill) => skill.name)),
      sourceCounts,
      ...(context.skillUniverse === undefined
        ? {}
        : {
            catalog: catalogForPreset(
              context.skillUniverse,
              {
                assigned: uniqueSorted(modelVisible.map((skill) => skill.name)),
                hostProvided: context.office.rowId === null ? [] : uniqueSorted(context.office.skills),
                hiddenByPolicy: uniqueSorted(hidden.map((skill) => skill.name)),
              },
              { maskRoot: maskRootOf(pool, declaration.id) },
            ),
          }),
    },
    notes,
  };
}

/** Assemble one preset report from its declaration and the tree-wide context. */
export function assemblePreset(declaration: PresetDeclaration, context: AssembleContext): PresetReport {
  const notes: string[] = [];
  const skillsAssembly = assembleSkills(declaration, context);
  notes.push(...skillsAssembly.notes);

  const mcp = mcpReportFor(declaration.id, context.mcp.servers, context.mcp.policies);
  if (mcp.policy.denyAllMcp) {
    notes.push('политика tool-visibility запрещает $mcp этому пресету: MCP скрыт по конфигурации');
  }

  const tools: ToolsReport = {
    rows: declaration.toolRows.map((row) => asString(row.name) ?? '?'),
    fsFlags: fsFlagsOf(declaration, notes),
    web: declaration.toolRows.some(
      (row) => row.name === '@deepseek-ai/dsh-tool-web' && asConfig(row)?.fetch === true,
    ),
    mcpClients: declaration.plugins
      .filter((plugin) => plugin.name === '@deepseek-ai/dsh-mcp-client')
      .map((plugin) => asString(plugin.id) ?? '@deepseek-ai/dsh-mcp-client'),
    restrict: collectRestrict(declaration),
    count: null,
  };

  if (tools.mcpClients.length > 0) {
    notes.push('MCP-клиент объявлен в пресете: процессы и инструменты сервера требуют runtime-проверки');
  }
  notes.push('фактическое число инструментов из конфигурации не выводится: count=null, требуется runtime');

  const model = resolvePresetModel(declaration, context.modelIndex);
  if (model !== null && model.origin === 'agent-default-model') {
    notes.push(`модель взята из строки ${model.declaredBy} (модель сессии по умолчанию), а не из tool-subagent`);
  }
  if (model === null) notes.push('модель не объявлена ни строкой tool-subagent, ни agent-default-model');

  return {
    id: declaration.id,
    name: declaration.name,
    order: declaration.order,
    model,
    skills: skillsAssembly.skills,
    tools,
    mcp,
    measured: measuredFor(declaration.id, context.ledger),
    isolation: isolationOf(declaration),
    enforcement: { tools: 'declared', skills: 'visible' },
    notes,
  };
}

/**
 * Build preset reports for the ids this profile manages.
 *
 * Shipped presets that the profile layer does not touch are not reported as
 * presets; they are listed in `skipped` so the omission stays visible.
 */
export function buildPresetReports(
  tree: Row[],
  options: {
    managedPresetIds: string[];
    env?: Env;
    profile: string;
    enginePath?: string | null;
    /** Measured journal; `null` reports every preset as "no measurement". */
    ledger?: Ledger | null;
  },
): { presets: PresetReport[]; skipped: string[]; missing: string[] } {
  const env = options.env ?? process.env;
  const declarations = declarePresets(tree);
  const byId = new Map(declarations.map((declaration) => [declaration.id, declaration]));
  const context: AssembleContext = {
    env,
    profile: options.profile,
    enginePath: options.enginePath ?? null,
    office: detectOfficeProvider(tree, env, options.profile, options.enginePath ?? null),
    mcp: { servers: collectMcpServers(tree), policies: collectMcpPolicies(tree) },
    skillUniverse: collectSkillUniverse(env),
    ledger: options.ledger ?? null,
    modelIndex: createModelIndex(tree),
  };

  const presets: PresetReport[] = [];
  const missing: string[] = [];
  for (const id of options.managedPresetIds) {
    const declaration = byId.get(id);
    if (declaration === undefined) {
      missing.push(id);
      continue;
    }
    presets.push(assemblePreset(declaration, context));
  }

  const managed = new Set(options.managedPresetIds);
  const skipped = declarations
    .filter((declaration) => !managed.has(declaration.id))
    .map((declaration) => declaration.id);

  return { presets, skipped, missing };
}
