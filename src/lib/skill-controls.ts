/**
 * `skills catalog|grant|revoke`: the three skill handles.
 *
 * The engine's granularity is a **directory**: a preset sees the skills of the
 * directories in `skill-filesystem.customSkillDirs`, first provider wins, and a
 * stub `SKILL.md` in a directory that is first hides the skill of the same name
 * (that is what `mask skills` does and what `revoke` reuses). So:
 *
 *   catalog  ⋯ add / remove one whole directory from that list;
 *   grant    ⋯ put **one** skill directory where the preset will see it
 *              (`skill-pools/<preset>/<skill>`), by copy (a snapshot, easy to
 *              undo) or by symlink, and lift an existing mask;
 *   revoke   ⋯ mask one skill with a stub, without moving or deleting sources.
 *
 * Everything is planned before anything is written: the plans carry the exact
 * operation list and the exact filesystem delta, so `--apply` can run the gate
 * first and the undo manifest can be written from the same data.
 */

import fs from 'node:fs';
import path from 'node:path';

import { resolveDshHome, type Env } from './paths.ts';
import type { WriteOp } from './ops.ts';
import {
  MASK_ROOT_NAME,
  MASK_STUB_FILENAME,
  MaskError,
  maskDirFor,
  maskStubPath,
  readPresetSkillState,
  renderMaskStub,
  resolvePoolDir,
} from './skill-mask.ts';
import { SKILL_NAME } from './skills-scan.ts';

/** A skill handle refused the request; the caller maps this to exit code 2. */
export class SkillControlError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'SkillControlError';
    this.code = code;
  }
}

/** Directory name under `$DSH_HOME` that holds the per-preset pools. */
export const SKILL_POOL_ROOT = 'skill-pools';

export type SkillMode = 'copy' | 'link';

export function isSkillMode(value: unknown): value is SkillMode {
  return value === 'copy' || value === 'link';
}

function assertSkillName(name: string): string {
  const trimmed = name.trim();
  if (!SKILL_NAME.test(trimmed)) {
    throw new SkillControlError('BAD_SKILL_NAME', `некорректное имя скилла: "${name}" (ожидается kebab-case)`);
  }
  return trimmed;
}

function isDirectory(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/** Absolute, `~`-expanded form of one `customSkillDirs` entry. */
export function resolveDir(entry: string, options: { profileDir: string; env: Env }): string {
  return resolvePoolDir(entry, options);
}

/** True when `candidate` is `root` or lives under it. */
export function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Roots a run may write into.
 *
 * A copy of a profile is edited in isolation: its `customSkillDirs` may still
 * name the live profile's mask directory and the live `$DSH_HOME/skill-pools`, and
 * writing there would quietly change the live installation. So the shared pools
 * are writable only when the target *is* the live profile.
 */
export function writableRoots(options: { profileDir: string; env: Env; live: boolean }): string[] {
  const roots = [path.resolve(options.profileDir)];
  if (options.live) roots.push(path.resolve(resolveDshHome(options.env), SKILL_POOL_ROOT));
  return roots;
}

/** Is a `customSkillDirs` entry the mask directory of this preset (by structure)? */
export function isMaskDir(abs: string, preset: string): boolean {
  return path.basename(abs) === preset && path.basename(path.dirname(abs)) === MASK_ROOT_NAME;
}

type DirEntry = {
  /** The string as written in the patch. */
  entry: string;
  /** Absolute, `~`-expanded path. */
  abs: string;
  isMask: boolean;
  writable: boolean;
};

function dirEntries(options: {
  dirs: string[];
  preset: string;
  profileDir: string;
  env: Env;
  writable: string[];
}): DirEntry[] {
  return options.dirs.map((entry) => {
    const abs = path.resolve(resolveDir(entry, { profileDir: options.profileDir, env: options.env }));
    return {
      entry,
      abs,
      isMask: isMaskDir(abs, options.preset),
      writable: options.writable.some((root) => isInside(root, abs)),
    };
  });
}

/** True when a directory is a skill (has `SKILL.md`) or a catalogue with at least one. */
export function skillRootState(dir: string): { isSkill: boolean; skills: string[] } {
  if (!isDirectory(dir)) return { isSkill: false, skills: [] };
  if (isFile(path.join(dir, MASK_STUB_FILENAME))) return { isSkill: true, skills: [path.basename(dir)] };
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return { isSkill: false, skills: [] };
  }
  const skills = entries
    .filter((name) => isFile(path.join(dir, name, MASK_STUB_FILENAME)))
    .sort((left, right) => left.localeCompare(right));
  return { isSkill: false, skills };
}

