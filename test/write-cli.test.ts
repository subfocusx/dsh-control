/**
 * End-to-end CLI tests for the write-layer, driven by a fake engine.
 *
 * The fake engine implements the two boot-free dumps, so `plan`/`apply`/`rollback`
 * are exercised through the real subprocess boundary: guards, intent parsing,
 * gate, atomic write, backup rotation and JSON report shape. No network and no
 * real DSH profile is touched.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { sha256File } from '../src/lib/write.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const cli = path.join(repo, 'src', 'cli.ts');
const fakeEngine = path.join(repo, 'test-support', 'fake-engine.mjs');
const FIXTURE = fs.readFileSync(path.join(here, 'fixtures', 'cordis.patch.web.yml'), 'utf8');

type Home = {
  root: string;
  liveDir: string;
  copyDir: string;
  patch: string;
  intent: string;
  env: Record<string, string>;
};

function makeHome(patchText = FIXTURE): Home {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-cli-'));
  const liveDir = path.join(root, 'profiles', 'web');
  fs.mkdirSync(path.join(liveDir, 'node_modules'), { recursive: true });
  fs.writeFileSync(
    path.join(liveDir, 'package.json'),
    JSON.stringify({ name: 'dsh-profile-web', dsh: { profile: { bundles: [] } } }, null, 2),
    'utf8',
  );
  fs.writeFileSync(path.join(liveDir, 'cordis.patch.yml'), patchText, 'utf8');

  const copyDir = path.join(root, 'copy');
  fs.cpSync(liveDir, copyDir, { recursive: true });

  const intent = path.join(root, 'intent.json');
  fs.writeFileSync(
    intent,
    JSON.stringify({
      ops: [
        {
          op: 'setPresetSkillDirs',
          preset: 'researcher',
          dirs: ['/synthetic/skill-pools/researcher', '/synthetic/skill-pools/shared'],
        },
      ],
    }),
    'utf8',
  );

  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  env.HOME = root;
  env.DSH_HOME = root;
  env.DSH_CONTROL_ENGINE = fakeEngine;
  return { root, liveDir, copyDir, patch: path.join(copyDir, 'cordis.patch.yml'), intent, env };
}

function run(home: Home, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: repo,
    env: home.env,
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function readJson(text: string): Record<string, unknown> {
  return JSON.parse(text) as Record<string, unknown>;
}

test('plan prints a file diff and a tree diff and writes nothing', () => {
  const home = makeHome();
  const before = sha256File(home.patch);
  try {
    const result = run(home, [
      'plan',
      '--profile', 'web',
      '--intent', home.intent,
      '--target-copy', home.copyDir,
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /plan\s+ничего не записано/);
    assert.match(result.stdout, /^file diff$/m);
    assert.match(result.stdout, /^tree diff$/m);
    assert.match(result.stdout, /^\+.*\/synthetic\/skill-pools\/shared$/m);
    assert.match(result.stdout, /preset\.researcher\.skillDirs/);
    assert.equal(sha256File(home.patch), before);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('apply writes the copy, creates a backup and reports both hashes', () => {
  const home = makeHome();
  const before = sha256File(home.patch);
  try {
    const result = run(home, [
      'apply',
      '--profile', 'web',
      '--intent', home.intent,
      '--target-copy', home.copyDir,
      '--format', 'json',
    ]);
    assert.equal(result.status, 0, result.stderr);
    const report = readJson(result.stdout);
    assert.equal(report['applied'], true);
    assert.deepEqual(report['gate'], { dumpConfig: 'ok', dumpConfigSchema: 'ok', treeRows: 7 });
    assert.equal(report['sha256Before'], before);
    const after = sha256File(home.patch);
    assert.equal(report['sha256After'], after);
    assert.notEqual(after, before);
    assert.match(fs.readFileSync(home.patch, 'utf8'), /- \/synthetic\/skill-pools\/shared/);

    const backup = report['backup'];
    assert.equal(typeof backup, 'string');
    assert.equal(sha256File(backup as string), before);
    assert.ok(fs.existsSync(backup as string));
    const ops = report['ops'] as { status: string }[];
    assert.equal(ops[0]?.status, 'applied');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a repeated apply is a no-op with no new backup', () => {
  const home = makeHome();
  try {
    const first = run(home, ['apply', '--profile', 'web', '--intent', home.intent, '--target-copy', home.copyDir, '--format', 'json']);
    assert.equal(first.status, 0, first.stderr);
    const afterFirst = sha256File(home.patch);

    const second = run(home, ['apply', '--profile', 'web', '--intent', home.intent, '--target-copy', home.copyDir, '--format', 'json']);
    assert.equal(second.status, 0, second.stderr);
    const report = readJson(second.stdout);
    assert.equal(report['applied'], false);
    assert.equal(report['backup'], null);
    assert.equal(report['sha256Before'], afterFirst);
    assert.equal(report['sha256After'], afterFirst);
    assert.equal(sha256File(home.patch), afterFirst);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('diff shows the change since the last backup and nothing after rollback', () => {
  const home = makeHome();
  const before = sha256File(home.patch);
  try {
    assert.equal(run(home, ['apply', '--profile', 'web', '--intent', home.intent, '--target-copy', home.copyDir]).status, 0);

    const diff = run(home, ['diff', '--profile', 'web', '--target-copy', home.copyDir, '--format', 'json']);
    assert.equal(diff.status, 0, diff.stderr);
    const diffReport = readJson(diff.stdout);
    assert.equal(diffReport['changed'], true);
    assert.match(String(diffReport['fileDiff']), /skill-pools\/shared/);

    const rollback = run(home, [
      'rollback',
      '--last',
      '--profile', 'web',
      '--target-copy', home.copyDir,
      '--format', 'json',
    ]);
    assert.equal(rollback.status, 0, rollback.stderr);
    const rollbackReport = readJson(rollback.stdout);
    assert.equal(rollbackReport['restored'], true);
    assert.equal(rollbackReport['sha256After'], before);
    assert.equal(sha256File(home.patch), before);

    const afterRollback = run(home, ['diff', '--profile', 'web', '--target-copy', home.copyDir, '--format', 'json']);
    assert.equal(afterRollback.status, 0);
    assert.equal(readJson(afterRollback.stdout)['changed'], false);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('rollback --to restores an explicit backup', () => {
  const home = makeHome();
  const before = sha256File(home.patch);
  try {
    const apply = run(home, ['apply', '--profile', 'web', '--intent', home.intent, '--target-copy', home.copyDir, '--format', 'json']);
    const backup = readJson(apply.stdout)['backup'] as string;
    const rollback = run(home, [
      'rollback',
      '--to', backup,
      '--profile', 'web',
      '--target-copy', home.copyDir,
      '--format', 'json',
    ]);
    assert.equal(rollback.status, 0, rollback.stderr);
    assert.equal(sha256File(home.patch), before);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('apply without --target-copy is refused with exit code 2 and changes nothing', () => {
  const home = makeHome();
  const before = sha256File(path.join(home.liveDir, 'cordis.patch.yml'));
  try {
    const result = run(home, ['apply', '--profile', 'web', '--intent', home.intent]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--target-copy обязателен/);
    assert.doesNotMatch(result.stdout, /applied\s+yes/);
    assert.equal(sha256File(path.join(home.liveDir, 'cordis.patch.yml')), before);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('apply to the live profile is refused without --i-know', () => {
  const home = makeHome();
  const livePatch = path.join(home.liveDir, 'cordis.patch.yml');
  const before = sha256File(livePatch);
  try {
    const result = run(home, [
      'apply',
      '--profile', 'web',
      '--intent', home.intent,
      '--target-copy', home.liveDir,
    ]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /живой профиль/);
    assert.equal(sha256File(livePatch), before);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('--i-know is required and sufficient for a live target', () => {
  const home = makeHome();
  const livePatch = path.join(home.liveDir, 'cordis.patch.yml');
  try {
    const result = run(home, [
      'apply',
      '--profile', 'web',
      '--intent', home.intent,
      '--target-copy', home.liveDir,
      '--i-know',
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(fs.readFileSync(livePatch, 'utf8'), /skill-pools\/shared/);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a broken intent exits 2 and never touches the file', () => {
  const home = makeHome();
  const before = sha256File(home.patch);
  fs.writeFileSync(home.intent, JSON.stringify({ ops: [{ op: 'dropDatabase' }] }), 'utf8');
  try {
    const result = run(home, ['apply', '--profile', 'web', '--intent', home.intent, '--target-copy', home.copyDir]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /некорректный интент/);
    assert.match(result.stderr, /неизвестная операция "dropDatabase"/);
    assert.equal(sha256File(home.patch), before);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a nonexistent preset exits 2 and never touches the file', () => {
  const home = makeHome();
  const before = sha256File(home.patch);
  fs.writeFileSync(
    home.intent,
    JSON.stringify({ ops: [{ op: 'setPresetSkillDirs', preset: 'ghost', dirs: ['/x'] }] }),
    'utf8',
  );
  try {
    const result = run(home, ['apply', '--profile', 'web', '--intent', home.intent, '--target-copy', home.copyDir]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /пресет "ghost" не найден/);
    assert.equal(sha256File(home.patch), before);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a candidate the engine rejects exits 2, prints the engine error and leaves the file intact', () => {
  const home = makeHome();
  const before = sha256File(home.patch);
  fs.writeFileSync(
    home.intent,
    JSON.stringify({
      ops: [
        {
          op: 'setPresetRowConfigField',
          preset: 'researcher',
          row: 'tool-fs',
          path: 'diagnosticMarker',
          value: 'GATE_BROKEN',
        },
      ],
    }),
    'utf8',
  );
  try {
    const result = run(home, ['apply', '--profile', 'web', '--intent', home.intent, '--target-copy', home.copyDir]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /gate: кандидат: --dump-config завершился с кодом 1/);
    assert.match(result.stderr, /GATE_BROKEN marker found/);
    assert.match(result.stderr, /гейт валидации не пройден/);
    assert.equal(sha256File(home.patch), before);
    // No backup is created for a rejected change.
    const backups = path.join(home.copyDir, 'backups');
    const ourBackups = fs.existsSync(backups)
      ? fs.readdirSync(backups).filter((name) => name.includes('bak-dshcontrol-'))
      : [];
    assert.deepEqual(ourBackups, []);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a candidate with a schema-breaking field type exits 2 and leaves the file intact', () => {
  const home = makeHome();
  const before = sha256File(home.patch);
  fs.writeFileSync(
    home.intent,
    JSON.stringify({
      ops: [
        { op: 'setPresetRowConfigField', preset: 'researcher', row: 'tool-fs', path: 'read', value: 'не bool' },
      ],
    }),
    'utf8',
  );
  try {
    const result = run(home, ['apply', '--profile', 'web', '--intent', home.intent, '--target-copy', home.copyDir]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /локальная проверка типов/);
    assert.equal(sha256File(home.patch), before);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('rollback without any backup exits 2', () => {
  const home = makeHome();
  try {
    const result = run(home, ['rollback', '--last', '--profile', 'web', '--target-copy', home.copyDir]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /бэкапов нет/);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('--last and --to together are rejected', () => {
  const home = makeHome();
  try {
    const result = run(home, [
      'rollback',
      '--last',
      '--to', path.join(home.root, 'x'),
      '--profile', 'web',
      '--target-copy', home.copyDir,
    ]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--last или --to/);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});
