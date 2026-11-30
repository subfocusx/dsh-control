import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { resolveWriteTarget, TargetError } from '../src/lib/target.ts';
import { sha256File } from '../src/lib/write.ts';

function makeHome(): { root: string; env: Record<string, string>; liveDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-target-'));
  const liveDir = path.join(root, 'profiles', 'web');
  fs.mkdirSync(liveDir, { recursive: true });
  fs.writeFileSync(path.join(liveDir, 'cordis.patch.yml'), '# live\n', 'utf8');
  return { root, env: { DSH_HOME: root, HOME: root }, liveDir };
}

function guard(callback: () => unknown): TargetError {
  try {
    callback();
  } catch (error) {
    assert.ok(error instanceof TargetError);
    return error;
  }
  throw new Error('expected TargetError');
}

test('a write target without --target-copy is refused', () => {
  const home = makeHome();
  try {
    const error = guard(() =>
      resolveWriteTarget({ profile: 'web', env: home.env, targetCopy: null }),
    );
    assert.equal(error.code, 'TARGET_COPY_REQUIRED');
    assert.match(error.message, /--target-copy обязателен/);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('the live profile is refused without --i-know and allowed with it', () => {
  const home = makeHome();
  try {
    const refused = guard(() =>
      resolveWriteTarget({ profile: 'web', env: home.env, targetCopy: home.liveDir }),
    );
    assert.equal(refused.code, 'LIVE_TARGET_REFUSED');
    assert.match(refused.message, /живой профиль/);

    const allowed = resolveWriteTarget({
      profile: 'web',
      env: home.env,
      targetCopy: home.liveDir,
      iKnow: true,
    });
    assert.equal(allowed.live, true);
    assert.equal(allowed.sha256, sha256File(path.join(home.liveDir, 'cordis.patch.yml')));
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a symlink to the live profile cannot bypass the guard', () => {
  const home = makeHome();
  const link = path.join(home.root, 'sneaky-link');
  fs.symlinkSync(home.liveDir, link, 'dir');
  try {
    const refused = guard(() => resolveWriteTarget({ profile: 'web', env: home.env, targetCopy: link }));
    assert.equal(refused.code, 'LIVE_TARGET_REFUSED');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a copy is accepted and its patch hash is reported', () => {
  const home = makeHome();
  const copy = path.join(home.root, 'copy');
  fs.cpSync(home.liveDir, copy, { recursive: true });
  try {
    const target = resolveWriteTarget({ profile: 'web', env: home.env, targetCopy: copy });
    assert.equal(target.live, false);
    assert.equal(target.patchPath, path.join(copy, 'cordis.patch.yml'));
    assert.equal(target.sha256, sha256File(path.join(copy, 'cordis.patch.yml')));
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a directory without cordis.patch.yml is not a profile copy', () => {
  const home = makeHome();
  const empty = path.join(home.root, 'empty');
  fs.mkdirSync(empty);
  try {
    const error = guard(() => resolveWriteTarget({ profile: 'web', env: home.env, targetCopy: empty }));
    assert.equal(error.code, 'TARGET_PATCH_MISSING');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a nonexistent target-copy path is rejected', () => {
  const home = makeHome();
  try {
    const error = guard(() =>
      resolveWriteTarget({ profile: 'web', env: home.env, targetCopy: path.join(home.root, 'nope') }),
    );
    assert.equal(error.code, 'TARGET_NOT_A_DIRECTORY');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});
