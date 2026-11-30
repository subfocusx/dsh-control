import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ComposeError,
  buildProfileMirror,
  collectBundlePatches,
  collectPatchPresetIds,
  composeProfile,
  flattenPatchRows,
  loadPatchEntries,
  mergePatchRows,
  resolveEnginePath,
} from '../src/lib/compose.ts';
import { resolveProfilePatchPath } from '../src/lib/paths.ts';
import { isJsExpr } from '../src/lib/yaml.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): string => path.join(here, 'fixtures', name);

/** A throwaway DSH home with one profile whose patch inserts a preset. */
function makeDshHome(): { root: string; env: Record<string, string> } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-home-'));
  const profileDir = path.join(root, 'profiles', 'web');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(
    path.join(profileDir, 'package.json'),
    `${JSON.stringify({ name: 'dsh-profile-web', dsh: { profile: { bundles: ['@fake/bundle'] } } }, null, 2)}\n`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(profileDir, 'cordis.patch.yml'),
    [
      '# profile layer',
      '- id: agent-preset-registry',
      '  config:',
      '    default: chief',
      '    selectedDefault: chief',
      '- insert:',
      "    - id: preset-researcher",
      "      name: '@deepseek-ai/dsh-agent-preset'",
      '      config:',
      '        id: researcher',
      '        name: Researcher',
      '        order: 10',
      '        plugins: []',
      '',
    ].join('\n'),
    'utf8',
  );
  return { root, env: { HOME: root, DSH_HOME: root } };
}

function hashTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[path.relative(dir, full)] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