/* ------------------------------------------------------------------ catalog */

export type CatalogPlan = {
  preset: string;
  profileDir: string;
  maskDir: string;
  /** `customSkillDirs` as written. */
  currentDirs: string[];
  /** The list the plan leaves behind. */
  nextDirs: string[];
  added: string[];
  removed: string[];
  ops: WriteOp[];
  changed: boolean;
  /** Informational lines. */
  notes: string[];
  /** Lines the reader must see: something is replaced or ignored. */
  warnings: string[];
};

/** Shared preconditions: the preset exists, is unambiguous, and has no `!!js` dirs. */
function presetDirs(patchText: string, preset: string, profileDir: string, env: Env): {
  dirs: string[];
  maskDir: string;
  resolved: string[];
} {
  const state = readPresetSkillState(patchText, preset);
  if (!state.found) {
    throw new SkillControlError('PRESET_NOT_FOUND', `пресет "${preset}" не найден в профильном патче`);
  }
  if (state.unresolved.length > 0) {
    throw new SkillControlError(
      'DIRS_UNRESOLVED',
      `customSkillDirs пресета "${preset}" содержит !!js (${state.unresolved.join(', ')}): ` +
        'список нельзя переписать, не вычислив выражение; правка только вручную',
    );
  }
  const maskDir = maskDirFor(profileDir, preset);
  const dirs = state.dirs ?? [];
  const resolved = dirs.map((dir) => resolveDir(dir, { profileDir, env }));
  return { dirs, maskDir, resolved };
}

/**
 * Plan one `skills catalog` run.
 *
 * Guards: an added directory must exist and publish at least one `SKILL.md`; the
 * mask directory must stay first; the last directory cannot be removed; `!!js`
 * entries stop the run instead of being silently dropped.
 */
export function planSkillCatalog(options: {
  patchText: string;
  preset: string;
  profileDir: string;
  env: Env;
  add: string[];
  remove: string[];
  writable?: string[];
}): CatalogPlan {
  const { patchText, preset, profileDir, env } = options;
  const { dirs, maskDir, resolved } = presetDirs(patchText, preset, profileDir, env);
  const notes: string[] = [];
  const warnings: string[] = [];
  const writable = options.writable ?? writableRoots({ profileDir, env, live: true });
  const entries = dirEntries({ dirs, preset, profileDir, env, writable });

  const maskIndex = entries.findIndex((entry) => entry.isMask);
  if (maskIndex > 0) {
    throw new SkillControlError(
      'MASK_NOT_FIRST',
      `каталог масок (${entries[maskIndex]?.abs ?? ''}) не первый в customSkillDirs: ` +
        'порядок каталогов решает, поэтому правка остановлена',
    );
  }
  if (maskIndex === -1 && dirs.length > 0) {
    warnings.push(
      `каталога масок для этого профиля (${path.resolve(maskDir)}) нет в customSkillDirs: ` +
        'маски скиллов пресета сейчас не действуют',
    );
  } else if (maskIndex >= 0 && entries[maskIndex] !== undefined && !entries[maskIndex]?.writable) {
    warnings.push(`каталог масок ${entries[maskIndex]?.abs ?? ''} принадлежит другому профилю: только чтение`);
  }

  const target = new Set(resolved);
  const additions: { entry: string; resolved: string }[] = [];
  for (const raw of options.add) {
    const dir = raw.trim();
    if (dir.length === 0) continue;
    const abs = path.resolve(resolveDir(dir, { profileDir, env }));
    if (abs === path.resolve(maskDir) || isMaskDir(abs, preset)) {
      throw new SkillControlError('DIR_IS_MASK', `каталог масок нельзя добавлять как обычный каталог: ${abs}`);
    }
    if (!isDirectory(abs)) {
      throw new SkillControlError('DIR_MISSING', `каталога нет: ${abs}`);
    }
    const root = skillRootState(abs);
    if (!root.isSkill && root.skills.length === 0) {
      throw new SkillControlError(
        'DIR_WITHOUT_SKILLS',
        `в каталоге ${abs} нет ни одного SKILL.md (ни самого каталога, ни вложенного): ` +
          'такой каталог ничего не добавит',
      );
    }
    if (target.has(abs)) {
      notes.push(`уже в списке: ${abs}`);
      continue;
    }
    target.add(abs);
    additions.push({ entry: dir, resolved: abs });
    notes.push(`добавляется ${abs} (скиллов в нём: ${String(root.isSkill ? 1 : root.skills.length)})`);
  }

  const removals: { entry: string; resolved: string }[] = [];
  for (const raw of options.remove) {
    const dir = raw.trim();
    if (dir.length === 0) continue;
    const abs = path.resolve(resolveDir(dir, { profileDir, env }));
    if (abs === path.resolve(maskDir) || isMaskDir(abs, preset)) {
      throw new SkillControlError(
        'MASK_REMOVE',
        `каталог масок ${abs} удалять нельзя: без него маски скиллов перестанут действовать`,
      );
    }
    if (!target.has(abs)) {
      notes.push(`не было в списке: ${abs}`);
      continue;
    }
    target.delete(abs);
    removals.push({ entry: dir, resolved: abs });
    notes.push(`убирается ${abs}`);
  }

  const keep = dirs.filter((_, index) => !removals.some((removal) => removal.resolved === resolved[index]));
  const nextDirs = [...keep, ...additions.map((addition) => addition.entry)];
  if (nextDirs.length === 0) {
    throw new SkillControlError(
      'LAST_DIR',
      'нельзя убрать последний каталог скиллов: пресет останется без скиллов совсем',
    );
  }
  const nextResolved = nextDirs.map((dir) => path.resolve(resolveDir(dir, { profileDir, env })));
  if (maskIndex >= 0 && nextResolved[0] !== entries[maskIndex]?.abs) {
    throw new SkillControlError(
      'MASK_NOT_FIRST',
      'после правки каталог масок оказался не первым: правка остановлена',
    );
  }

  const changed = JSON.stringify(dirs) !== JSON.stringify(nextDirs);
  return {
    preset,
    profileDir,
    maskDir: path.resolve(maskDir),
    currentDirs: dirs,
    nextDirs,
    added: additions.map((addition) => addition.resolved),
    removed: removals.map((removal) => removal.resolved),
    ops: changed ? [{ op: 'setPresetSkillDirs', preset, dirs: nextDirs }] : [],
    changed,
    notes,
    warnings,
  };
}

