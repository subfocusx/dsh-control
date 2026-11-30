/**
 * Unit + in-process tests for the deployment plan (`src/lib/deploy.ts`) and for
 * `apply deploy`, driven by the fake engine and a synthetic profile.
 *
 * Nothing here touches the live profile: every path is created under a temp
 * directory, and the install step is replaced by a seam so no package manager
 * runs during the tests.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DEPLOY_MASKED_PRESETS,
  DEPLOY_PLUGIN_PACKAGE,
  DEPLOY_PLUGIN_ROW_ID,
  deployOps,
  deployPolicyRow,
  formatPolicy,
  planDeployMasks,
  presetDiffs,
  presetStates,
  readPolicyState,
} from '../src/lib/deploy.ts';
import { applyOps } from '../src/lib/ops.ts';
import { runApplyDeploy, runPlanDeploy } from '../src/commands/deploy.ts';
import { sha256File } from '../src/lib/write.ts';
import { unifiedDiff } from '../src/lib/diff.ts';
import { makeDeployFixture, POOLS as poolContent } from '../test-support/deploy-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const fakeEngine = path.join(repo, 'test-support', 'fake-engine.mjs');

/** The fixture module owns the temp profile; this file only drives the code. */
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

function makeFixture(options: { installPlugin?: boolean; extraPool?: boolean; patchSuffix?: string } = {}): Fixture {
  return makeDeployFixture(options) as Fixture;
}

const POOLS: Record<string, string[]> = poolContent;

