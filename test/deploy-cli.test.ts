/**
 * End-to-end CLI tests for `plan deploy` / `apply deploy`.
 *
 * Driven by the fake engine and a synthetic profile: the read-only contract
 * (patch and `package.json` byte-identical, no mirror left in TMPDIR, no
 * `skill-masks` created) is asserted on the file system, and the write guards of
 * `apply` are asserted through the real subprocess boundary.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { makeDeployFixture, snapshotTree, REPO, PRESETS } from '../test-support/deploy-fixture.mjs';
import { sha256File } from '../src/lib/write.ts';

const cli = path.join(REPO, 'src', 'cli.ts');

type Fixture = {
  root: string;
  profileDir: string;
  copyDir: string;
  patch: string;
  copyPatch: string;
  tmpDir: string;
  env: Record<string, string>;
  cleanup: () => void;
};

function makeFixture(): Fixture {
  return makeDeployFixture() as Fixture;
}

function run(fixture: Fixture, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: REPO,
    env: fixture.env,
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

test('plan deploy works on the live profile without --target-copy and writes nothing', () => {
  const fixture = makeFixture();
  const packagePath = path.join(fixture.profileDir, 'package.json');
  const before = { patch: sha256File(fixture.patch), pkg: sha256File(packagePath), tree: snapshotTree(fixture.profileDir) };
  try {
    const result = run(fixture, ['plan', 'deploy', '--profile', 'web']);
    assert.equal(result.status, 0, result.stderr);

    assert.match(result.stdout, /mode\s+plan \(ничего не записано/);
    assert.match(result.stdout, /\(LIVE, только чтение\)/);
    assert.match(result.stdout, /^steps$/m);
    assert.match(result.stdout, /^1\. install-package/m);
    assert.match(result.stdout, /команда: dsh plugin --profile web add/);
    assert.match(result.stdout, /2\. host-row/);
    for (const preset of PRESETS.slice(0, 4)) {
      assert.match(result.stdout, new RegExp(`^\\d\\. mask-${preset}`, 'm'));
    }
    assert.match(result.stdout, /^file diff$/m);
    assert.match(result.stdout, /^\+- id: tool-visibility$/m);
    const researcherMask = path.join(fixture.profileDir, 'skill-masks', 'researcher');
    assert.ok(
      result.stdout.split('\n').some((line) => line.startsWith('+') && line.includes(researcherMask)),
      `file diff must add the mask directory ${researcherMask}`,
    );
    assert.match(result.stdout, /^stub files/m);
    assert.match(result.stdout, /будет создано \d+ файл/);
    assert.match(result.stdout, /^tree diff/m);
    assert.match(result.stdout, /chief\n\s+без изменений/);
    assert.match(result.stdout, /^expected effect/m);
    assert.match(result.stdout, /researcher\s+218 → 74/);
    assert.match(result.stdout, /229 → 229/);
    assert.match(result.stdout, /^risks$/m);
    assert.match(result.stdout, /^rollback$/m);
    assert.match(result.stdout, /Рестарт|рестарт dsh\.service завершает текущие сессии/);
    assert.match(result.stdout, /readOnly\s+yes/);

    // Read-only proof: both hashes and the whole profile tree are unchanged.
    assert.equal(sha256File(fixture.patch), before.patch);
    assert.equal(sha256File(packagePath), before.pkg);
    assert.deepEqual(snapshotTree(fixture.profileDir), before.tree);
    // No mirror directories left behind.
    assert.deepEqual(fs.readdirSync(fixture.tmpDir), []);
  } finally {
    fixture.cleanup();
  }
});

test('plan deploy prints a valid JSON report with steps, diffs and expected numbers', () => {
  const fixture = makeFixture();
  try {
    const result = run(fixture, ['plan', 'deploy', '--profile', 'web', '--format', 'json']);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout) as Record<string, unknown>;

    assert.equal(report['command'], 'plan deploy');
    assert.equal(report['readOnly'], true);
    assert.equal(report['applied'], false);
    assert.equal(report['live'], true);
    assert.equal(report['sha256Before'], report['sha256After']);

    const steps = report['steps'] as { id: string; details: string[] }[];
    assert.deepEqual(
      steps.map((step) => step.id),
      ['install-package', 'host-row', 'mask-researcher', 'mask-coder', 'mask-analyst', 'mask-tester', 'not-doing'],
    );
    assert.match(String(report['fileDiff']), /- id: tool-visibility/);

    const stubs = report['stubs'] as { preset: string; counts: Record<string, number> }[];
    assert.deepEqual(stubs.map((stub) => stub.preset), ['researcher', 'coder', 'analyst', 'tester']);
    for (const stub of stubs) assert.ok((stub.counts['create'] ?? 0) > 0);

    const tree = report['tree'] as {
      global: { before: unknown; after: unknown };
      presets: { preset: string; unchanged: boolean; policyAfter: string | null }[];
    };
    assert.equal(tree.presets.length, 5);
    const chief = tree.presets.find((preset) => preset.preset === 'chief');
    assert.equal(chief?.unchanged, true);
    assert.equal(chief?.policyAfter, null);
    for (const preset of tree.presets.filter((entry) => entry.preset !== 'chief')) {
      assert.equal(preset.policyAfter, 'deny ["$mcp"]');
      assert.equal(preset.unchanged, false);
    }

    const expected = report['expected'] as { source: string; presets: Record<string, unknown> };
    assert.match(expected.source, /приёмки на стенде 2026-11-30/);
    assert.deepEqual((expected.presets['researcher'] as Record<string, unknown>)['tools'], { before: 218, after: 74 });
    assert.deepEqual((expected.presets['tester'] as Record<string, unknown>)['tokens'], { before: 39910, after: 16085 });
    assert.match(String(report['risks']), /package\.json/);
    assert.ok((report['rollback'] as string[]).length >= 3);
  } finally {
    fixture.cleanup();
  }
});

test('plan deploy on an explicit copy reads the copy and still writes nothing', () => {
  const fixture = makeFixture();
  try {
    const before = sha256File(fixture.copyPatch);
    const result = run(fixture, ['plan', 'deploy', '--profile', 'web', '--target-copy', fixture.copyDir]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\(копия профиля\)/);
    assert.equal(sha256File(fixture.copyPatch), before);
  } finally {
    fixture.cleanup();
  }
});

test('apply deploy keeps the write guard: no --target-copy and the live profile are refused', () => {
  const fixture = makeFixture();
  try {
    const noTarget = run(fixture, ['apply', 'deploy', '--profile', 'web']);
    assert.equal(noTarget.status, 2);
    assert.match(noTarget.stderr, /--target-copy обязателен/);

    const live = run(fixture, ['apply', 'deploy', '--profile', 'web', '--target-copy', fixture.profileDir]);
    assert.equal(live.status, 2);
    assert.match(live.stderr, /живой профиль/);
    assert.match(live.stderr, /--i-know/);
  } finally {
    fixture.cleanup();
  }
});

test('plan deploy shows the --pnpm-flag values passed through the CLI', () => {
  const fixture = makeFixture();
  try {
    const before = sha256File(fixture.patch);
    const result = run(fixture, [
      'plan',
      'deploy',
      '--profile',
      'web',
      '--pnpm-flag=--store-dir=/srv/pnpm-store',
      '--pnpm-flag=--package-import-method=copy',
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^pnpm flags\s+--store-dir=\/srv\/pnpm-store --package-import-method=copy$/m);
    assert.match(
      result.stdout,
      /команда: dsh plugin --profile web add .*--store-dir=\/srv\/pnpm-store --package-import-method=copy/,
    );
    assert.match(result.stdout, /pnpm-флаги \(после пути пакета\)/);
    assert.equal(sha256File(fixture.patch), before);
    assert.match(result.stdout, /readOnly\s+yes/);
  } finally {
    fixture.cleanup();
  }
});

test('--pnpm-flag outside the deploy subcommands is a usage error', () => {
  const fixture = makeFixture();
  try {
    const result = run(fixture, ['check', '--profile', 'web', '--pnpm-flag=--store-dir=/srv/store']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /опция --pnpm-flag применима только к plan deploy \/ apply deploy/);
  } finally {
    fixture.cleanup();
  }
});

test('unknown plan/apply subcommands are usage errors', () => {
  const fixture = makeFixture();
  try {
    const result = run(fixture, ['plan', 'apply', '--profile', 'web']);
    assert.equal(result.status, 2);
    // `edit` joined `deploy` as a plan subcommand, so the error now names both.
    assert.match(result.stderr, /неизвестная подкоманда plan: "apply" \(ожидается deploy или edit\)/);
  } finally {
    fixture.cleanup();
  }
});