/* ---------------------------------------------------------- grant / revoke */

export type SkillSource = {
  /** Directory that holds `SKILL.md`. */
  dir: string;
  /** Where it was found: `--from`, a pool, `~/.dsh/skills`. */
  origin: string;
};

/** One filesystem step of a grant/revoke plan. */
export type FileStep =
  | { kind: 'mkdir'; path: string }
  | { kind: 'copy'; from: string; to: string }
  | { kind: 'link'; from: string; to: string }
  | { kind: 'write'; path: string; content: string }
  | { kind: 'remove'; path: string; recursive: boolean; content: { path: string; content: string }[] };

export type GrantPlan = {
  command: 'grant';
  preset: string;
  skill: string;
  mode: SkillMode;
  profileDir: string;
  maskDir: string;
  source: SkillSource;
  /** Where the granted copy lives. */
  target: string;
  targetExists: boolean;
  /** A stub currently hides the skill from this preset. */
  masked: boolean;
  maskStubDir: string | null;
  currentDirs: string[];
  nextDirs: string[];
  dirsChanged: boolean;
  ops: WriteOp[];
  steps: FileStep[];
  changed: boolean;
  notes: string[];
  warnings: string[];
};

export type RevokePlan = {
  command: 'revoke';
  preset: string;
  skill: string;
  profileDir: string;
  maskDir: string;
  stubPath: string;
  stubExists: boolean;
  currentDirs: string[];
  nextDirs: string[];
  dirsChanged: boolean;
  ops: WriteOp[];
  steps: FileStep[];
  changed: boolean;
  notes: string[];
  warnings: string[];
};

export type SkillPlan = GrantPlan | RevokePlan;

/**
 * Directories searched for a skill that is going to be granted, in order.
 *
 * The preset's own pools come first (a skill that another preset already owns is
 * usually the intended source), then the shared `~/.dsh/skills`, then every
 * pool of every preset, then `--from`.
 */
