/**
 * Path resolution for DSH profiles.
 *
 * Layered config of DSH (see docs/v0-plan.md):
 *   bundle patches -> profiles/<p>/cordis.patch.yml -> $DSH_HOME/cordis.patch.yml -> --patch
 *
 * All resolvers are pure: they take an explicit environment object instead of
 * reading process.env implicitly, so they are testable without side effects.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type Env = Record<string, string | undefined>;

/** Patch file name used both for a profile layer and for the home layer. */
export const PATCH_FILENAME = 'cordis.patch.yml';

/** Profile used when --profile is not given. */
export const DEFAULT_PROFILE = 'web';

/** Error with a stable machine-readable code. */
export class PathError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'PathError';
    this.code = code;
  }
}

/** User home directory, taken from the provided env (falls back to os.homedir()). */
export function homeDir(env: Env = process.env): string {
  const fromEnv = env.HOME?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : os.homedir();
}

function expandTilde(value: string, env: Env): string {
  if (value === '~') return homeDir(env);
  if (value.startsWith('~/')) return path.join(homeDir(env), value.slice(2));
  return value;
}

/**
 * Resolve the DSH root.
 * Precedence: $DSH_HOME (with `~` expansion) -> $HOME/.dsh -> os.homedir()/.dsh.
 * The result is absolute and normalized.
 */
export function resolveDshHome(env: Env = process.env): string {
  const raw = env.DSH_HOME?.trim();
  const candidate =
    raw && raw.length > 0
      ? expandTilde(raw, env)
      : path.join(homeDir(env), '.dsh');
  return path.resolve(candidate);
}

/**
 * Resolve the agents home: $DSH_AGENTS_HOME -> $HOME/.agents.
 * Mirrors `resolveAgentsHome` from `@deepseek-ai/dsh-home-paths`, which the
 * engine's skill-filesystem uses for its `user-agents` skill root.
 */
export function resolveAgentsHome(env: Env = process.env): string {
  const raw = env.DSH_AGENTS_HOME?.trim();
  if (raw !== undefined && raw.length > 0) return path.resolve(expandTilde(raw, env));
  return path.join(homeDir(env), '.agents');
}

/** True when the string is a safe single-segment profile name. */
export function isValidProfileName(name: string): boolean {
  const value = (name ?? '').trim();
  if (value.length === 0) return false;
  // No path separators, no dot-only names, no leading dot/dash.
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

/** Validate a profile name and return it trimmed; throws PathError otherwise. */
export function assertProfileName(name: string): string {
  const value = (name ?? '').trim();
  if (!isValidProfileName(value)) {
    throw new PathError(
      'INVALID_PROFILE_NAME',
      `некорректное имя профиля: "${name}" (ожидается простое имя, например "web")`,
    );
  }
  return value;
}

/** Directory of a profile: $DSH_HOME/profiles/<profile>. */
export function resolveProfileDir(profile: string, env: Env = process.env): string {
  return path.join(resolveDshHome(env), 'profiles', assertProfileName(profile));
}

/** Profile write-target layer: $DSH_HOME/profiles/<profile>/cordis.patch.yml. */
export function resolveProfilePatchPath(profile: string, env: Env = process.env): string {
  return path.join(resolveProfileDir(profile, env), PATCH_FILENAME);
}

/** Home layer: $DSH_HOME/cordis.patch.yml. */
export function resolveHomePatchPath(env: Env = process.env): string {
  return path.join(resolveDshHome(env), PATCH_FILENAME);
}

/** Non-throwing description of one file on disk. */
export type FileState = {
  path: string;
  exists: boolean;
  bytes: number | null;
};

/** Read-only stat of a path; never creates or writes anything. */
export function fileState(filePath: string): FileState {
  try {
    const stat = fs.statSync(filePath);
    return {
      path: filePath,
      exists: stat.isFile(),
      bytes: stat.isFile() ? stat.size : null,
    };
  } catch {
    return { path: filePath, exists: false, bytes: null };
  }
}

/** Ensure the profile directory exists; throws a readable PathError if not. */
export function assertProfileExists(profile: string, env: Env = process.env): string {
  const dir = resolveProfileDir(profile, env);
  let isDir = false;
  try {
    isDir = fs.statSync(dir).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    throw new PathError(
      'PROFILE_NOT_FOUND',
      `профиль не найден: "${assertProfileName(profile)}" (нет каталога ${dir})`,
    );
  }
  return dir;
}
