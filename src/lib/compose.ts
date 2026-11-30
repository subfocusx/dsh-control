/**
 * Composed profile tree for one DSH profile.
 *
 * Primary path: run the engine's own config dump (`dsh --profile <p>
 * --dump-config`) against a *mirror* of the profile directory, so the engine
 * writes its root `cordis.yml` inside a temp dir and the live `$DSH_HOME` is
 * never touched. The dump is composed through the include plugin's patch
 * algorithm: every bundle layer, then the profile's `cordis.patch.yml`, then the
 * home layer.
 *
 * Fallback path (`source: "profile-only"`): the engine cannot be found or fails,
 * so the profile patch and the bundle patches named in
 * `package.json#dsh.profile.bundles` are merged here with a simplified patch
 * algorithm. The report says so explicitly; nothing pretends to be composed.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

import {
  PATCH_FILENAME,
  assertProfileExists,
  homeDir,
  resolveDshHome,
  resolveHomePatchPath,
  resolveProfileDir,
  resolveProfilePatchPath,
  type Env,
} from './paths.ts';
import { parseCordisYaml, type UnknownTag } from './yaml.ts';

/** A single composed plugin row (as parsed from YAML). */
export type Row = Record<string, unknown>;

/** Package name of an agent preset declaration row. */
export const AGENT_PRESET_NAME = '@deepseek-ai/dsh-agent-preset';

/** Engine launch failure, always recoverable through the profile-only path. */
export class ComposeError extends Error {
  readonly code: string;
  readonly diagnostics: string[];

  constructor(code: string, message: string, diagnostics: string[] = []) {
    super(message);
    this.name = 'ComposeError';
    this.code = code;
    this.diagnostics = diagnostics;
  }
}

/** Result of one engine invocation. */
export type EngineRunResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
};

/** Injectable engine runner (tests replace it with a canned dump). */
export type EngineRun = (input: {
  engine: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  timeoutMs: number;
}) => EngineRunResult;

export type ComposeOptions = {
  profile: string;
  env?: Env;
  /** Explicit path to the engine's `lib/bin.js`; otherwise auto-detected. */
  enginePath?: string | null;
  /** Test seam: run the engine differently. */
  runEngine?: EngineRun;
  timeoutMs?: number;
  /** Temp dir for the profile mirror (defaults to `os.tmpdir()`). */
  tmpDir?: string;
  /**
   * Explicit profile directory to compose, instead of `$DSH_HOME/profiles/<p>`.
   * Used by the write-layer to compose a profile *copy* without touching it.
   */
  profileDir?: string;
  /**
   * When set, the profile patch in the mirror is replaced with this text.
   * Nothing is written anywhere except the throwaway mirror.
   */
  patchText?: string;
};

/** Composed tree plus everything the report needs to stay honest. */
export type ComposeResult = {
  source: 'composed' | 'profile-only';
  /** Top-level plugin rows. */
  tree: Row[];
  /** Tags kept verbatim (`!!js`, unknown tags). */
  unknownTags: UnknownTag[];
  /** Human-readable diagnostics for stderr. */
  diagnostics: string[];
  /** Notes that belong in the report. */
  notes: string[];
  /** Engine entry point actually used, or null when it was not found. */
  engine: string | null;
  /** Profile-managed preset ids (declared in the profile layer). */
  managedPresetIds: string[];
  /** Files the composition read. */
  layers: { profile: string; home: string | null; bundles: string[] };
};