export function skillSearchRoots(options: {
  preset: string;
  dirs: string[];
  maskDir: string;
  profileDir: string;
  env: Env;
  from?: string | null;
}): { dir: string; origin: string }[] {
  const roots: { dir: string; origin: string }[] = [];
  const maskAbs = path.resolve(options.maskDir);
  for (const dir of options.dirs) {
    const abs = path.resolve(resolveDir(dir, { profileDir: options.profileDir, env: options.env }));
    if (abs === maskAbs) continue;
    roots.push({ dir: abs, origin: `каталог пресета ${options.preset}` });
  }
  if (options.from !== undefined && options.from !== null && options.from.trim().length > 0) {
    roots.unshift({ dir: path.resolve(resolveDir(options.from, { profileDir: options.profileDir, env: options.env })), origin: '--from' });
  }
  roots.push({
    dir: path.join(resolveDshHome(options.env), 'skills'),
    origin: '$DSH_HOME/skills',
  });
  const poolsRoot = path.join(resolveDshHome(options.env), SKILL_POOL_ROOT);
  let pools: string[] = [];
  try {
    pools = fs
      .readdirSync(poolsRoot)
      .filter((name) => isDirectory(path.join(poolsRoot, name)))
      .sort((left, right) => left.localeCompare(right));
  } catch {
    pools = [];
  }
  for (const pool of pools) roots.push({ dir: path.join(poolsRoot, pool), origin: `пул ${pool}` });
  return roots;
}

/** First directory that publishes `<skill>/SKILL.md` (or is the skill itself). */
export function findSkillSource(options: {
  skill: string;
  roots: { dir: string; origin: string }[];
}): SkillSource {
  const tried: string[] = [];
  for (const root of options.roots) {
    const direct = path.join(root.dir, MASK_STUB_FILENAME);
    if (path.basename(root.dir) === options.skill && isFile(direct)) {
      return { dir: root.dir, origin: `${root.origin} (сам каталог скилла)` };
    }
    const nested = path.join(root.dir, options.skill);
    if (isFile(path.join(nested, MASK_STUB_FILENAME))) {
      return { dir: nested, origin: root.origin };
    }
    tried.push(root.dir);
  }
  throw new SkillControlError(
    'SKILL_NOT_FOUND',
    `скилл "${options.skill}" не найден; просмотрены: ${tried.join(', ')}; ` +
      'укажите каталог явно через --from <dir>',
  );
}

/** The preset's own pool (first non-mask directory), or the conventional one. */
function poolDirOf(options: {
  preset: string;
  dirs: string[];
  maskDir: string;
  profileDir: string;
  env: Env;
}): { pool: string; fromList: boolean } {
  const maskAbs = path.resolve(options.maskDir);
  for (const dir of options.dirs) {
    const abs = path.resolve(resolveDir(dir, { profileDir: options.profileDir, env: options.env }));
    if (abs === maskAbs) continue;
    return { pool: abs, fromList: true };
  }
  return { pool: path.join(resolveDshHome(options.env), SKILL_POOL_ROOT, options.preset), fromList: false };
}

/**
 * Which `customSkillDirs` entry a grant writes into, and what the list becomes.
 *
 * The pool is the first non-mask entry that is writable; a declared but foreign
 * pool (another profile's paths, seen when editing a copy) is replaced in place,
 * so the order — and therefore the mask-first rule — survives.
 */
function poolPlan(options: {
  entries: DirEntry[];
  dirs: string[];
  preset: string;
  fallbackPool: string;
}): { pool: string; nextDirs: string[]; changed: boolean; notes: string[]; warnings: string[] } {
  const notes: string[] = [];
  const warnings: string[] = [];
  const poolEntry = options.entries.find((entry) => !entry.isMask && entry.writable);
  if (poolEntry !== undefined) {
    return { pool: poolEntry.abs, nextDirs: options.dirs, changed: false, notes, warnings };
  }
  const foreign = options.entries.findIndex((entry) => !entry.isMask);
  if (foreign >= 0) {
    const nextDirs = [...options.dirs];
    nextDirs[foreign] = options.fallbackPool;
    warnings.push(
      `пул ${options.entries[foreign]?.abs ?? ''} объявлен вне цели правки: entry заменяется на ${options.fallbackPool}`,
    );
    return { pool: options.fallbackPool, nextDirs, changed: true, notes, warnings };
  }
  const maskEntry = options.entries.find((entry) => entry.isMask);
  const nextDirs = maskEntry === undefined ? [options.fallbackPool] : [options.dirs[0] as string, options.fallbackPool];
  warnings.push(`каталог пула ${options.fallbackPool} добавляется в customSkillDirs (его там не было)`);
  return { pool: options.fallbackPool, nextDirs, changed: true, notes, warnings };
}