test('a composed dump is parsed, tagged and attributed to the mirror', () => {
  const home = makeDshHome();
  try {
    let seenCwd: string | null = null;
    let seenDshHome: string | null = null;
    const result = composeProfile({
      profile: 'web',
      env: home.env,
      enginePath: '/fake/dsh/lib/bin.js',
      runEngine: ({ cwd, env, args }) => {
        seenCwd = cwd;
        seenDshHome = env.DSH_HOME;
        assert.deepEqual(args, ['--profile', 'web', '--dump-config']);
        return { status: 0, stdout: fs.readFileSync(fixture('dump-mini.yml'), 'utf8'), stderr: '' };
      },
    });

    assert.equal(result.source, 'composed');
    assert.equal(result.tree.length, 4);
    assert.equal(result.engine, '/fake/dsh/lib/bin.js');
    assert.deepEqual(result.managedPresetIds, ['researcher']);
    assert.ok(result.diagnostics.some((line) => line.includes('источник: composed')));

    // The engine saw a mirror, not the live profile.
    assert.notEqual(seenDshHome, home.env.DSH_HOME);
    assert.equal(seenCwd, seenDshHome);
    assert.equal(seenCwd !== null && fs.existsSync(seenCwd), false, 'mirror must be removed afterwards');
    // No temp file landed in the live home.
    assert.deepEqual(fs.readdirSync(path.join(home.root, 'profiles', 'web')).sort(), ['cordis.patch.yml', 'package.json']);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('composition never modifies the live DSH home', () => {
  const home = makeDshHome();
  try {
    const before = hashTree(home.root);
    const result = composeProfile({
      profile: 'web',
      env: home.env,
      enginePath: '/fake/dsh/lib/bin.js',
      runEngine: () => ({ status: 0, stdout: fs.readFileSync(fixture('dump-mini.yml'), 'utf8'), stderr: '' }),
    });
    assert.equal(result.source, 'composed');
    assert.deepEqual(hashTree(home.root), before);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a failing engine falls back to profile-only and says so', () => {
  const home = makeDshHome();
  try {
    const result = composeProfile({
      profile: 'web',
      env: home.env,
      enginePath: '/fake/dsh/lib/bin.js',
      runEngine: () => ({ status: 2, stdout: '', stderr: 'boom' }),
    });
    assert.equal(result.source, 'profile-only');
    assert.ok(result.diagnostics.some((line) => line.includes('ENGINE_DUMP_FAILED')));
    assert.ok(result.notes.some((note) => note.includes('profile-only')));
    // The fallback still yields the profile layer's rows.
    assert.deepEqual(result.managedPresetIds, ['researcher']);
    assert.ok(result.tree.some((row) => row.id === 'preset-researcher'));
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('without an engine the report is profile-only', () => {
  const home = makeDshHome();
  try {
    const result = composeProfile({ profile: 'web', env: home.env, enginePath: null });
    assert.equal(result.source, 'profile-only');
    assert.equal(result.engine, null);
    assert.deepEqual(result.managedPresetIds, ['researcher']);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a patch that is not a list is rejected', () => {
  const home = makeDshHome();
  try {
    fs.writeFileSync(resolveProfilePatchPath('web', home.env), 'matrix: 1\n', 'utf8');
    assert.throws(
      () => loadPatchEntries(resolveProfilePatchPath('web', home.env)),
      (error: unknown) => error instanceof ComposeError && error.code === 'PATCH_NOT_A_LIST',
    );
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('patch rows: insert expands, id entry replaces config wholesale', () => {
  const base = [{ id: 'plugin-manager', name: '@deepseek-ai/dsh-plugin-manager', config: { a: 1 } }];
  const merged = mergePatchRows(base, [
    { id: 'plugin-manager', config: { b: 2 } },
    { insert: [{ id: 'extra', name: '@deepseek-ai/dsh-timer' }] },
    { id: 'unknown-row', name: '@deepseek-ai/dsh-settings' },
  ]);
  assert.deepEqual(merged, [
    { id: 'plugin-manager', name: '@deepseek-ai/dsh-plugin-manager', config: { b: 2 } },
    { id: 'extra', name: '@deepseek-ai/dsh-timer' },
    { id: 'unknown-row', name: '@deepseek-ai/dsh-settings' },
  ]);
  assert.deepEqual(
    flattenPatchRows([{ id: 'x', name: 'a' }, { insert: [{ id: 'y', name: 'b' }] }]).map((row) => row.id),
    ['x', 'y'],
  );
});

test('managed preset ids come only from agent-preset rows', () => {
  const entries = loadPatchEntries(fixture('dump-mini.yml')).entries;
  const ids = collectPatchPresetIds([
    ...entries,
    { id: 'not-a-preset', name: '@deepseek-ai/dsh-timer', config: { id: 'nope' } },
  ]);
  assert.deepEqual(ids, ['mock']);
});

test('the mirror copies the profile and refuses to touch the live directory', () => {
  const home = makeDshHome();
  try {
    const mirror = buildProfileMirror('web', home.env);
    const patch = path.join(mirror.profileDir, 'cordis.patch.yml');
    assert.equal(fs.readFileSync(patch, 'utf8'), fs.readFileSync(resolveProfilePatchPath('web', home.env), 'utf8'));
    assert.notEqual(path.dirname(mirror.profileDir), path.join(home.env.DSH_HOME, 'profiles'));
    mirror.cleanup();
    assert.equal(fs.existsSync(mirror.root), false);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('bundle patches resolve only for declared bundles', () => {
  const home = makeDshHome();
  try {
    const profileDir = path.join(home.env.DSH_HOME, 'profiles', 'web');
    assert.deepEqual(collectBundlePatches(profileDir, null), []);
    const bundleDir = path.join(profileDir, 'node_modules', '@fake', 'bundle');
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.writeFileSync(path.join(bundleDir, 'cordis.patch.yml'), '[]\n', 'utf8');
    assert.deepEqual(collectBundlePatches(profileDir, null), [path.join(bundleDir, 'cordis.patch.yml')]);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('DSH_CONTROL_ENGINE overrides engine detection', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-engine-'));
  try {
    const engine = path.join(root, 'bin.js');
    fs.writeFileSync(engine, '// fake engine\n', 'utf8');
    assert.equal(resolveEnginePath({ HOME: root, DSH_CONTROL_ENGINE: engine }), engine);
    assert.equal(resolveEnginePath({ HOME: root, DSH_CONTROL_ENGINE: path.join(root, 'nope.js') }), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the mini dump keeps !!js expressions as markers', () => {
  const home = makeDshHome();
  try {
    const result = composeProfile({
      profile: 'web',
      env: home.env,
      enginePath: '/fake/dsh/lib/bin.js',
      runEngine: () => ({ status: 0, stdout: fs.readFileSync(fixture('dump-mini.yml'), 'utf8'), stderr: '' }),
    });
    const preset = result.tree.find((row) => row.id === 'preset-mock');
    assert.ok(preset !== undefined);
    const plugins = (preset.config as { plugins: Record<string, unknown>[] }).plugins;
    const dirs = (plugins[0].config as { customSkillDirs: unknown[] }).customSkillDirs;
    assert.equal(isJsExpr(dirs[0]), true);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('composeProfile composes a profile copy with candidate patch text, without writing', () => {
  const home = makeDshHome();
  const profileDir = path.join(home.root, 'profiles', 'web');
  const patchPath = path.join(profileDir, 'cordis.patch.yml');
  const before = fs.readFileSync(patchPath, 'utf8');
  const candidate = '- id: agent-preset-registry\n  config:\n    default: candidate\n';
  try {
    const result = composeProfile({
      profile: 'web',
      env: home.env,
      enginePath: null,
      profileDir,
      patchText: candidate,
    });
    assert.equal(result.source, 'profile-only');
    assert.equal(result.layers.profile, patchPath);
    const registry = result.tree.find((row) => row.id === 'agent-preset-registry');
    assert.deepEqual(registry?.config, { default: 'candidate' });
    // The source file was only read, never replaced by the candidate.
    assert.equal(fs.readFileSync(patchPath, 'utf8'), before);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});