/** Default engine runner: spawn the engine, never boot an app profile. */
export const defaultRunEngine: EngineRun = ({ engine, args, env, cwd, timeoutMs }) => {
  const result = spawnSync(process.execPath, [engine, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error === undefined ? undefined : String(result.error),
  };
};

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function isDir(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/** `link:`/`file:` dependencies declared by a profile manifest. */
function readLinkDependencies(profileDir: string): Record<string, string> {
  const manifestPath = path.join(profileDir, 'package.json');
  if (!isFile(manifestPath)) return {};
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      dependencies?: Record<string, unknown>;
    };
    const out: Record<string, string> = {};
    for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
      if (typeof spec !== 'string') continue;
      if (spec.startsWith('link:')) out[name] = path.resolve(profileDir, spec.slice('link:'.length));
      else if (spec.startsWith('file:')) out[name] = path.resolve(profileDir, spec.slice('file:'.length));
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Expose a profile's `node_modules` inside the mirror.
 *
 * When the profile directory itself is copied elsewhere (the write-layer
 * target copy), relative symlinks inside its `node_modules` may no longer
 * resolve: `cp -a` keeps `../../../../...` links whose depth now points outside
 * the copy. A whole-directory symlink is therefore only safe for the original
 * profile; for a copy every entry becomes an absolute link, and a broken
 * `link:` dependency is repaired from the manifest. Nothing is written into the
 * source directory.
 */
function linkNodeModules(sourceProfileDir: string, mirrorProfileDir: string, exactLayout: boolean): void {
  const modules = path.join(sourceProfileDir, 'node_modules');
  if (!isDir(modules)) return;

  let modulesIsLink = false;
  try {
    modulesIsLink = fs.lstatSync(modules).isSymbolicLink();
  } catch {
    modulesIsLink = false;
  }

  if (!exactLayout || modulesIsLink) {
    try {
      fs.symlinkSync(modules, path.join(mirrorProfileDir, 'node_modules'), 'dir');
      return;
    } catch {
      // Fall through to the per-entry layout below.
    }
  }

  const mirrorModules = path.join(mirrorProfileDir, 'node_modules');
  fs.mkdirSync(mirrorModules, { recursive: true });
  const linkDeps = readLinkDependencies(sourceProfileDir);

  for (const entry of fs.readdirSync(modules, { withFileTypes: true })) {
    const source = path.join(modules, entry.name);
    const destination = path.join(mirrorModules, entry.name);
    let target = source;
    try {
      if (fs.lstatSync(source).isSymbolicLink()) {
        try {
          target = fs.realpathSync(source);
        } catch {
          target = linkDeps[entry.name] ?? source;
        }
      } else {
        target = source;
      }
      fs.symlinkSync(target, destination, entry.isDirectory() ? 'dir' : 'file');
    } catch {
      try {
        fs.cpSync(source, destination, { recursive: true, dereference: false });
      } catch {
        // A package that cannot be mirrored is left out; the engine reports it.
      }
    }
  }
}

function resolvePackageBin(fromDir: string): string | null {
  try {
    const require = createRequire(path.join(fromDir, 'noop.js'));
    const manifest = require.resolve('@deepseek-ai/dsh/package.json');
    const bin = path.join(path.dirname(manifest), 'lib', 'bin.js');
    return isFile(bin) ? bin : null;
  } catch {
    return null;
  }
}

/**
 * Locate the engine entry point.
 *
 * Precedence: `$DSH_CONTROL_ENGINE` -> resolvable `@deepseek-ai/dsh` from the
 * profile dir, `$DSH_HOME`, `$HOME`, the cwd and this repository ->
 * `$HOME/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js` (the local install
 * layout this tool was written against).
 */
export function resolveEnginePath(env: Env = process.env): string | null {
  const explicit = env.DSH_CONTROL_ENGINE?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    const candidate = path.resolve(explicit);
    if (isFile(candidate)) return candidate;
  }

  const roots = [
    path.join(resolveDshHome(env), 'profiles'),
    resolveDshHome(env),
    homeDir(env),
    process.cwd(),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'),
  ];
  for (const root of roots) {
    const found = resolvePackageBin(root);
    if (found !== null) return found;
  }

  const conventional = path.join(homeDir(env), 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  if (isFile(conventional)) return conventional;

  return null;
}

/**
 * Build a throwaway mirror of the parts of a profile the dump needs.
 *
 * The engine rewrites `<profile dir>/cordis.yml` whenever it loads a profile, so
 * it must never see the live directory: writing there would violate the
 * read-only guarantee of `check`. `node_modules` is symlinked, never copied.
 */
export function buildProfileMirror(
  profile: string,
  env: Env = process.env,
  tmpDir: string = os.tmpdir(),
  sourceDir?: string,
): { root: string; profileDir: string; cleanup: () => void } {
  const liveDir = sourceDir ?? assertProfileExists(profile, env);
  const root = fs.mkdtempSync(path.join(tmpDir, 'dsh-control-compose-'));
  const profileDir = path.join(root, 'profiles', profile);

  const cleanup = (): void => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // A leftover temp dir is harmless; the live profile is untouched.
    }
  };

  try {
    fs.mkdirSync(profileDir, { recursive: true });

    for (const name of ['package.json', 'cordis.patch.yml', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
      const source = path.join(liveDir, name);
      if (isFile(source)) fs.copyFileSync(source, path.join(profileDir, name));
    }

    linkNodeModules(liveDir, profileDir, sourceDir !== undefined);

    const homePatch = resolveHomePatchPath(env);
    if (isFile(homePatch)) fs.copyFileSync(homePatch, path.join(root, PATCH_FILENAME));
  } catch (error) {
    cleanup();
    throw error;
  }

  return { root, profileDir, cleanup };
}

/** Read and parse a patch-list file; returns [] when it is absent. */
export function loadPatchEntries(
  filePath: string,
  label = filePath,
): { entries: Row[]; unknownTags: UnknownTag[] } {
  if (!isFile(filePath)) return { entries: [], unknownTags: [] };
  const text = fs.readFileSync(filePath, 'utf8');
  const parsed = parseCordisYaml(text, { label });
  if (!Array.isArray(parsed.value)) {
    throw new ComposeError('PATCH_NOT_A_LIST', `${label}: патч-лист должен быть массивом верхнего уровня`);
  }
  return { entries: parsed.value as Row[], unknownTags: parsed.unknownTags };
}

/** Parse a patch list from text (used when the write-layer composes pending content). */
function parsePatchText(text: string, label: string): { entries: Row[]; unknownTags: UnknownTag[] } {
  const parsed = parseCordisYaml(text, { label });
  if (!Array.isArray(parsed.value)) {
    throw new ComposeError('PATCH_NOT_A_LIST', `${label}: патч-лист должен быть массивом верхнего уровня`);
  }
  return { entries: parsed.value as Row[], unknownTags: parsed.unknownTags };
}

/** Rows carried by one patch list: `insert` entries expand in place. */
export function flattenPatchRows(entries: Row[]): Row[] {
  const rows: Row[] = [];
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue;
    const insert = (entry as { insert?: unknown }).insert;
    if (Array.isArray(insert)) {
      for (const row of insert) {
        if (row !== null && typeof row === 'object' && !Array.isArray(row)) rows.push(row as Row);
      }
      continue;
    }
    if (typeof (entry as { name?: unknown }).name === 'string') rows.push(entry);
  }
  return rows;
}