/** Plan `skills grant`. */
export function planSkillGrant(options: {
  patchText: string;
  preset: string;
  skill: string;
  profileDir: string;
  env: Env;
  mode: SkillMode;
  from?: string | null;
  writable?: string[];
  live?: boolean;
}): GrantPlan {
  const skill = assertSkillName(options.skill);
  const { dirs, maskDir, resolved } = presetDirs(options.patchText, options.preset, options.profileDir, options.env);
  const writable = options.writable ?? writableRoots({
    profileDir: options.profileDir,
    env: options.env,
    live: options.live === true,
  });
  const entries = dirEntries({ dirs, preset: options.preset, profileDir: options.profileDir, env: options.env, writable });
  const maskIndex = entries.findIndex((entry) => entry.isMask);
  if (maskIndex > 0) {
    throw new SkillControlError(
      'MASK_NOT_FIRST',
      `каталог масок (${entries[maskIndex]?.abs ?? ''}) не первый в customSkillDirs пресета "${options.preset}": ` +
        'порядок неоднозначен, правка остановлена',
    );
  }

  const roots = skillSearchRoots({
    preset: options.preset,
    dirs,
    maskDir,
    profileDir: options.profileDir,
    env: options.env,
    from: options.from ?? null,
  });
  const source = findSkillSource({ skill, roots });

  const fallbackPool = path.join(options.profileDir, SKILL_POOL_ROOT, options.preset);
  const pool = poolPlan({ entries, dirs, preset: options.preset, fallbackPool });
  const target = path.join(pool.pool, skill);
  const targetExists = fs.existsSync(target);
  const stubDir = path.join(path.resolve(maskDir), skill);
  const masked = isFile(path.join(stubDir, MASK_STUB_FILENAME));
  const notes = [...pool.notes];
  const warnings = [...pool.warnings];

  const steps: FileStep[] = [];
  if (!isDirectory(pool.pool)) steps.push({ kind: 'mkdir', path: pool.pool });
  if (masked) {
    const stubFile = path.join(stubDir, MASK_STUB_FILENAME);
    steps.push({
      kind: 'remove',
      path: stubDir,
      recursive: true,
      content: [{ path: stubFile, content: fs.readFileSync(stubFile, 'utf8') }],
    });
    warnings.push(`заглушка ${stubDir} снимается: скилл снова виден пресету`);
  }
  if (!targetExists) {
    steps.push(
      options.mode === 'link'
        ? { kind: 'link', from: source.dir, to: target }
        : { kind: 'copy', from: source.dir, to: target },
    );
  } else {
    notes.push(`цель уже существует: ${target} (содержимое не перезаписывается)`);
  }

  const changed = !targetExists || masked || pool.changed;
  return {
    command: 'grant',
    preset: options.preset,
    skill,
    mode: options.mode,
    profileDir: options.profileDir,
    maskDir: path.resolve(maskDir),
    source,
    target,
    targetExists,
    masked,
    maskStubDir: masked ? stubDir : null,
    currentDirs: dirs,
    nextDirs: pool.nextDirs,
    dirsChanged: pool.changed,
    ops: pool.changed ? [{ op: 'setPresetSkillDirs', preset: options.preset, dirs: pool.nextDirs }] : [],
    steps: changed ? steps : [],
    changed,
    notes,
    warnings,
  };
}

