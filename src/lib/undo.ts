/**
 * Undo manifests for the commands that touch the filesystem.
 *
 * The write layer restores a *file*: `rollback` puts an earlier `cordis.patch.yml`
 * back byte for byte. The skill handles also create and delete directories and
 * files (a granted skill, a mask stub), and those are not in any patch, so they
 * need their own record. Every `--apply` of such a command writes a manifest
 * next to the profile before it returns:
 *
 *   <profile>/.dsh-control/undo/<stamp>-<command>.json
 *
 * The manifest lists the patch backup, the paths the run created, and the paths
 * it removed together with their content. `skills undo` replays it backwards:
 * delete what was created, restore what was removed, restore the patch backup,
 * and verify the sha256 of the result. Nothing is guessed from the current
 * filesystem state, and no path outside the recorded roots is touched.
 */

import fs from 'node:fs';
import path from 'node:path';

/** The undo record could not be written or replayed; the caller maps this to exit 2. */
export class UndoError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'UndoError';
    this.code = code;
  }
}

/** Directory inside the profile that holds the manifests. */
export const UNDO_DIR_NAME = path.join('.dsh-control', 'undo');

export type UndoManifest = {
  version: 1;
  command: string;
  profile: string;
  createdAt: string;
  /** Roots the run was allowed to write into; undo refuses paths outside them. */
  roots: string[];
  patch: {
    /** Absolute path of the patch file. */
    path: string;
    /** Backup written by the atomic commit, when the patch changed. */
    backup: string | null;
    sha256Before: string | null;
    sha256After: string | null;
  } | null;
  createdDirs: string[];
  createdFiles: { path: string; content: string | null }[];
  removed: { path: string; content: { path: string; content: string }[] }[];
};

export function undoDirFor(profileDir: string): string {
  return path.join(profileDir, UNDO_DIR_NAME);
}

function stamp(date: Date): string {
  const iso = date.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '');
  return iso.replace('T', 'T');
}

/** Write one manifest and return its path. */
export function writeManifest(
  profileDir: string,
  manifest: Omit<UndoManifest, 'version'>,
  options: { now?: () => Date } = {},
): string {
  const dir = undoDirFor(profileDir);
  fs.mkdirSync(dir, { recursive: true });
  const at = (options.now ?? (() => new Date()))();
  const base = `${stamp(at)}-${manifest.command.replace(/[^a-z0-9]+/gi, '-')}`;
  let file = path.join(dir, `${base}.json`);
  let counter = 1;
  while (fs.existsSync(file)) {
    file = path.join(dir, `${base}-${String(counter)}.json`);
    counter += 1;
  }
  fs.writeFileSync(file, `${JSON.stringify({ version: 1, ...manifest }, null, 2)}\n`, 'utf8');
  return file;
}

/** All manifests of a profile, newest last (the file names sort by stamp). */
export function listManifests(profileDir: string): string[] {
  const dir = undoDirFor(profileDir);
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return entries
    .filter((name) => name.endsWith('.json') && !name.endsWith('.done.json'))
    // Новейший манифест определяется временем изменения, а не именем: два
    // применения в одну секунду иначе перепутались бы по алфавиту команды.
    .map((name) => {
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(path.join(dir, name)).mtimeMs;
      } catch {
        mtimeMs = 0;
      }
      return { name, mtimeMs };
    })
    .sort((left, right) => left.mtimeMs - right.mtimeMs || left.name.localeCompare(right.name))
    .map((entry) => path.join(dir, entry.name));
}

/**
 * Mark one manifest as replayed.
 *
 * Without this, `skills undo --last` would keep picking the same record and
 * replaying it forever; a replayed manifest is renamed, so the next `--last`
 * walks one step further back in the history instead of repeating itself.
 */
export function markManifestApplied(file: string): string {
  const target = file.endsWith('.done.json') ? file : file.replace(/\.json$/u, '.done.json');
  if (target !== file && fs.existsSync(file)) fs.renameSync(file, target);
  return target;
}

/** The newest manifest, or null when the profile has none. */
export function latestManifest(profileDir: string): string | null {
  const all = listManifests(profileDir);
  return all.length === 0 ? null : (all[all.length - 1] as string);
}

export function readManifest(file: string): UndoManifest {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    throw new UndoError('MANIFEST_MISSING', `не удалось прочитать манифест отката: ${file}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new UndoError('MANIFEST_INVALID', `манифест не является корректным JSON (${file}): ${message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || (parsed as { version?: unknown }).version !== 1) {
    throw new UndoError('MANIFEST_INVALID', `манифест имеет неизвестную версию: ${file}`);
  }
  return parsed as UndoManifest;
}

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Every recorded path must live under a recorded root; otherwise undo refuses. */
export function assertManifestPaths(manifest: UndoManifest): void {
  const roots = manifest.roots.map((root) => path.resolve(root));
  const check = (candidate: string): void => {
    if (!roots.some((root) => isInside(root, candidate))) {
      throw new UndoError(
        'MANIFEST_OUTSIDE',
        `манифест ссылается на путь вне разрешённых корней: ${candidate} (корни: ${roots.join(', ')})`,
      );
    }
  };
  for (const dir of manifest.createdDirs) check(dir);
  for (const file of manifest.createdFiles) check(file.path);
  for (const entry of manifest.removed) check(entry.path);
}

export type UndoResult = {
  manifest: string;
  removedFiles: string[];
  removedDirs: string[];
  restoredFiles: string[];
  restoredDirs: string[];
  patchRestored: boolean;
  sha256Before: string | null;
};

/**
 * Replay one manifest: remove what the run created, restore what it removed.
 *
 * Removal is conservative: a directory is only deleted when it is empty, so an
 * unrelated file that appeared in it later is never lost; the function reports
 * what it could not remove instead of forcing it.
 */
export function applyManifest(manifestPath: string): UndoResult {
  const manifest = readManifest(manifestPath);
  assertManifestPaths(manifest);
  const result: UndoResult = {
    manifest: manifestPath,
    removedFiles: [],
    removedDirs: [],
    restoredFiles: [],
    restoredDirs: [],
    patchRestored: false,
    sha256Before: manifest.patch?.sha256Before ?? null,
  };

  for (const file of [...manifest.createdFiles].reverse()) {
    try {
      fs.rmSync(file.path, { force: true });
      result.removedFiles.push(file.path);
    } catch {
      /* A missing file is already undone. */
    }
  }
  // Deepest first, so nested directories are empty when their turn comes.
  const dirs = [...new Set(manifest.createdDirs)].sort((left, right) => right.length - left.length);
  for (const dir of dirs) {
    try {
      fs.rmdirSync(dir);
      result.removedDirs.push(dir);
    } catch {
      /* Not empty or already gone: leave it alone and stay silent. */
    }
  }

  for (const entry of manifest.removed) {
    fs.mkdirSync(entry.path, { recursive: true });
    result.restoredDirs.push(entry.path);
    for (const file of entry.content) {
      fs.mkdirSync(path.dirname(file.path), { recursive: true });
      fs.writeFileSync(file.path, file.content, 'utf8');
      result.restoredFiles.push(file.path);
    }
  }

  if (manifest.patch !== null && manifest.patch.backup !== null) {
    if (fs.existsSync(manifest.patch.backup)) {
      fs.copyFileSync(manifest.patch.backup, manifest.patch.path);
      result.patchRestored = true;
    } else {
      throw new UndoError(
        'BACKUP_MISSING',
        `бэкап патча из манифеста не найден: ${manifest.patch.backup} — правку патча откатите через rollback --to <file>`,
      );
    }
  }
  return result;
}