/**
 * Simplified patch application used only by the profile-only fallback.
 *
 * Per docs/v0-plan.md a targeted entry replaces `config` wholesale (no merge),
 * so that is what this does; `insert` appends new rows.
 */
export function mergePatchRows(base: Row[], entries: Row[]): Row[] {
  const rows = base.map((row) => ({ ...row }));
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue;
    const insert = (entry as { insert?: unknown }).insert;
    if (Array.isArray(insert)) {
      for (const row of insert) {
        if (row !== null && typeof row === 'object' && !Array.isArray(row)) rows.push({ ...(row as Row) });
      }
      continue;
    }
    const id = (entry as { id?: unknown }).id;
    if (typeof id !== 'string') continue;
    const index = rows.findIndex((row) => row.id === id);
    const patch: Record<string, unknown> = {};
    for (const key of ['name', 'config', 'disabled', 'group', 'isolate']) {
      if (Object.hasOwn(entry, key)) patch[key] = (entry as Record<string, unknown>)[key];
    }
    if (index >= 0) rows[index] = { ...rows[index], ...patch };
    else rows.push({ id, ...patch });
  }
  return rows;
}

/** Preset ids declared (inserted or overridden) by one patch list. */
export function collectPatchPresetIds(entries: Row[]): string[] {
  const ids: string[] = [];
  const consider = (row: Row): void => {
    if (row.name !== AGENT_PRESET_NAME) return;
    const config = row.config;
    if (config === null || typeof config !== 'object') return;
    const id = (config as { id?: unknown }).id;
    if (typeof id === 'string' && id.length > 0 && !ids.includes(id)) ids.push(id);
  };
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue;
    const insert = (entry as { insert?: unknown }).insert;
    if (Array.isArray(insert)) {
      for (const row of insert) {
        if (row !== null && typeof row === 'object' && !Array.isArray(row)) consider(row as Row);
      }
      continue;
    }
    consider(entry);
  }
  return ids;
}

