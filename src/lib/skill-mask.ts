/**
 * Skill masks: data-only generation of hiding stubs (docs/v0-plan.md, R2).
 *
 * C1 was confirmed by execution: a stub `SKILL.md` carrying
 * `disable-model-invocation: true` and `user-invocable: false`, placed in a
 * directory that is **first** in a preset's `customSkillDirs`, hides the skill
 * of the same name from the model catalogue, from `skills/list` and from the
 * `skill` tool at once; the stub itself never appears in the catalogue. Within
 * one provider the directory order decides (`first-wins`), so the stub
 * directory must stay first.
 *
 * This module does all of that with files and one existing write-layer
 * operation (`setPresetSkillDirs`); it adds no plugin and no runtime code:
 *
 *   candidates = preset pools (customSkillDirs) ∪ ~/.dsh/skills
 *                ∪ ~/.agents/skills ∪ host-provider `office*`
 *   deny       = candidates \ allow
 *   stubs      = <profile dir>/skill-masks/<preset>/<name>/SKILL.md for deny
 *
 * Nothing here evaluates `!!js`, writes outside `skill-masks/<preset>/`, or
 * touches the live profile: the caller resolves a write target first.
 */

import fs from 'node:fs';
import path from 'node:path';

import { homeDir, resolveAgentsHome, resolveDshHome, type Env } from './paths.ts';
import {
  OFFICE_PROVIDER,
  OFFICE_SKILL_FALLBACK,
  officePackageSkills,
  resolveOfficePackage,
  sameSkillSet,
} from './presets.ts';
import { SKILL_NAME, scanSkillRoot, type ScannedSkill } from './skills-scan.ts';
import { isJsExpr, parseCordisYaml } from './yaml.ts';

/** Directory inside the profile where the stubs live. */
export const MASK_ROOT_NAME = 'skill-masks';
/** Instruction file name every stub directory carries. */
export const MASK_STUB_FILENAME = 'SKILL.md';
/** Neutral description: says what the stub is, carries no capability. */
export const MASK_DESCRIPTION = 'Masked by dsh-control: not assigned to this preset.';

/** A mask request or mask filesystem operation failed; the caller maps it to exit 2. */
export class MaskError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'MaskError';
    this.code = code;
  }
}

/** Profile name / preset id guard: single path segment, no traversal. */
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function assertSegment(value: string, what: string): string {
  const trimmed = value.trim();
  if (!SAFE_SEGMENT.test(trimmed)) {
    throw new MaskError('BAD_NAME', `некорректное имя ${what}: "${value}"`);
  }
  return trimmed;
}

/** Directory of the generated stubs for one preset inside a profile directory. */
export function maskDirFor(profileDir: string, preset: string): string {
  return path.join(profileDir, MASK_ROOT_NAME, assertSegment(preset, 'пресета'));
}

/** Path of one stub's `SKILL.md`. */
export function maskStubPath(profileDir: string, preset: string, name: string): string {
  assertSegment(preset, 'пресета');
  if (!SKILL_NAME.test(name)) {
    throw new MaskError('BAD_SKILL_NAME', `некорректное имя скилла: "${name}" (ожидается kebab-case)`);
  }
  return path.join(maskDirFor(profileDir, preset), name, MASK_STUB_FILENAME);
}

/** Byte-exact stub content; identical for the same name, hence idempotent. */
export function renderMaskStub(name: string): string {
  if (!SKILL_NAME.test(name)) {
    throw new MaskError('BAD_SKILL_NAME', `некорректное имя скилла: "${name}" (ожидается kebab-case)`);
  }
  return [
    '---',
    `name: ${name}`,
    `description: "${MASK_DESCRIPTION}"`,
    'disable-model-invocation: true',
    'user-invocable: false',
    '---',
    '',
  ].join('\n');
}

/* ------------------------------------------------------------------ catalog */

/** Where a candidate skill name comes from. */
export type CandidateSource = 'preset-pool' | 'user-dsh' | 'user-agents' | 'host-office';

/** One skill name that exists for this profile, so a mask for it makes sense. */
export type MaskCandidate = {
  name: string;
  /** First pool that published the name (pools are scanned in order). */
  source: CandidateSource;
  /** Every pool that published it. */
  sources: CandidateSource[];
  /** `scanned` = read from disk / package assets, `assumed` = known list. */
  origin: 'scanned' | 'assumed';
  file: string | null;
};

/** One scanned candidate pool. */
export type CandidateRoot = {
  path: string;
  source: CandidateSource;
  exists: boolean;
  skills: number;
};

