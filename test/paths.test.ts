import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_PROFILE,
  PATCH_FILENAME,
  PathError,
  assertProfileExists,
  assertProfileName,
  fileState,
  isValidProfileName,
  resolveDshHome,
  resolveHomePatchPath,
  resolveProfileDir,
  resolveProfilePatchPath,
} from '../src/lib/paths.ts';

const FAKE_HOME = '/home/tester';

test('default DSH_HOME is $HOME/.dsh', () => {
  assert.equal(resolveDshHome({ HOME: FAKE_HOME }), path.join(FAKE_HOME, '.dsh'));
});

test('DSH_HOME overrides the default and is normalized', () => {
  const resolved = resolveDshHome({ HOME: FAKE_HOME, DSH_HOME: '/srv/dsh/../dsh-state' });
  assert.equal(resolved, '/srv/dsh-state');
});

test('DSH_HOME supports ~ and trailing slashes', () => {
  assert.equal(resolveDshHome({ HOME: FAKE_HOME, DSH_HOME: '~/.dsh' }), path.join(FAKE_HOME, '.dsh'));
  assert.equal(
    resolveDshHome({ HOME: FAKE_HOME, DSH_HOME: '/srv/dsh//' }),
    '/srv/dsh',
  );
});

test('blank DSH_HOME falls back to $HOME/.dsh', () => {
  assert.equal(resolveDshHome({ HOME: FAKE_HOME, DSH_HOME: '   ' }), path.join(FAKE_HOME, '.dsh'));
});

test('HOME falls back to os.homedir() when unset', () => {
  assert.equal(resolveDshHome({}), path.join(os.homedir(), '.dsh'));
});

test('profile patch path has the layered layout', () => {
  const env = { HOME: FAKE_HOME, DSH_HOME: '/srv/dsh' };
  assert.equal(resolveProfileDir('web', env), '/srv/dsh/profiles/web');
  assert.equal(
    resolveProfilePatchPath('web', env),
    `/srv/dsh/profiles/web/${PATCH_FILENAME}`,
  );
  assert.equal(resolveProfilePatchPath('web', { HOME: FAKE_HOME }), path.join(FAKE_HOME, '.dsh', 'profiles', 'web', PATCH_FILENAME));
});

test('home layer path is $DSH_HOME/cordis.patch.yml', () => {
  assert.equal(resolveHomePatchPath({ DSH_HOME: '/srv/dsh' }), `/srv/dsh/${PATCH_FILENAME}`);
});

test('profile name is validated before it reaches the path', () => {
  assert.equal(assertProfileName('  web  '), 'web');
  for (const bad of ['', '   ', '..', '.', '../etc', 'a/b', '/abs', '-flag', '.hidden']) {
    assert.equal(isValidProfileName(bad), false, `expected invalid: ${JSON.stringify(bad)}`);
    assert.throws(
      () => resolveProfilePatchPath(bad, { DSH_HOME: '/srv/dsh' }),
      (error: unknown) =>
        error instanceof PathError && error.code === 'INVALID_PROFILE_NAME',
      `expected PathError for: ${JSON.stringify(bad)}`,
    );
  }
});

test('missing profile produces a readable error', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-test-'));
  try {
    const env = { DSH_HOME: root };
    assert.throws(
      () => assertProfileExists('web', env),
      (error: unknown) => {
        assert.ok(error instanceof PathError);
        assert.equal(error.code, 'PROFILE_NOT_FOUND');
        assert.match(error.message, /профиль не найден/);
        assert.match(error.message, /"web"/);
        assert.match(error.message, new RegExp(path.join('profiles', 'web').replace(/\\/g, '\\\\')));
        return true;
      },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('existing profile is found and patch state is read-only', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-test-'));
  try {
    const env = { DSH_HOME: root };
    const dir = resolveProfileDir('web', env);
    fs.mkdirSync(dir, { recursive: true });
    assert.equal(assertProfileExists('web', env), dir);

    const missing = fileState(resolveProfilePatchPath('web', env));
    assert.deepEqual(missing, {
      path: path.join(dir, PATCH_FILENAME),
      exists: false,
      bytes: null,
    });

    const patchPath = resolveProfilePatchPath('web', env);
    fs.writeFileSync(patchPath, 'matrix:\n  profiles: {}\n', 'utf8');
    const before = fs.readFileSync(patchPath, 'utf8');
    const present = fileState(patchPath);
    assert.equal(present.exists, true);
    assert.equal(typeof present.bytes, 'number');
    assert.ok((present.bytes ?? 0) > 0);
    assert.equal(fs.readFileSync(patchPath, 'utf8'), before, 'fileState must not modify the file');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('default profile name is web', () => {
  assert.equal(DEFAULT_PROFILE, 'web');
});