/** Bundle patch directories resolvable for a profile, in bundle order. */
export function collectBundlePatches(profileDir: string, enginePath: string | null): string[] {
  const manifestPath = path.join(profileDir, 'package.json');
  if (!isFile(manifestPath)) return [];
  let manifest: { dsh?: { profile?: { bundles?: unknown } } };
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as typeof manifest;
  } catch {
    return [];
  }
  const bundles = manifest.dsh?.profile?.bundles;
  if (!Array.isArray(bundles)) return [];

  const roots = [path.join(profileDir, 'node_modules')];
  if (enginePath !== null) roots.push(path.resolve(path.dirname(enginePath), '..', '..', '..'));

  const found: string[] = [];
  for (const bundle of bundles) {
    if (typeof bundle !== 'string') continue;
    for (const root of roots) {
      const candidate = path.join(root, bundle, PATCH_FILENAME);
      if (isFile(candidate)) {
        found.push(candidate);
        break;
      }
    }
  }
  return found;
}

/** Compose with the engine; throws {@link ComposeError} when that is impossible. */
function composeWithEngine(
  options: Required<Pick<ComposeOptions, 'profile'>> & ComposeOptions,
  engine: string,
  env: Env,
): { tree: Row[]; unknownTags: UnknownTag[]; diagnostics: string[] } {
  const run = options.runEngine ?? defaultRunEngine;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const mirror = buildProfileMirror(
    options.profile,
    env,
    options.tmpDir ?? os.tmpdir(),
    options.profileDir,
  );
  const diagnostics: string[] = [];

  try {
    if (options.patchText !== undefined) {
      fs.writeFileSync(path.join(mirror.profileDir, PATCH_FILENAME), options.patchText, 'utf8');
    }
    const childEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries({ ...process.env, ...env })) {
      if (typeof value === 'string' && !key.startsWith('DSH_CONTROL_')) childEnv[key] = value;
    }
    childEnv.DSH_HOME = mirror.root;
    childEnv.HOME = homeDir(env);

    const result = run({
      engine,
      args: ['--profile', options.profile, '--dump-config'],
      env: childEnv,
      cwd: mirror.root,
      timeoutMs,
    });

    if (result.error !== undefined) {
      throw new ComposeError('ENGINE_SPAWN_FAILED', `движок не запустился: ${result.error}`, [
        `engine: ${engine}`,
      ]);
    }
    if (result.status !== 0) {
      const tail = result.stderr.trim().split('\n').slice(-4).join(' | ');
      throw new ComposeError('ENGINE_DUMP_FAILED', `--dump-config завершился с кодом ${String(result.status)}: ${tail}`, [
        `engine: ${engine}`,
      ]);
    }
    if (result.stdout.trim().length === 0) {
      throw new ComposeError('ENGINE_DUMP_EMPTY', '--dump-config вернул пустой вывод', [`engine: ${engine}`]);
    }

    const parsed = parseCordisYaml(result.stdout, { label: `${engine} --dump-config` });
    if (!Array.isArray(parsed.value)) {
      throw new ComposeError('ENGINE_DUMP_NOT_A_LIST', 'собранное дерево должно быть массивом верхнего уровня');
    }
    if (result.stderr.trim().length > 0) {
      diagnostics.push(`движок (stderr): ${result.stderr.trim().split('\n').slice(0, 3).join(' | ')}`);
    }
    diagnostics.push(`источник: composed, движок ${engine}, зеркало профиля ${mirror.root}`);
    return { tree: parsed.value as Row[], unknownTags: parsed.unknownTags, diagnostics };
  } finally {
    mirror.cleanup();
  }
}

