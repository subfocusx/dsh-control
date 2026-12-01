/**
 * Write-target resolution and the "copy only" guard (docs/v0-plan.md, B7).
 *
 * The live profile is never a default write target. `apply` and `rollback`
 * require an explicit `--target-copy` directory; if that directory *is* the live
 * profile (including through a symlink), the command refuses unless the operator
 * passes `--i-know`. Paths are compared after `realpath`, so `cp -a` copies,
 * symlinks and relative paths cannot bypass the guard.
 */

import fs from 'node:fs';
import path from 'node:path';

import { PATCH_FILENAME, resolveProfileDir, type Env } from './paths.ts';
import { sha256File } from './write.ts';

/** Target-copy validation failed; the caller maps this to exit code 2. */
export class TargetError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'TargetError';
    this.code = code;
  }
}

function realpathOrResolve(candidate: string): string {
  try {
    return fs.realpathSync(candidate);
  } catch {
    return path.resolve(candidate);
  }
}

function isDirectory(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Resolve a **read-only** target: the live profile by default, or an explicit
 * copy.
 *
 * `plan` never writes, so it does not need the copy-only guard; `apply` and
 * `rollback` keep using {@link resolveWriteTarget} and still refuse the live
 * profile without `--i-know`.
 *
 * @throws {TargetError} when the directory is missing or carries no patch.
 */
export function resolveReadTarget(options: {
  profile: string;
  env?: Env;
  targetCopy: string | null;
}): WriteTarget {
  const env = options.env ?? process.env;
  const liveDir = resolveProfileDir(options.profile, env);
  const explicit = options.targetCopy !== null && options.targetCopy.trim().length > 0;
  const dir = explicit ? path.resolve(options.targetCopy as string) : liveDir;

  if (!isDirectory(dir)) {
    throw new TargetError(
      'TARGET_NOT_A_DIRECTORY',
      explicit ? `--target-copy не каталог: ${dir}` : `профиль не найден: ${dir}`,
    );
  }

  const patchPath = path.join(dir, PATCH_FILENAME);
  if (!fs.existsSync(patchPath)) {
    throw new TargetError('TARGET_PATCH_MISSING', `в ${dir} нет ${PATCH_FILENAME}: это не профиль`);
  }

  const live = realpathOrResolve(dir) === realpathOrResolve(liveDir);
  return { dir, patchPath, live, sha256: sha256File(patchPath) };
}

export type WriteTarget = {
  /** Profile directory being written (a copy unless --i-know was given). */
  dir: string;
  /** `cordis.patch.yml` inside that directory. */
  patchPath: string;
  /** True when `dir` resolves to the live `$DSH_HOME/profiles/<profile>`. */
  live: boolean;
  /** sha256 of the patch before the run, or null when it is unreadable. */
  sha256: string | null;
};

/**
 * Resolve and guard a write target.
 *
 * @throws {TargetError} when the copy is missing, is not a profile directory,
 *   or is the live profile without `iKnow`.
 */
export function resolveWriteTarget(options: {
  profile: string;
  env?: Env;
  targetCopy: string | null;
  iKnow?: boolean;
}): WriteTarget {
  const env = options.env ?? process.env;
  const liveDir = resolveProfileDir(options.profile, env);

  const copy = options.targetCopy === null || options.targetCopy === undefined ? '' : options.targetCopy.trim();
  if (copy.length === 0) {
    // `--target-copy` is the explicit way to name a copy. `--i-know` alone is an
    // equally explicit statement, and it can only mean one thing: the live
    // profile. Without either, nothing is written.
    if (options.iKnow !== true) {
      throw new TargetError(
        'TARGET_COPY_REQUIRED',
        `--target-copy обязателен: write-layer пишет только в копию профиля (например: cp -a ${liveDir} /tmp/wl-copy). ` +
          'Запись в живой профиль — это --i-know вместо --target-copy',
      );
    }
    const livePatch = path.join(realpathOrResolve(liveDir), PATCH_FILENAME);
    if (!fs.existsSync(livePatch)) {
      throw new TargetError('TARGET_PATCH_MISSING', `в ${liveDir} нет ${PATCH_FILENAME}: это не профиль`);
    }
    return { dir: realpathOrResolve(liveDir), patchPath: livePatch, live: true, sha256: sha256File(livePatch) };
  }

  const dir = path.resolve(options.targetCopy);
  if (!isDirectory(dir)) {
    throw new TargetError('TARGET_NOT_A_DIRECTORY', `--target-copy не каталог: ${dir}`);
  }

  const resolvedDir = realpathOrResolve(dir);
  const resolvedLive = realpathOrResolve(liveDir);
  const live = resolvedDir === resolvedLive;

  if (live && options.iKnow !== true) {
    throw new TargetError(
      'LIVE_TARGET_REFUSED',
      `отказ: ${resolvedDir} — живой профиль. По умолчанию запись разрешена только в копию; ` +
        'для осознанной записи в живой профиль добавьте --i-know (и помните: HMR применит правку к живым сессиям)',
    );
  }

  const patchPath = path.join(dir, PATCH_FILENAME);
  if (!fs.existsSync(patchPath)) {
    throw new TargetError('TARGET_PATCH_MISSING', `в ${dir} нет ${PATCH_FILENAME}: это не копия профиля`);
  }

  return { dir, patchPath, live, sha256: sha256File(patchPath) };
}