export type CandidateCatalog = {
  candidates: MaskCandidate[];
  roots: CandidateRoot[];
  notes: string[];
};

/** Expand `~`, and resolve a relative pool against the profile directory. */
export function resolvePoolDir(dir: string, options: { profileDir: string; env: Env }): string {
  const value = dir.trim();
  if (value === '~') return homeDir(options.env);
  if (value.startsWith('~/')) return path.join(homeDir(options.env), value.slice(2));
  if (path.isAbsolute(value)) return path.normalize(value);
  return path.resolve(options.profileDir, value);
}

/** Host-provider skill names: read from the installed package, else the known set. */
export type OfficeCatalog = {
  names: string[];
  /** `package` = read from the installed package, `assumed` = known list only. */
  origin: 'package' | 'assumed';
  /** `assets/` directory the names came from, or null when the package was not found. */
  assets: string | null;
  /** Why the package did not provide the list; null when it did. */
  reason: string | null;
};

export function officeSkillCatalog(options: {
  env: Env;
  profile: string;
  enginePath?: string | null;
}): OfficeCatalog {
  const pkg = resolveOfficePackage(options.env, options.profile, options.enginePath ?? null);
  if (pkg === null) {
    return {
      names: [...OFFICE_SKILL_FALLBACK],
      origin: 'assumed',
      assets: null,
      reason: `пакет ${OFFICE_PROVIDER} не найден ни в $DSH_HOME, ни в $HOME, ни в дереве установленного движка`,
    };
  }
  if (pkg.assets === null) {
    return {
      names: [...OFFICE_SKILL_FALLBACK],
      origin: 'assumed',
      assets: null,
      reason: `в пакете ${OFFICE_PROVIDER} (${pkg.root}) нет каталога assets/`,
    };
  }
  const names = officePackageSkills(pkg.assets);
  if (names.length === 0) {
    return {
      names: [...OFFICE_SKILL_FALLBACK],
      origin: 'assumed',
      assets: pkg.assets,
      reason: `в ${pkg.assets} нет ни одного каталога со SKILL.md`,
    };
  }
  return { names, origin: 'package', assets: pkg.assets, reason: null };
}

/** Office names as the catalogue consumes them (a subset of {@link OfficeCatalog}). */
export type OfficeCatalogInput = {
  names: string[];
  origin: 'package' | 'assumed';
  assets?: string | null;
  reason?: string | null;
};

/**
 * Notes describing where the office names came from.
 *
 * A package that publishes a different set than the known list is used as-is and
 * the difference is stated, so a stale known list never silently wins.
 */
function officeNotes(office: OfficeCatalogInput): string[] {
  if (office.origin === 'package') {
    const notes = [
      `состав host-провайдера office прочитан из пакета ${OFFICE_PROVIDER}` +
        `${office.assets === undefined || office.assets === null ? '' : ` (${office.assets})`}: ${office.names.join(', ')}`,
    ];
    if (!sameSkillSet(office.names, OFFICE_SKILL_FALLBACK)) {
      notes.push(
        `внимание: пакет ${OFFICE_PROVIDER} публикует другой набор office-скиллов, чем известный список: ` +
          `[${office.names.join(', ')}] вместо [${OFFICE_SKILL_FALLBACK.join(', ')}]; ` +
          'использован пакетный набор',
      );
    }
    return notes;
  }
  const reason = office.reason === undefined || office.reason === null ? 'причина не установлена' : office.reason;
  return [
    `состав host-провайдера office не выведен из пакета (${reason}): взят известный список ` +
      `(${OFFICE_SKILL_FALLBACK.join(', ')}), источник помечен как assumed`,
  ];
}

function addCandidate(
  index: Map<string, MaskCandidate>,
  skill: Pick<ScannedSkill, 'name' | 'file'>,
  source: CandidateSource,
  origin: 'scanned' | 'assumed',
): void {
  const existing = index.get(skill.name);
  if (existing !== undefined) {
    if (!existing.sources.includes(source)) existing.sources.push(source);
    return;
  }
  index.set(skill.name, { name: skill.name, source, sources: [source], origin, file: skill.file });
}

/**
 * Build the full candidate catalogue for one preset.
 *
 * The order is fixed and meaningful: preset pools first (those are the names the
 * preset actually mounts), then the two default roots, then the host provider.
 */