/** Fallback composition: profile layer plus resolvable bundle patches. */
function composeProfileOnly(
  profile: string,
  env: Env,
  engine: string | null,
  diagnostics: string[],
  options: { profileDir?: string; patchText?: string } = {},
): { tree: Row[]; unknownTags: UnknownTag[]; bundleFiles: string[] } {
  const profileDir = options.profileDir ?? resolveProfileDir(profile, env);
  const profilePatch = options.patchText === undefined
    ? resolveProfilePatchPath(profile, env)
    : path.join(profileDir, PATCH_FILENAME);
  const unknownTags: UnknownTag[] = [];
  let rows: Row[] = [];

  const bundleFiles = collectBundlePatches(profileDir, engine);
  for (const file of bundleFiles) {
    const loaded = loadPatchEntries(file);
    unknownTags.push(...loaded.unknownTags);
    rows = mergePatchRows(rows, loaded.entries);
  }
  diagnostics.push(
    bundleFiles.length === 0
      ? 'fallback: bundle-патчи не найдены (bundle-слой не применён)'
      : `fallback: применено bundle-патчей: ${String(bundleFiles.length)}`,
  );

  const profileLayer =
    options.patchText === undefined
      ? loadPatchEntries(profilePatch)
      : parsePatchText(options.patchText, profilePatch);
  unknownTags.push(...profileLayer.unknownTags);
  rows = mergePatchRows(rows, profileLayer.entries);
  diagnostics.push(`fallback: профильный слой ${profilePatch}`);

  return { tree: rows, unknownTags, bundleFiles };
}

/**
 * Obtain the profile tree, composed when possible.
 *
 * Never throws for engine absence: the result carries `source` so the report can
 * state exactly what was seen.
 */
export function composeProfile(options: ComposeOptions): ComposeResult {
  const env = options.env ?? process.env;
  const profile = options.profile;
  const sourceDir = options.profileDir ?? assertProfileExists(profile, env);

  const engine = options.enginePath === undefined ? resolveEnginePath(env) : options.enginePath;
  const profilePatch =
    options.patchText === undefined
      ? resolveProfilePatchPath(profile, env)
      : path.join(sourceDir, PATCH_FILENAME);
  const homePatch = isFile(resolveHomePatchPath(env)) ? resolveHomePatchPath(env) : null;

  // Ownership is read straight from the profile layer: it does not depend on the
  // engine and stays identical in both modes.
  const profileLayer =
    options.patchText === undefined
      ? loadPatchEntries(profilePatch)
      : parsePatchText(options.patchText, profilePatch);
  const managedPresetIds = collectPatchPresetIds(profileLayer.entries);

  const diagnostics: string[] = [];

  if (engine !== null) {
    try {
      const composed = composeWithEngine({ ...options, profile }, engine, env);
      return {
        source: 'composed',
        tree: composed.tree,
        unknownTags: composed.unknownTags,
        diagnostics: [...diagnostics, ...composed.diagnostics],
        notes: [],
        engine,
        managedPresetIds,
        layers: { profile: profilePatch, home: homePatch, bundles: [] },
      };
    } catch (error) {
      const code = error instanceof ComposeError ? error.code : 'ENGINE_FAILED';
      const message = error instanceof Error ? error.message : String(error);
      diagnostics.push(`warning: движок недоступен (${code}): ${message}`);
      if (error instanceof ComposeError) diagnostics.push(...error.diagnostics);
    }
  } else {
    diagnostics.push('warning: движок DSH не найден (см. DSH_CONTROL_ENGINE)');
  }

  diagnostics.push('source: profile-only — упрощённая композиция, не полное дерево движка');
  const fallback = composeProfileOnly(profile, env, engine, diagnostics, {
    profileDir: sourceDir,
    ...(options.patchText === undefined ? {} : { patchText: options.patchText }),
  });
  return {
    source: 'profile-only',
    tree: fallback.tree,
    unknownTags: fallback.unknownTags,
    diagnostics,
    notes: [
      'source=profile-only: дерево собрано упрощённым алгоритмом (профильный слой + найденные bundle-патчи); !!js не вычислялся',
    ],
    engine,
    managedPresetIds,
    layers: { profile: profilePatch, home: homePatch, bundles: fallback.bundleFiles },
  };
}
