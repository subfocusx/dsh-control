/**
 * Safe file replacement for the profile patch: backup, temp file, fsync, rename.
 *
 * Rules (docs/v0-plan.md, B5/B6):
 *   - the target is never written in place: a temp file is created in the same
 *     directory, fsynced, then `rename`d over the target;
 *   - a backup is taken before the first byte of the new content is written;
 *   - at most {@link BACKUP_LIMIT} backups are kept, oldest pruned first;
 *   - a rollback restores the backup byte for byte and verifies sha256.
 *
 * Every filesystem-touching function takes injectables (`now`, `rename`) so the
 * failure path — a crash between the temp write and the rename — is testable.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Directory name (next to the patch) that holds rotation backups. */
export const BACKUP_DIR_NAME = 'backups';
/** Backup file prefix; the timestamp suffix makes names sortable. */
export const BACKUP_PREFIX = 'cordis.patch.yml.bak-dshcontrol-';
/** Backups kept per target. */
export const BACKUP_LIMIT = 20;

export class WriteError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'WriteError';
    this.code = code;
  }
}

/** sha256 of an in-memory buffer or string. */
export function sha256(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/** sha256 of a file, or null when it cannot be read. */
export function sha256File(filePath: string): string | null {
  try {
    return sha256(fs.readFileSync(filePath));
  } catch {
    return null;
  }
}

/** Directory that stores backups for one target file. */
export function backupDirFor(targetPath: string): string {
  return path.join(path.dirname(targetPath), BACKUP_DIR_NAME);
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

/** `YYYYMMDDTHHMMSSmmmZ`, sortable and filename-safe. */
export function backupStamp(date: Date): string {
  return (
    `${String(date.getUTCFullYear())}${pad(date.getUTCMonth() + 1, 2)}${pad(date.getUTCDate(), 2)}` +
    `T${pad(date.getUTCHours(), 2)}${pad(date.getUTCMinutes(), 2)}${pad(date.getUTCSeconds(), 2)}` +
    `${pad(date.getUTCMilliseconds(), 3)}Z`
  );
}

/** List backup files for a target, newest first. */
export function listBackups(targetPath: string): string[] {
  const dir = backupDirFor(targetPath);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.startsWith(path.basename(targetPath) + '.bak-dshcontrol-'))
    .sort((left, right) => right.localeCompare(left))
    .map((name) => path.join(dir, name));
}

/** Delete all but the newest `keep` backups. Returns removed paths. */
export function pruneBackups(targetPath: string, keep = BACKUP_LIMIT): string[] {
  const backups = listBackups(targetPath);
  const removed: string[] = [];
  for (const file of backups.slice(keep)) {
    try {
      fs.unlinkSync(file);
      removed.push(file);
    } catch {
      // A backup that cannot be removed is reported by count, not silently assumed gone.
    }
  }
  return removed;
}

/** Copy the target into `backups/` before it is changed. */
export function createBackup(targetPath: string, options: { now?: () => Date } = {}): string {
  if (!fs.existsSync(targetPath)) {
    throw new WriteError('TARGET_MISSING', `файл для бэкапа не найден: ${targetPath}`);
  }
  const dir = backupDirFor(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const now = (options.now ?? (() => new Date()))();
  const base = path.join(dir, `${path.basename(targetPath)}.bak-dshcontrol-${backupStamp(now)}`);
  let candidate = base;
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = `${base}-${String(counter)}`;
    counter += 1;
  }
  fs.copyFileSync(targetPath, candidate);
  // Make the backup durable before the target changes.
  const fd = fs.openSync(candidate, 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  pruneBackups(targetPath);
  return candidate;
}

export type AtomicWriteOptions = {
  /** Test seam: replace `fs.renameSync` to simulate a crash between write and rename. */
  rename?: (from: string, to: string) => void;
  /** Test seam: diagnostics hook called right before the rename. */
  beforeRename?: (tempPath: string) => void;
};

/**
 * Write `text` to `targetPath` atomically.
 *
 * The temp file lives in the target directory, so `rename` is same-filesystem
 * and atomic. On any failure the temp file is removed and the target is left
 * exactly as it was.
 */
export function writeAtomic(targetPath: string, data: string | Buffer, options: AtomicWriteOptions = {}): void {
  const dir = path.dirname(targetPath);
  const tempPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp-${String(process.pid)}-${crypto.randomBytes(6).toString('hex')}`,
  );
  const rename = options.rename ?? fs.renameSync;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tempPath, 'wx', 0o600);
    fs.writeFileSync(fd, data, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    options.beforeRename?.(tempPath);
    rename(tempPath, targetPath);
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore: the original error is the one that matters.
      }
    }
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // Temp file may not exist when open failed; harmless.
    }
    throw error;
  }
}

export type CommitResult = {
  backup: string | null;
  sha256Before: string | null;
  sha256After: string;
};

/**
 * Backup + atomic replace. The backup is made first, so an interrupted write
 * always leaves a restorable previous version.
 */
export function commitPatch(
  targetPath: string,
  text: string,
  options: AtomicWriteOptions & { now?: () => Date } = {},
): CommitResult {
  const sha256Before = sha256File(targetPath);
  if (sha256Before === null) {
    throw new WriteError('TARGET_MISSING', `целевой патч не найден: ${targetPath}`);
  }
  const backup = createBackup(targetPath, options.now === undefined ? {} : { now: options.now });
  writeAtomic(targetPath, text, options);
  return { backup, sha256Before, sha256After: sha256(text) };
}

export type RestoreResult = {
  backup: string;
  sha256Before: string | null;
  sha256After: string;
};

/** Restore a backup byte for byte and verify the result against it. */
export function restoreBackup(
  targetPath: string,
  backupPath: string,
  options: AtomicWriteOptions = {},
): RestoreResult {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(backupPath);
  } catch {
    throw new WriteError('BACKUP_MISSING', `бэкап не найден или не читается: ${backupPath}`);
  }
  const expected = sha256(bytes);
  const sha256Before = sha256File(targetPath);
  writeAtomic(targetPath, bytes, options);
  const actual = sha256File(targetPath);
  if (actual !== expected) {
    throw new WriteError(
      'RESTORE_HASH_MISMATCH',
      `восстановление не совпало побайтово: ожидался ${expected}, получен ${actual ?? 'файл отсутствует'}`,
    );
  }
  return { backup: backupPath, sha256Before, sha256After: actual };
}