export function buildCandidateCatalog(options: {
  poolDirs: string[];
  env: Env;
  profileDir: string;
  includeDefaultRoots: boolean;
  office: OfficeCatalogInput;
}): CandidateCatalog {
  const notes: string[] = [];
  const roots: CandidateRoot[] = [];
  const index = new Map<string, MaskCandidate>();

  for (const dir of options.poolDirs) {
    const resolved = resolvePoolDir(dir, { profileDir: options.profileDir, env: options.env });
    const scanned = scanSkillRoot({ path: resolved, source: 'custom' });
    roots.push({ path: resolved, source: 'preset-pool', exists: fs.existsSync(resolved), skills: scanned.skills.length });
    notes.push(...scanned.warnings);
    for (const skill of scanned.skills) addCandidate(index, skill, 'preset-pool', 'scanned');
  }

  const defaultRoots: { path: string; source: 'user-dsh' | 'user-agents' }[] = [
    { path: path.join(resolveDshHome(options.env), 'skills'), source: 'user-dsh' },
    { path: path.join(resolveAgentsHome(options.env), 'skills'), source: 'user-agents' },
  ];
  for (const root of defaultRoots) {
    const scanned = scanSkillRoot({ path: root.path, source: root.source });
    roots.push({
      path: root.path,
      source: root.source,
      exists: fs.existsSync(root.path),
      skills: scanned.skills.length,
    });
    notes.push(...scanned.warnings);
    for (const skill of scanned.skills) addCandidate(index, skill, root.source, 'scanned');
  }
  if (!options.includeDefaultRoots) {
    notes.push(
      'includeDefaultRoots=false: движок не монтирует ~/.dsh/skills и ~/.agents/skills, но имена из них остаются в кандидатах — ' +
        'маска не зависит от флага, а заглушки для ненайденных там имён ничего не меняют',
    );
  } else {
    notes.push('includeDefaultRoots: ~/.dsh/skills и ~/.agents/skills участвуют в каталоге-кандидате');
  }

  for (const name of options.office.names) {
    addCandidate(index, { name, file: null }, 'host-office', options.office.origin === 'assumed' ? 'assumed' : 'scanned');
  }
  notes.push(...officeNotes(options.office));

  const candidates = [...index.values()].sort((left, right) => left.name.localeCompare(right.name));
  return { candidates, roots, notes };
}

/* ------------------------------------------------------- preset skill state */

export type PresetSkillState = {
  /** The preset row was found in the profile patch. */
  found: boolean;
  /** The preset declares a `skill-filesystem` row. */
  hasRow: boolean;
  /** `customSkillDirs` as written, in order; null when the row is absent. */
  dirs: string[] | null;
  /** `customSkillDirs` entries that were `!!js` (runtime-only). */
  unresolved: string[];
  /** Engine default is `true`. */
  includeDefaultRoots: boolean;
};

type PlainMap = Record<string, unknown>;

function isPlainMap(value: unknown): value is PlainMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !isJsExpr(value);
}

