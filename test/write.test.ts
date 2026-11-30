import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { unifiedDiff, diffHunks, countChangedLines } from '../src/lib/diff.ts';
import {
  BACKUP_LIMIT,
  backupStamp,
  commitPatch,
  createBackup,
  listBackups,
  restoreBackup,
  sha256,
  sha256File,
  writeAtomic,
} from '../src/lib/write.ts';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-write-'));
}

test('a unified diff is empty for identical texts and shows one changed line otherwise', () => {
  assert.equal(unifiedDiff('a\nb\n', 'a\nb\n'), '');
  const diff = unifiedDiff('a\nb\nc\n', 'a\nB\nc\n', { fromFile: 'old', toFile: 'new' });
  assert.match(diff, /^--- old\n\+\+\+ new\n/);
  assert.match(diff, /@@ -1,3 \+1,3 @@/);
  assert.match(diff, /^-b$/m);
  assert.match(diff, /^\+B$/m);
  assert.equal(countChangedLines('a\nb\nc\n', 'a\nB\nc\n'), 2);
});

test('a unified diff groups distant changes into separate hunks with context', () => {
  const before = Array.from({ length: 30 }, (_, index) => `line ${String(index)}`).join('\n');
  const after = before.replace('line 2', 'line two').replace('line 25', 'line twenty-five');
  const hunks = diffHunks(before.split('\n'), after.split('\n'), 3);
  assert.equal(hunks.length, 2);
  assert.match(unifiedDiff(`${before}\n`, `${after}\n`), /@@ -1,6 \+1,6 @@/);
});

test('an insertion at the end keeps the correct range', () => {
  const diff = unifiedDiff('a\nb\n', 'a\nb\nc\n');
  assert.match(diff, /@@ -1,2 \+1,3 @@/);
  assert.match(diff, /^\+c$/m);
});

test('backup stamps are sortable and filename-safe', () => {
  const stamp = backupStamp(new Date('2026-01-02T03:04:05.006Z'));
  assert.equal(stamp, '20260102T030405006Z');
});

test('createBackup copies the file byte for byte and uniquifies the name', () => {
  const dir = tempDir();
  const target = path.join(dir, 'cordis.patch.yml');
  fs.writeFileSync(target, 'a: 1\n', 'utf8');
  const now = (): Date => new Date('2026-01-02T03:04:05.006Z');
  try {
    const first = createBackup(target, { now });
    const second = createBackup(target, { now });
    assert.notEqual(first, second);
    assert.ok(path.basename(first).startsWith('cordis.patch.yml.bak-dshcontrol-'));
    assert.equal(fs.readFileSync(first, 'utf8'), 'a: 1\n');
    assert.deepEqual(listBackups(target), [second, first]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an atomic write leaves the target untouched when the rename fails', () => {
  const dir = tempDir();
  const target = path.join(dir, 'cordis.patch.yml');
  fs.writeFileSync(target, 'original\n', 'utf8');
  const before = sha256File(target);
  try {
    assert.throws(() =>
      writeAtomic(target, 'new\n', {
        rename: () => {
          throw new Error('simulated crash before rename');
        },
      }),
    );
    assert.equal(fs.readFileSync(target, 'utf8'), 'original\n');
    assert.equal(sha256File(target), before);
    const leftovers = fs.readdirSync(dir).filter((name) => name.includes('.tmp-'));
    assert.deepEqual(leftovers, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('commitPatch makes a backup, replaces the target and reports both hashes', () => {
  const dir = tempDir();
  const target = path.join(dir, 'cordis.patch.yml');
  fs.writeFileSync(target, 'old\n', 'utf8');
  try {
    const result = commitPatch(target, 'new\n', { now: () => new Date('2026-01-02T03:04:05.006Z') });
    assert.equal(fs.readFileSync(target, 'utf8'), 'new\n');
    assert.equal(result.sha256Before, sha256('old\n'));
    assert.equal(result.sha256After, sha256('new\n'));
    assert.ok(result.backup !== null);
    assert.equal(fs.readFileSync(result.backup, 'utf8'), 'old\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('restoreBackup returns the file to the exact backup bytes', () => {
  const dir = tempDir();
  const target = path.join(dir, 'cordis.patch.yml');
  fs.writeFileSync(target, 'old\n', 'utf8');
  try {
    const backup = createBackup(target);
    fs.writeFileSync(target, 'changed\n', 'utf8');
    const result = restoreBackup(target, backup);
    assert.equal(fs.readFileSync(target, 'utf8'), 'old\n');
    assert.equal(result.sha256After, sha256File(backup));
    assert.equal(result.sha256Before, sha256('changed\n'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('restoreBackup refuses a missing backup and leaves the target intact', () => {
  const dir = tempDir();
  const target = path.join(dir, 'cordis.patch.yml');
  fs.writeFileSync(target, 'old\n', 'utf8');
  try {
    assert.throws(() => restoreBackup(target, path.join(dir, 'nope')), /бэкап не найден/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'old\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('backup rotation keeps the newest 20 files', () => {
  const dir = tempDir();
  const target = path.join(dir, 'cordis.patch.yml');
  fs.writeFileSync(target, '0\n', 'utf8');
  const base = new Date('2026-01-02T03:04:05.000Z');
  try {
    for (let index = 1; index <= 25; index += 1) {
      commitPatch(target, `${String(index)}\n`, {
        now: () => new Date(base.getTime() + index * 1000),
      });
    }
    const backups = listBackups(target);
    assert.equal(backups.length, BACKUP_LIMIT);
    assert.match(path.basename(backups[0] ?? ''), /T030430000Z$/);
    assert.match(path.basename(backups[backups.length - 1] ?? ''), /T030411000Z$/);
    // The first four backups were pruned; file 5 is now the oldest.
    const contents = backups.map((file) => fs.readFileSync(file, 'utf8'));
    assert.ok(contents.includes('5\n'));
    assert.ok(!contents.includes('0\n'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