function capture(): { stdout: () => string; stderr: () => string; restore: () => void } {
  const stdoutWrite = process.stdout.write.bind(process.stdout);
  const stderrWrite = process.stderr.write.bind(process.stderr);
  let out = '';
  let err = '';
  process.stdout.write = ((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    err += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  return {
    stdout: () => out,
    stderr: () => err,
    restore: () => {
      process.stdout.write = stdoutWrite;
      process.stderr.write = stderrWrite;
    },
  };
}

/* ------------------------------------------------------------- pure helpers */

test('deployPolicyRow masks exactly the four roles and leaves chief alone', () => {
  const row = deployPolicyRow();
  assert.equal(row['id'], DEPLOY_PLUGIN_ROW_ID);
  assert.equal(row['name'], DEPLOY_PLUGIN_PACKAGE);
  const policies = (row['config'] as Record<string, unknown>)['policies'] as Record<string, unknown>;
  assert.deepEqual(Object.keys(policies).sort(), [...DEPLOY_MASKED_PRESETS].sort());
  for (const preset of DEPLOY_MASKED_PRESETS) {
    assert.deepEqual(policies[preset], { deny: ['$mcp'] });
  }
  assert.equal(policies['chief'], undefined);
  // stripMcpPromptSection stays unset: the plugin's auto mode decides.
  for (const preset of DEPLOY_MASKED_PRESETS) {
    assert.equal(Object.hasOwn(policies[preset] as object, 'stripMcpPromptSection'), false);
  }
});

test('readPolicyState sees a bare row and an insert-declared row, and nothing when absent', () => {
  assert.deepEqual(readPolicyState('- id: agent-default-model\n  config: {}\n'), {
    present: false,
    name: null,
    policies: null,
  });
  const bare = readPolicyState('- id: tool-visibility\n  name: dsh-tool-visibility\n  config:\n    policies:\n      coder:\n        deny: ["$mcp"]\n');
  assert.equal(bare.present, true);
  assert.equal(bare.name, 'dsh-tool-visibility');
  assert.deepEqual(Object.keys(bare.policies ?? {}), ['coder']);

  const inserted = readPolicyState(
    "- insert:\n    - id: tool-visibility\n      name: dsh-tool-visibility\n      config:\n        policies: {}\n",
  );
  assert.equal(inserted.present, true);
  assert.deepEqual(inserted.policies, {});
});

test('formatPolicy renders allow/deny in a stable one-line form', () => {
  assert.equal(formatPolicy({ deny: ['$mcp'] }), 'deny ["$mcp"]');
  assert.equal(formatPolicy({ allow: ['read'], deny: ['$mcp'] }), 'allow ["read"], deny ["$mcp"]');
  assert.equal(formatPolicy({}), '{}');
  assert.equal(formatPolicy(null), null);
});

/* ------------------------------------------------------------------- masks */

test('planDeployMasks derives masks from the current pools and keeps every allowed skill', () => {
  const fixture = makeFixture();
  try {
    const text = fs.readFileSync(fixture.patch, 'utf8');
    const planned = planDeployMasks({ patchText: text, profile: 'web', profileDir: fixture.profileDir, env: fixture.env });
    assert.equal(planned.masks.length, 4);
    for (const mask of planned.masks) {
      assert.deepEqual(mask.allow, [...POOLS[mask.preset]].sort((left, right) => left.localeCompare(right)));
      // Nothing from the pool may be masked: pool == allow.
      assert.deepEqual(mask.poolHidden, []);
      assert.deepEqual(mask.allowOutsidePool, []);
      // The mask directory is first and the pool is preserved.
      assert.equal(mask.plan.nextDirs[0], path.join(fixture.profileDir, 'skill-masks', mask.preset));
      assert.deepEqual(mask.plan.nextDirs.slice(1), [path.join(fixture.root, 'skill-pools', mask.preset)]);
      // The denied set is the host `office*` set only (no other skill roots here).
      assert.deepEqual(mask.plan.deny, ['office', 'office-docx', 'office-pptx', 'office-xlsx']);
    }
    assert.equal(planned.notes.some((note) => note.includes('вне allow-списка')), false);
  } finally {
    fixture.cleanup();
  }
});

test('planDeployMasks reports pool drift instead of silently hiding a new skill', () => {
  const fixture = makeFixture({ extraPool: true });
  try {
    const text = fs.readFileSync(fixture.patch, 'utf8');
    const planned = planDeployMasks({ patchText: text, profile: 'web', profileDir: fixture.profileDir, env: fixture.env });
    for (const mask of planned.masks) {
      assert.deepEqual(mask.poolHidden, ['added-later-skill']);
    }
    assert.match(planned.notes.join('\n'), /в пуле пресета "researcher" есть имена вне allow-списка/);
  } finally {
    fixture.cleanup();
  }
});

test('planDeployMasks does not report the mask directory as pool drift on a repeat run', () => {
  const fixture = makeFixture();
  try {
    const before = fs.readFileSync(fixture.patch, 'utf8');
    // First run: the mask directory does not exist yet.
    const first = planDeployMasks({ patchText: before, profile: 'web', profileDir: fixture.profileDir, env: fixture.env });
    const applied = applyOps(before, deployOps(first.masks), { label: fixture.patch });
    assert.equal(applied.ok, true);
    // The deployment writes stubs into <profile>/skill-masks/<preset>; a repeat run
    // sees that directory first in customSkillDirs.
    const stubDir = path.join(fixture.profileDir, 'skill-masks', 'researcher', 'stale-stub-skill');
    fs.mkdirSync(stubDir, { recursive: true });
    fs.writeFileSync(
      path.join(stubDir, 'SKILL.md'),
      '---\nname: stale-stub-skill\ndescription: "Masked by dsh-control"\ndisable-model-invocation: true\n---\n',
      'utf8',
    );

    const second = planDeployMasks({
      patchText: applied.text,
      profile: 'web',
      profileDir: fixture.profileDir,
      env: fixture.env,
    });
    const researcher = second.masks.find((mask) => mask.preset === 'researcher');
    assert.deepEqual(researcher?.poolHidden, []);
    assert.deepEqual(researcher?.allowOutsidePool, []);
    assert.equal(second.notes.some((note) => note.includes('вне allow-списка')), false);
  } finally {
    fixture.cleanup();
  }
});

test('planDeployMasks still reports real pool drift when the mask directory is present', () => {
  const fixture = makeFixture({ extraPool: true });
  try {
    const before = fs.readFileSync(fixture.patch, 'utf8');
    const first = planDeployMasks({ patchText: before, profile: 'web', profileDir: fixture.profileDir, env: fixture.env });
    const applied = applyOps(before, deployOps(first.masks), { label: fixture.patch });
    assert.equal(applied.ok, true);
    const stubDir = path.join(fixture.profileDir, 'skill-masks', 'researcher', 'stale-stub-skill');
    fs.mkdirSync(stubDir, { recursive: true });
    fs.writeFileSync(path.join(stubDir, 'SKILL.md'), '---\nname: stale-stub-skill\n---\n', 'utf8');

    const second = planDeployMasks({
      patchText: applied.text,
      profile: 'web',
      profileDir: fixture.profileDir,
      env: fixture.env,
    });
    const researcher = second.masks.find((mask) => mask.preset === 'researcher');
    // Only the real pool drift, never the stub directory.
    assert.deepEqual(researcher?.poolHidden, ['added-later-skill']);
    assert.match(second.notes.join('\n'), /в пуле пресета "researcher" есть имена вне allow-списка \(added-later-skill\)/);
  } finally {
    fixture.cleanup();
  }
});

test('deployOps changes four customSkillDirs and appends one host row, idempotently', () => {
  const fixture = makeFixture();
  try {
    const before = fs.readFileSync(fixture.patch, 'utf8');
    const masks = planDeployMasks({
      patchText: before,
      profile: 'web',
      profileDir: fixture.copyDir,
      env: fixture.env,
    }).masks;
    const first = applyOps(before, deployOps(masks), { label: 'fixture' });
    assert.equal(first.ok, true);
    const after = first.text;

    // The host row is a top-level entry, not a preset plugin.
    assert.match(after, new RegExp(`\\n- id: ${DEPLOY_PLUGIN_ROW_ID}\\n  name: ${DEPLOY_PLUGIN_PACKAGE}\\n`));
    for (const preset of DEPLOY_MASKED_PRESETS) {
      assert.match(after, new RegExp(`customSkillDirs:\\n\\s+- ${path.join(fixture.copyDir, 'skill-masks', preset)}`));
    }
    // Comments of the original file survive.
    const comments = (value: string): string[] => value.split('\n').filter((line) => /^\s*#/.test(line));
    assert.deepEqual(comments(after), comments(before));

    const second = applyOps(after, deployOps(masks), { label: 'fixture' });
    assert.equal(second.ok, true);
    assert.equal(second.outcomes.every((outcome) => outcome.status === 'unchanged'), true);
    assert.equal(unifiedDiff(after, second.text), '');
  } finally {
    fixture.cleanup();
  }
});

/* -------------------------------------------------------------------- tree */

test('presetDiffs marks chief and the base presets untouched and the four roles changed', () => {
  const tree = (skillDir: (preset: string) => string) =>
    [...DEPLOY_MASKED_PRESETS, 'chief'].flatMap((preset, index) => [
      {
        id: `preset-${preset}`,
        name: '@deepseek-ai/dsh-agent-preset',
        config: {
          id: preset,
          order: index,
          plugins: [
            { id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem', config: { customSkillDirs: [skillDir(preset)] } },
            { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs' },
          ],
        },
      },
    ]);

  const before = presetStates(tree((preset) => `/pool/${preset}`));
  // chief keeps its pool: only the four masked roles get a mask directory.
  const after = presetStates(
    tree((preset) => (preset === 'chief' ? `/pool/${preset}` : `/mask/${preset}`)),
  );
  const policy = deployPolicyRow()['config'] as Record<string, unknown>;
  const diffs = presetDiffs({
    before,
    after,
    policyBefore: { present: false, name: null, policies: null },
    policyAfter: { present: true, name: DEPLOY_PLUGIN_PACKAGE, policies: policy['policies'] as Record<string, unknown> },
  });

  const byPreset = new Map(diffs.map((diff) => [diff.preset, diff]));
  for (const preset of DEPLOY_MASKED_PRESETS) {
    const diff = byPreset.get(preset);
    assert.ok(diff !== undefined);
    assert.equal(diff.unchanged, false);
    assert.deepEqual(diff.addedDirs, [`/mask/${preset}`]);
    assert.deepEqual(diff.removedDirs, [`/pool/${preset}`]);
    assert.equal(diff.policyBefore, null);
    assert.equal(diff.policyAfter, 'deny ["$mcp"]');
    assert.deepEqual(diff.toolRows, { before: 1, after: 1 });
  }
  const chief = byPreset.get('chief');
  assert.ok(chief !== undefined);
  assert.equal(chief.unchanged, true);
  assert.equal(chief.policyAfter, null);
  assert.deepEqual(chief.addedDirs, []);
});

/* ------------------------------------------------------------------- apply */

function applyOptions(fixture: Fixture, extra: Record<string, unknown> = {}) {
  return {
    profile: 'web',
    targetCopy: fixture.copyDir,
    format: 'json' as const,
    env: fixture.env,
    enginePath: fakeEngine,
    now: () => new Date('2026-01-01T00:00:00.000Z'),
    ...extra,
  };
}

test('apply deploy writes the patch, the stubs and a backup, and is idempotent', () => {
  const fixture = makeFixture({ installPlugin: true });
  try {
    const before = sha256File(fixture.copyPatch);
    const capture1 = capture();
    let first: number;
    try {
      first = runApplyDeploy(applyOptions(fixture));
    } finally {
      capture1.restore();
    }
    assert.equal(first, 0, capture1.stderr());
    const report = JSON.parse(capture1.stdout()) as Record<string, unknown>;
    assert.equal(report['applied'], true);
    assert.equal((report['plugin'] as Record<string, unknown>)['installed'], true);
    assert.equal((report['install'] as Record<string, unknown>)['ran'], false);
    assert.deepEqual(report['gate'], {
      dumpConfig: 'ok',
      dumpConfigSchema: 'ok',
      treeRows: expectTreeRows(),
      mounted: true,
    });
    assert.equal(report['sha256Before'], before);
    assert.equal(sha256File(fixture.copyPatch), report['sha256After']);
    assert.notEqual(sha256File(fixture.copyPatch), before);

    const backup = report['backup'] as string;
    assert.equal(sha256File(backup), before);

    // Four presets × four office stubs were created, and nothing else.
    const stubs = report['stubs'] as { preset: string; dir: string }[];
    assert.equal(stubs.length, 4);
    for (const stub of stubs) {
      const dir = stub.dir;
      const names = fs.readdirSync(dir).sort();
      assert.deepEqual(names, ['office', 'office-docx', 'office-pptx', 'office-xlsx']);
      for (const name of names) {
        assert.match(
          fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8'),
          /disable-model-invocation: true\nuser-invocable: false/,
        );
      }
    }
    // The plugin row is in the written patch.
    assert.match(fs.readFileSync(fixture.copyPatch, 'utf8'), /- id: tool-visibility\n  name: dsh-tool-visibility/);

    // Second run: no change, no new backup.
    const shaAfterFirst = sha256File(fixture.copyPatch);
    const backupsAfterFirst = fs.readdirSync(path.join(fixture.copyDir, 'backups')).length;
    const capture2 = capture();
    let second: number;
    try {
      second = runApplyDeploy(applyOptions(fixture));
    } finally {
      capture2.restore();
    }
    assert.equal(second, 0, capture2.stderr());
    const repeat = JSON.parse(capture2.stdout()) as Record<string, unknown>;
    assert.equal(repeat['applied'], false);
    assert.equal(repeat['backup'], null);
    assert.equal(sha256File(fixture.copyPatch), shaAfterFirst);
    assert.equal(fs.readdirSync(path.join(fixture.copyDir, 'backups')).length, backupsAfterFirst);
  } finally {
    fixture.cleanup();
  }
});

/** The fake engine dumps one entry per preset insert plus two top-level rows. */
function expectTreeRows(): number {
  // 5 preset rows (each from its own `insert`) + registry row + the host row = 7.
  return 7;
}

test('apply deploy installs the package through the seam and reports the exact command', () => {
  const fixture = makeFixture({ installPlugin: false });
  try {
    const calls: string[][] = [];
    const childHomes: (string | undefined)[] = [];
    const capture1 = capture();
    let code: number;
    try {
      code = runApplyDeploy(
        applyOptions(fixture, {
          runPluginAdd: (input: { args: string[]; env: Record<string, string> }) => {
            calls.push(input.args);
            childHomes.push(input.env.DSH_HOME);
            return { status: 0, stdout: 'dsh: added\n', stderr: '' };
          },
        }),
      );
    } finally {
      capture1.restore();
    }
    assert.equal(code, 0, capture1.stderr());
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.slice(0, 4), ['plugin', '--profile', 'web', 'add']);
    assert.equal(calls[0]?.[4], path.join(repo, 'plugin'));
    // The install must target the copy, not the live profile.
    assert.deepEqual(childHomes, [path.dirname(path.dirname(fixture.copyDir))]);
    const report = JSON.parse(capture1.stdout()) as Record<string, unknown>;
    assert.equal((report['install'] as Record<string, unknown>)['ran'], true);
    assert.match(String((report['rollback'] as string[]).join('\n')), /dsh plugin --profile web remove dsh-tool-visibility/);
  } finally {
    fixture.cleanup();
  }
});

test('apply deploy reports a failed install and changes nothing', () => {
  const fixture = makeFixture({ installPlugin: false });
  try {
    const before = sha256File(fixture.copyPatch);
    const capture1 = capture();
    let code: number;
    try {
      code = runApplyDeploy(
        applyOptions(fixture, {
          runPluginAdd: () => ({ status: 1, stdout: '', stderr: 'ERR_PNPM no store' }),
        }),
      );
    } finally {
      capture1.restore();
    }
    assert.equal(code, 1);
    assert.match(capture1.stderr(), /установка пакета не удалась/);
    assert.match(capture1.stderr(), /dsh plugin --profile web add/);
    assert.equal(sha256File(fixture.copyPatch), before);
  } finally {
    fixture.cleanup();
  }
});

test('apply deploy passes --pnpm-flag values to dsh plugin add after the package path', () => {
  const fixture = makeFixture({ installPlugin: false });
  try {
    const calls: string[][] = [];
    const capture1 = capture();
    let code: number;
    try {
      code = runApplyDeploy(
        applyOptions(fixture, {
          pnpmFlags: ['--store-dir=/srv/pnpm-store', '--package-import-method=copy'],
          runPluginAdd: (input: { args: string[] }) => {
            calls.push(input.args);
            return { status: 0, stdout: '', stderr: '' };
          },
        }),
      );
    } finally {
      capture1.restore();
    }
    assert.equal(code, 0, capture1.stderr());
    assert.equal(calls.length, 1);
    // Exactly the old argument list, with the pnpm flags appended in argv order.
    assert.deepEqual(calls[0], [
      'plugin',
      '--profile',
      'web',
      'add',
      path.join(repo, 'plugin'),
      '--store-dir=/srv/pnpm-store',
      '--package-import-method=copy',
    ]);
    const report = JSON.parse(capture1.stdout()) as Record<string, unknown>;
    assert.deepEqual((report['install'] as Record<string, unknown>)['pnpmFlags'], [
      '--store-dir=/srv/pnpm-store',
      '--package-import-method=copy',
    ]);
  } finally {
    fixture.cleanup();
  }
});

test('apply deploy without --pnpm-flag keeps the arguments a plain dsh plugin add gets', () => {
  const fixture = makeFixture({ installPlugin: false });
  try {
    const calls: string[][] = [];
    const capture1 = capture();
    try {
      runApplyDeploy(
        applyOptions(fixture, {
          runPluginAdd: (input: { args: string[] }) => {
            calls.push(input.args);
            return { status: 0, stdout: '', stderr: '' };
          },
        }),
      );
    } finally {
      capture1.restore();
    }
    assert.deepEqual(calls[0], ['plugin', '--profile', 'web', 'add', path.join(repo, 'plugin')]);
    assert.equal(calls[0]?.length, 5);
  } finally {
    fixture.cleanup();
  }
});

test('a failed install prints the pnpm tail, the store bypass and leaves the package uninstalled', () => {
  const fixture = makeFixture({ installPlugin: false });
  try {
    const patchBefore = sha256File(fixture.copyPatch);
    const packagePath = path.join(fixture.copyDir, 'package.json');
    const packageBefore = sha256File(packagePath);
    const pnpmStderr = [
      'Progress: resolved 1, reused 0, downloaded 0',
      'ERR_PNPM_UNEXPECTED_STORE  Unexpected store location',
      '',
      'The dependencies at "/tmp/deploy-home3/profiles/web" are currently linked from the store',
      'at "/home/sfx/.local/share/pnpm/store/v11", but pnpm now wants "/tmp/.pnpm-store/v11".',
    ].join('\n');
    const capture1 = capture();
    let code: number;
    try {
      code = runApplyDeploy(
        applyOptions(fixture, {
          runPluginAdd: () => ({ status: 1, stdout: '', stderr: pnpmStderr }),
        }),
      );
    } finally {
      capture1.restore();
    }
    assert.equal(code, 1);
    const err = capture1.stderr();
    assert.match(err, /установка пакета не удалась/);
    assert.match(err, /dsh-tool-visibility НЕ установлен, патч не изменён/);
    assert.match(err, /код возврата 1/);
    // The error code is named separately and only the tail of the output is shown.
    assert.match(err, /error: pnpm: ERR_PNPM_UNEXPECTED_STORE/);
    assert.match(err, /хвост pnpm \(последние \d+ строк\)/);
    // The ready-made CLI bypass with the store under $HOME of this fixture.
    const store = path.join(fixture.root, '.local', 'share', 'pnpm', 'store');
    assert.ok(err.includes(`--pnpm-flag=--store-dir=${store}`), err);
    assert.ok(err.includes('--pnpm-flag=--package-import-method=copy'), err);
    // No runtime-dir symptom in this output: that hint stays out.
    assert.equal(/XDG_RUNTIME_DIR/.test(err), false);
    // The install is the only thing that failed: patch and manifest are untouched.
    assert.equal(sha256File(fixture.copyPatch), patchBefore);
    assert.equal(sha256File(packagePath), packageBefore);
    // Nothing is reported as applied.
    assert.equal(/applied/.test(capture1.stdout()), false);
  } finally {
    fixture.cleanup();
  }
});

test('the pnpm error code survives a tail cut that drops the headline', () => {
  const fixture = makeFixture({ installPlugin: false });
  try {
    const filler = Array.from({ length: 12 }, (_, index) => `        help line ${String(index)}`);
    const stderr = ['Error: ERR_PNPM_UNEXPECTED_STORE', '', '  × adding a new package', ...filler].join('\n');
    const capture1 = capture();
    try {
      runApplyDeploy(applyOptions(fixture, { runPluginAdd: () => ({ status: 1, stdout: '', stderr }) }));
    } finally {
      capture1.restore();
    }
    const err = capture1.stderr();
    assert.match(err, /error: pnpm: ERR_PNPM_UNEXPECTED_STORE/);
    assert.match(err, /help line 11/);
    assert.equal(err.includes('help line 0\n'), false);
  } finally {
    fixture.cleanup();
  }
});

test('the install hint mentions XDG_RUNTIME_DIR only on an operation-lock/run-user symptom', () => {
  const fixture = makeFixture({ installPlugin: false });
  try {
    const capture1 = capture();
    try {
      runApplyDeploy(
        applyOptions(fixture, {
          pnpmFlags: ['--store-dir=/srv/store'],
          runPluginAdd: () => ({
            status: 1,
            stdout: '',
            stderr: 'ERR_PNPM_EPERM operation-lock: EACCES /run/user/1000/pnpm-operation-lock.yaml',
          }),
        }),
      );
    } finally {
      capture1.restore();
    }
    assert.match(capture1.stderr(), /XDG_RUNTIME_DIR/);
  } finally {
    fixture.cleanup();
  }
});

test('plan deploy prints the --pnpm-flag values in the install-package step', () => {
  const fixture = makeFixture({ installPlugin: false });
  try {
    const withFlags = capture();
    let code: number;
    try {
      code = runPlanDeploy({
        profile: 'web',
        targetCopy: null,
        format: 'json',
        env: fixture.env,
        enginePath: fakeEngine,
        pnpmFlags: ['--store-dir=/srv/pnpm-store', '--package-import-method=copy'],
      });
    } finally {
      withFlags.restore();
    }
    assert.equal(code, 0, withFlags.stderr());
    const report = JSON.parse(withFlags.stdout()) as {
      pnpm: { flags: string[] };
      steps: { id: string; command?: string; details: string[] }[];
    };
    assert.deepEqual(report.pnpm.flags, ['--store-dir=/srv/pnpm-store', '--package-import-method=copy']);
    const install = report.steps.find((step) => step.id === 'install-package');
    assert.ok(install !== undefined);
    assert.equal(
      install.command,
      `dsh plugin --profile web add ${path.join(repo, 'plugin')} --store-dir=/srv/pnpm-store --package-import-method=copy`,
    );
    assert.match(install.details.join('\n'), /pnpm-флаги \(после пути пакета\): --store-dir=\/srv\/pnpm-store/);

    // Without flags the same step says that pnpm picks its default store.
    const withoutFlags = capture();
    try {
      code = runPlanDeploy({ profile: 'web', targetCopy: null, format: 'json', env: fixture.env, enginePath: fakeEngine });
    } finally {
      withoutFlags.restore();
    }
    assert.equal(code, 0, withoutFlags.stderr());
    const plain = JSON.parse(withoutFlags.stdout()) as {
      pnpm: { flags: string[] };
      steps: { id: string; command?: string; details: string[] }[];
    };
    assert.deepEqual(plain.pnpm.flags, []);
    const plainInstall = plain.steps.find((step) => step.id === 'install-package');
    assert.ok(plainInstall !== undefined);
    assert.match(plainInstall.details.join('\n'), /pnpm-флаги не заданы: pnpm возьмёт store по умолчанию/);
    assert.equal(plainInstall.command, `dsh plugin --profile web add ${path.join(repo, 'plugin')}`);
  } finally {
    fixture.cleanup();
  }
});

test('apply deploy refuses a flat copy for the install step instead of installing elsewhere', () => {
  const fixture = makeFixture({ installPlugin: false });
  const flat = path.join(fixture.root, 'flat-copy');
  fs.cpSync(fixture.profileDir, flat, { recursive: true });
  try {
    const capture1 = capture();
    let code: number;
    try {
      code = runApplyDeploy({ ...applyOptions(fixture), targetCopy: flat });
    } finally {
      capture1.restore();
    }
    assert.equal(code, 2);
    assert.match(capture1.stderr(), /не имеет формы <root>\/profiles\/<profile>/);
    assert.match(capture1.stderr(), /mkdir -p <root>\/profiles/);
    assert.equal(sha256File(path.join(flat, 'cordis.patch.yml')), sha256File(fixture.patch));
  } finally {
    fixture.cleanup();
  }
});

test('apply deploy fails the gate on a broken candidate and names the package removal', () => {
  const fixture = makeFixture({ installPlugin: true, patchSuffix: '\n# GATE_BROKEN\n' });
  try {
    const before = sha256File(fixture.copyPatch);
    const capture1 = capture();
    let code: number;
    try {
      code = runApplyDeploy(applyOptions(fixture));
    } finally {
      capture1.restore();
    }
    assert.equal(code, 2);
    assert.match(capture1.stderr(), /гейт валидации не пройден/);
    assert.match(capture1.stderr(), /dsh plugin --profile web remove dsh-tool-visibility/);
    assert.equal(sha256File(fixture.copyPatch), before);
    assert.equal(fs.existsSync(path.join(fixture.copyDir, 'skill-masks')), false);
  } finally {
    fixture.cleanup();
  }
});