function walkPlain(value: unknown, visit: (map: PlainMap) => void): void {
  if (Array.isArray(value)) {
    for (const entry of value) walkPlain(entry, visit);
    return;
  }
  if (!isPlainMap(value)) return;
  visit(value);
  for (const entry of Object.values(value)) walkPlain(entry, visit);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

const AGENT_PRESET_NAME = '@deepseek-ai/dsh-agent-preset';
const SKILL_FILESYSTEM_NAME = '@deepseek-ai/dsh-skill-filesystem';

/**
 * Read the skill configuration of one preset from profile patch text.
 *
 * Only declared facts are returned: an absent `skill-filesystem` row yields
 * `hasRow: false` and `dirs: null`, never an invented list.
 */
export function readPresetSkillState(patchText: string, preset: string): PresetSkillState {
  const parsed = parseCordisYaml(patchText, { label: 'профильный патч' });
  const empty: PresetSkillState = {
    found: false,
    hasRow: false,
    dirs: null,
    unresolved: [],
    includeDefaultRoots: true,
  };

  const matches: PlainMap[] = [];
  walkPlain(parsed.value, (map) => {
    if (asString(map['name']) !== AGENT_PRESET_NAME) return;
    const config = map['config'];
    if (!isPlainMap(config)) return;
    if (asString(config['id']) === preset) matches.push(map);
  });
  if (matches.length === 0) return empty;
  if (matches.length > 1) {
    throw new MaskError(
      'PRESET_AMBIGUOUS',
      `пресет "${preset}" объявлен ${String(matches.length)} раза: маска для него неоднозначна`,
    );
  }

  const plugins = matches[0]['config'];
  const list = isPlainMap(plugins) && Array.isArray(plugins['plugins']) ? plugins['plugins'] : [];
  const rows = list.filter(
    (row): row is PlainMap => isPlainMap(row) && asString(row['name']) === SKILL_FILESYSTEM_NAME,
  );
  if (rows.length === 0) return { ...empty, found: true };
  if (rows.length > 1) {
    throw new MaskError(
      'ROW_AMBIGUOUS',
      `в пресете "${preset}" больше одной строки ${SKILL_FILESYSTEM_NAME}: маска неоднозначна`,
    );
  }

  const config = isPlainMap(rows[0]['config']) ? (rows[0]['config'] as PlainMap) : {};
  const rawDirs = config['customSkillDirs'];
  const dirs: string[] = [];
  const unresolved: string[] = [];
  if (Array.isArray(rawDirs)) {
    for (const entry of rawDirs) {
      const dir = asString(entry);
      if (dir !== null) dirs.push(dir);
      else if (isJsExpr(entry)) unresolved.push(entry.source);
      else if (isPlainMap(entry)) unresolved.push(JSON.stringify(entry));
    }
  } else if (isJsExpr(rawDirs)) {
    unresolved.push(rawDirs.source);
  }

  return {
    found: true,
    hasRow: true,
    dirs,
    unresolved,
    includeDefaultRoots: config['includeDefaultRoots'] !== false,
  };
}

/* -------------------------------------------------------------------- plan */

/** Comma-separated `--allow` value into a normalised, de-duplicated list. */
export function parseAllowList(raw: string | null): string[] {
  if (raw === null) return [];
  const names = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return [...new Set(names)].sort((left, right) => left.localeCompare(right));
}

export type StubState = 'create' | 'update' | 'unchanged';

export type MaskStubPlan = {
  name: string;
  path: string;
  state: StubState;
};

export type MaskPlan = {
  profile: string;
  preset: string;
  /** Profile directory the stubs and the patch live in (a copy unless --i-know). */
  profileDir: string;
  /** Directory holding this preset's stubs. */
  maskDir: string;
  candidates: MaskCandidate[];
  roots: CandidateRoot[];
  allow: string[];
  deny: string[];
  stubs: MaskStubPlan[];
  /** Stub directories under `skill-masks/<preset>/` that are no longer in deny. */
  stale: { name: string; path: string }[];
  /** `customSkillDirs` before the change; null when the row is absent. */
  currentDirs: string[] | null;
  /** `customSkillDirs` after the change (the mask dir always first). */
  nextDirs: string[];
  dirsChanged: boolean;
  /** Dir entries that belong to *this* preset's masks and are replaced. */
  replacedDirs: string[];
  skillFilesystemRow: 'present' | 'absent';
  officeOrigin: 'package' | 'assumed';
  notes: string[];
  counts: { create: number; update: number; unchanged: number; remove: number };
};

/** Names of the stub directories that already exist under one mask root. */
export function existingMaskNames(maskDir: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(maskDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(maskDir, entry.name, MASK_STUB_FILENAME)))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
}