/** Plan `skills revoke`. */
export function planSkillRevoke(options: {
  patchText: string;
  preset: string;
  skill: string;
  profileDir: string;
  env: Env;
  writable?: string[];
  live?: boolean;
}): RevokePlan {
  const skill = assertSkillName(options.skill);
  const { dirs, maskDir, resolved } = presetDirs(options.patchText, options.preset, options.profileDir, options.env);
  const writable = options.writable ?? writableRoots({
    profileDir: options.profileDir,
    env: options.env,
    live: options.live === true,
  });
  const entries = dirEntries({ dirs, preset: options.preset, profileDir: options.profileDir, env: options.env, writable });
  const notes: string[] = [];
  const warnings: string[] = [];
  const stubPath = maskStubPath(options.profileDir, options.preset, skill);
  const expected = renderMaskStub(skill);
  let stubExists = false;
  if (isFile(stubPath)) {
    const current = fs.readFileSync(stubPath, 'utf8');
    stubExists = current === expected;
    if (!stubExists) warnings.push(`заглушка ${stubPath} есть, но отличается от эталонной: она будет перезаписана`);
  }

  const maskAbs = path.resolve(maskDir);
  const maskIndex = entries.findIndex((entry) => entry.isMask);
  let nextDirs = dirs;
  let dirsChanged = false;
  if (maskIndex === -1) {
    nextDirs = [maskDir, ...dirs];
    dirsChanged = true;
    warnings.push(`каталог масок ${maskAbs} добавляется первым в customSkillDirs`);
  } else if (maskIndex > 0) {
    const kept = dirs.filter((_, index) => index !== maskIndex);
    nextDirs = [dirs[maskIndex] as string, ...kept];
    dirsChanged = true;
    warnings.push('каталог масок переставляется первым: порядок каталогов решает');
  }
  if (maskIndex >= 0 && entries[maskIndex] !== undefined) {
    const entry = entries[maskIndex];
    if (entry.abs !== maskAbs) {
      nextDirs = nextDirs.map((dir, index) => (index === 0 ? maskDir : dir));
      dirsChanged = true;
      warnings.push(
        `каталог масок в списке указывает на другой профиль (${entry.abs}): ` +
          `entry заменяется на ${maskAbs}, заглушка пишется в эту копию`,
      );
    }
  }

  const roots = skillSearchRoots({
    preset: options.preset,
    dirs,
    maskDir,
    profileDir: options.profileDir,
    env: options.env,
  });
  const known = roots.some(
    (root) => path.basename(root.dir) === skill || isFile(path.join(root.dir, skill, MASK_STUB_FILENAME)),
  );
  if (!known) {
    notes.push(`скилл "${skill}" не найден ни в одном каталоге: маска создаётся, чтобы скрыть имя, если оно появится`);
  }

  const steps: FileStep[] = [];
  if (!isDirectory(path.dirname(stubPath))) steps.push({ kind: 'mkdir', path: path.dirname(stubPath) });
  if (!stubExists) steps.push({ kind: 'write', path: stubPath, content: expected });

  const changed = !stubExists || dirsChanged || nextDirs !== dirs;
  return {
    command: 'revoke',
    preset: options.preset,
    skill,
    profileDir: options.profileDir,
    maskDir: maskAbs,
    stubPath,
    stubExists,
    currentDirs: dirs,
    nextDirs,
    dirsChanged,
    ops: dirsChanged ? [{ op: 'setPresetSkillDirs', preset: options.preset, dirs: nextDirs }] : [],
    steps: changed ? steps : [],
    changed,
    notes,
    warnings,
  };
}

/** Result of running the filesystem steps of a plan. */
export type FileRun = {
  createdDirs: string[];
  createdFiles: { path: string; content: string | null }[];
  removed: { path: string; content: { path: string; content: string }[] }[];
};

function copyDir(from: string, to: string, created: FileRun): void {
  fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
  // Record every directory and file the copy created, so undo can take them back.
  created.createdDirs.push(to);
  const walk = (dir: string): void => {
    void dir;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { created.createdDirs.push(full); walk(full); }
      else if (entry.isFile()) created.createdFiles.push({ path: full, content: null });
    }
  };
  walk(to);
}

/** Execute a plan's filesystem steps. Files are only touched by `--apply` callers. */
export function runFileSteps(steps: FileStep[]): FileRun {
  const run: FileRun = { createdDirs: [], createdFiles: [], removed: [] };
  for (const step of steps) {
    switch (step.kind) {
      case 'mkdir': {
        const missing: string[] = [];
        let cursor = step.path;
        while (!fs.existsSync(cursor)) {
          missing.unshift(cursor);
          const parent = path.dirname(cursor);
          if (parent === cursor) break;
          cursor = parent;
        }
        fs.mkdirSync(step.path, { recursive: true });
        run.createdDirs.push(...missing);
        break;
      }
      case 'copy':
        copyDir(step.from, step.to, run);
        break;
      case 'link':
        fs.symlinkSync(step.from, step.to, 'dir');
        run.createdFiles.push({ path: step.to, content: null });
        break;
      case 'write':
        fs.mkdirSync(path.dirname(step.path), { recursive: true });
        fs.writeFileSync(step.path, step.content, 'utf8');
        run.createdFiles.push({ path: step.path, content: step.content });
        break;
      case 'remove':
        fs.rmSync(step.path, { recursive: step.recursive, force: true });
        run.removed.push({ path: step.path, content: step.content });
        break;
    }
  }
  return run;
}

/** True when both plans target nothing on disk (pure no-op repeats). */
export function isEmptyPlan(plan: SkillPlan): boolean {
  return !plan.changed;
}

/** Re-exported for the commands, so the mask root name lives in one place. */
export const SKILL_MASK_ROOT = MASK_ROOT_NAME;

/** Mask error is part of the public surface of this module's callers. */
export { MaskError };