function readIfExists(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** Reject allow names the candidate catalogue does not know. */
export function assertKnownAllow(allow: string[], candidates: MaskCandidate[]): void {
  const known = new Set(candidates.map((candidate) => candidate.name));
  const unknown = allow.filter((name) => !known.has(name));
  if (unknown.length === 0) return;
  throw new MaskError(
    'ALLOW_UNKNOWN',
    `--allow содержит имена вне каталога-кандидата: ${unknown.map((name) => `"${name}"`).join(', ')}. ` +
      'Маска не станет тихим no-op: проверьте имя (или каталоги скиллов пресета) и повторите',
  );
}

/** Stub directory entries that belong to this preset's mask layer. */
function maskDirsIn(dirs: string[], maskDir: string, profileDir: string, env: Env): string[] {
  const normalisedMask = path.resolve(maskDir);
  return dirs.filter((dir) => path.resolve(resolvePoolDir(dir, { profileDir, env })) === normalisedMask);
}

/**
 * Compute the full mask plan without writing anything.
 *
 * @throws {MaskError} when an `--allow` name is unknown to the catalogue.
 */
export function planMasks(options: {
  profile: string;
  preset: string;
  profileDir: string;
  allow: string[];
  candidates: MaskCandidate[];
  roots: CandidateRoot[];
  currentDirs: string[] | null;
  skillFilesystemRow: 'present' | 'absent';
  officeOrigin: 'package' | 'assumed';
  env: Env;
  notes?: string[];
}): MaskPlan {
  assertKnownAllow(options.allow, options.candidates);
  const allowSet = new Set(options.allow);
  const deny = options.candidates
    .map((candidate) => candidate.name)
    .filter((name) => !allowSet.has(name))
    .sort((left, right) => left.localeCompare(right));

  const maskDir = maskDirFor(options.profileDir, options.preset);
  const notes = [...(options.notes ?? [])];

  const stubs: MaskStubPlan[] = deny.map((name) => {
    const file = maskStubPath(options.profileDir, options.preset, name);
    const current = readIfExists(file);
    const expected = renderMaskStub(name);
    const state: StubState = current === null ? 'create' : current === expected ? 'unchanged' : 'update';
    return { name, path: file, state };
  });

  const denySet = new Set(deny);
  const stale = existingMaskNames(maskDir)
    .filter((name) => !denySet.has(name))
    .map((name) => ({ name, path: path.join(maskDir, name, MASK_STUB_FILENAME) }));

  const replacedDirs = options.currentDirs === null ? [] : maskDirsIn(options.currentDirs, maskDir, options.profileDir, options.env);
  const kept = (options.currentDirs ?? []).filter((dir) => !replacedDirs.includes(dir));
  const nextDirs = [maskDir, ...kept];
  const dirsChanged =
    options.currentDirs === null ||
    options.currentDirs.length !== nextDirs.length ||
    options.currentDirs.some((dir, index) => dir !== nextDirs[index]);

  if (options.currentDirs !== null && replacedDirs.length > 0) {
    notes.push('прежний каталог заглушек этого пресета вытеснен актуальным и остаётся первым');
  }
  if (options.skillFilesystemRow === 'absent') {
    notes.push(
      'у пресета нет строки skill-filesystem: операция создаст её с одним customSkillDirs (includeDefaultRoots остаётся по умолчанию true)',
    );
  }
  if (stale.length > 0) notes.push(`устаревших заглушек будет удалено: ${String(stale.length)}`);

  return {
    profile: options.profile,
    preset: options.preset,
    profileDir: options.profileDir,
    maskDir,
    candidates: options.candidates,
    roots: options.roots,
    allow: [...options.allow],
    deny,
    stubs,
    stale,
    currentDirs: options.currentDirs,
    nextDirs,
    dirsChanged,
    replacedDirs,
    skillFilesystemRow: options.skillFilesystemRow,
    officeOrigin: options.officeOrigin,
    notes,
    counts: {
      create: stubs.filter((stub) => stub.state === 'create').length,
      update: stubs.filter((stub) => stub.state === 'update').length,
      unchanged: stubs.filter((stub) => stub.state === 'unchanged').length,
      remove: stale.length,
    },
  };
}

/* ------------------------------------------------------------------- apply */

export type MaskWriteResult = {
  created: string[];
  updated: string[];
  removed: string[];
  /** Files touched on disk (created + updated + removed). */
  changedFiles: number;
};

/**
 * Write the planned stubs and delete the stale ones.
 *
 * Only `<profile dir>/skill-masks/<preset>/` is touched: an existing stub whose
 * bytes already match is not rewritten, so a repeated run changes nothing.
 */
export function applyMaskPlan(plan: MaskPlan): MaskWriteResult {
  const created: string[] = [];
  const updated: string[] = [];
  const removed: string[] = [];

  for (const stub of plan.stubs) {
    if (stub.state === 'unchanged') continue;
    fs.mkdirSync(path.dirname(stub.path), { recursive: true });
    const expected = renderMaskStub(stub.name);
    writeFileAtomic(stub.path, expected);
    if (stub.state === 'create') created.push(stub.name);
    else updated.push(stub.name);
  }

  const maskDir = path.resolve(plan.maskDir);
  for (const entry of plan.stale) {
    const dir = path.resolve(path.dirname(entry.path));
    // Hard guard: deletion never leaves skill-masks/<preset>/.
    if (path.dirname(dir) !== maskDir) {
      throw new MaskError('DELETE_OUTSIDE_MASK_DIR', `отказ удалять вне ${maskDir}: ${dir}`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
    removed.push(entry.name);
  }

  return {
    created: created.sort((left, right) => left.localeCompare(right)),
    updated: updated.sort((left, right) => left.localeCompare(right)),
    removed: removed.sort((left, right) => left.localeCompare(right)),
    changedFiles: created.length + updated.length + removed.length,
  };
}

function writeFileAtomic(file: string, text: string): void {
  const dir = path.dirname(file);
  const temp = path.join(dir, `.${path.basename(file)}.tmp-${String(process.pid)}`);
  try {
    fs.writeFileSync(temp, text, 'utf8');
    fs.renameSync(temp, file);
  } catch (error) {
    try {
      fs.unlinkSync(temp);
    } catch {
      // The original error matters.
    }
    throw error;
  }
}
