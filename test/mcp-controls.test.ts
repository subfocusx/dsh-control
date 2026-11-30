/**
 * `mcp set` on a profile fixture: plan, apply, idempotency, gate refusal.
 *
 * The fixture is the same profile patch the other CLI tests use, and the engine
 * is the fake one, so nothing here touches a real DSH installation: the point is
 * the write chain (plan → gate → backup → sha256) and the policy semantics
 * (`hidden` adds `$mcp` without touching other presets, `available` deletes the
 * key instead of writing an empty list).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { unifiedDiff } from '../src/lib/diff.ts';
import { parseCordisYaml } from '../src/lib/yaml.ts';
import { runMcpSet } from '../src/commands/mcp.ts';
import { declaredPresets, planMcpAccess, readMcpPolicy } from '../src/lib/mcp-policy.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const FIXTURE = fs.readFileSync(path.join(here, 'fixtures', 'cordis.patch.web.yml'), 'utf8');
const fakeEngine = path.join(repo, 'test-support', 'fake-engine.mjs');

const POLICY_PATCH = `${FIXTURE.trimEnd()}

- id: tool-visibility
  name: dsh-tool-visibility
  config:
    policies:
      researcher:
        deny:
          - $mcp
      coder:
        deny:
          - $mcp
`;

type Home = { root: string; copy: string; patch: string; env: NodeJS.ProcessEnv };

function makeHome(patchText = POLICY_PATCH): Home {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-mcp-'));
  const copy = path.join(root, 'copy');
  fs.mkdirSync(copy, { recursive: true });
  fs.writeFileSync(
    path.join(copy, 'package.json'),
    JSON.stringify({ name: 'dsh-profile-web', dsh: { profile: { bundles: [] } } }, null, 2),
    'utf8',
  );
  fs.writeFileSync(path.join(copy, 'cordis.patch.yml'), patchText, 'utf8');
  return {
    root,
    copy,
    patch: path.join(copy, 'cordis.patch.yml'),
    env: { ...process.env, DSH_HOME: path.join(root, 'home'), DSH_CONTROL_ENGINE: fakeEngine },
  };
}

/** Capture stdout/stderr of one command run. */
function capture(run: () => number): { code: number; out: string; err: string } {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  const outWrite = process.stdout.write.bind(process.stdout);
  const errWrite = process.stderr.write.bind(process.stderr);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (process.stdout as any).write = (chunk: string) => {
    outChunks.push(String(chunk));
    return true;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (process.stderr as any).write = (chunk: string) => {
    errChunks.push(String(chunk));
    return true;
  };
  try {
    const code = run();
    return { code, out: outChunks.join(''), err: errChunks.join('') };
  } finally {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (process.stdout as any).write = outWrite;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (process.stderr as any).write = errWrite;
  }
}

function options(home: Home, extra: Record<string, unknown>): Parameters<typeof runMcpSet>[0] {
  return {
    profile: 'web',
    preset: null,
    state: null,
    targetCopy: home.copy,
    env: home.env,
    format: 'table',
    ...extra,
  } as Parameters<typeof runMcpSet>[0];
}

function policyOf(text: string, preset: string): string[] | null {
  const facts = readMcpPolicy(text, preset);
  return facts.entry === null ? null : facts.entry.deny;
}

test('the planner hides one preset without touching the other policies', () => {
  const plan = planMcpAccess(POLICY_PATCH, 'chief', 'hidden');
  assert.equal(plan.changed, true);
  assert.deepEqual(plan.denyBefore, null);
  assert.deepEqual(plan.denyAfter, ['$mcp']);
  assert.deepEqual(
    declaredPresets(POLICY_PATCH),
    ['researcher', 'coder', 'chief'],
    'the fixture declares three presets, so target selection is real',
  );
});

test('the planner keeps existing deny entries when it adds $mcp', () => {
  const text = POLICY_PATCH.replace(
    '      coder:\n        deny:\n          - $mcp',
    '      coder:\n        deny:\n          - bash\n          - $mcp',
  );
  const plan = planMcpAccess(text, 'coder', 'hidden');
  assert.deepEqual(plan.denyBefore, ['bash', '$mcp']);
  assert.equal(plan.changed, false, 'already hidden: the plan is a no-op');
  assert.deepEqual(plan.ops.length, 1, 'the operation still runs, and reports unchanged');
});

test('available deletes the key and says so when policies becomes empty', () => {
    const onlyResearcher = `${FIXTURE.trimEnd()}

- id: tool-visibility
  name: dsh-tool-visibility
  config:
    policies:
      researcher:
        deny:
          - $mcp
`;
  const plan = planMcpAccess(onlyResearcher, 'researcher', 'available');
  assert.equal(plan.changed, true);
  assert.deepEqual(plan.denyBefore, ['$mcp']);
  assert.equal(plan.denyAfter, null);
  assert.equal(plan.ops[0]?.op, 'removeConfigKey');
  assert.match(plan.warnings.join('\n'), /policies после удаления пуст/);
});

test('an unknown preset and a missing policy row are readable errors', () => {
  assert.throws(() => planMcpAccess(POLICY_PATCH, 'ghost', 'hidden'), /не найден в профильном патче/);
  assert.throws(() => planMcpAccess(FIXTURE, 'chief', 'hidden'), /нет строки tool-visibility/);
  assert.throws(() => planMcpAccess(POLICY_PATCH, 'ghost', 'available'), /не найден в профильном патче/);
});

test('plan writes nothing and prints the one-entry diff', () => {
  const home = makeHome();
  try {
    const before = fs.readFileSync(home.patch, 'utf8');
    const run = capture(() => runMcpSet(options(home, { preset: 'chief', state: 'hidden' })));
    assert.equal(run.code, 0, run.err);
    assert.match(run.out, /mode\s+plan \(ничего не записано/);
    assert.match(run.out, /deny before\s+\(политики нет: MCP доступен\)/);
    assert.match(run.out, /others\s+не меняются: coder, researcher/);
    assert.match(run.out, /^\+      chief:$/m);
    assert.equal(fs.readFileSync(home.patch, 'utf8'), before, 'plan never writes');
    assert.equal(fs.existsSync(path.join(home.copy, 'backups')), false, 'no backup directory is even created');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('apply writes one policy entry, backs it up and the repeat changes nothing', () => {
  const home = makeHome();
  try {
    const before = fs.readFileSync(home.patch, 'utf8');
    const first = capture(() =>
      runMcpSet(options(home, { preset: 'chief', state: 'hidden', apply: true })),
    );
    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /applied\s+yes/);
    assert.match(first.out, /backup\s+\/.*backups\/cordis\.patch\.yml\.bak/);

    const after = fs.readFileSync(home.patch, 'utf8');
    assert.notEqual(after, before);
    assert.deepEqual(policyOf(after, 'chief'), ['$mcp']);
    for (const preset of ['researcher', 'coder']) {
      assert.deepEqual(policyOf(after, preset), ['$mcp'], `${preset} is untouched`);
    }
    // Only the new entry differs: exactly three added lines, nothing removed.
    const diff = unifiedDiff(before, after)
      .split('\n')
      .filter((line) => (line.startsWith('+') || line.startsWith('-')) && !line.startsWith('+++') && !line.startsWith('---'));
    assert.deepEqual(diff, ['+      chief:', '+        deny:', '+          - $mcp']);

    const repeat = capture(() =>
      runMcpSet(options(home, { preset: 'chief', state: 'hidden', apply: true })),
    );
    assert.equal(repeat.code, 0, repeat.err);
    assert.match(repeat.out, /applied\s+no \(идемпотентный повтор\)/);
    assert.equal(fs.readFileSync(home.patch, 'utf8'), after, 'a repeat writes nothing');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('available removes the key, not the row, and leaves other presets alone', () => {
  const home = makeHome();
  try {
    const run = capture(() =>
      runMcpSet(options(home, { preset: 'researcher', state: 'available', apply: true })),
    );
    assert.equal(run.code, 0, run.err);
    const text = fs.readFileSync(home.patch, 'utf8');
    assert.equal(policyOf(text, 'researcher'), null, 'the key is gone');
    assert.doesNotMatch(text, /researcher:/);
    assert.match(text, /- id: tool-visibility/, 'the row itself stays');
    assert.deepEqual(policyOf(text, 'coder'), ['$mcp']);
    assert.equal(JSON.parse(JSON.stringify(parseCordisYaml(text).value)).length > 0, true);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a copy is required: the live profile is refused without --i-know', () => {
  const home = makeHome();
  try {
    const liveDir = path.join(home.root, 'home', 'profiles', 'web');
    fs.mkdirSync(liveDir, { recursive: true });
    fs.writeFileSync(path.join(liveDir, 'cordis.patch.yml'), POLICY_PATCH, 'utf8');
    const run = capture(() =>
      runMcpSet({
        profile: 'web',
        preset: 'chief',
        state: 'hidden',
        targetCopy: liveDir,
        apply: true,
        env: home.env,
        format: 'table',
      } as Parameters<typeof runMcpSet>[0]),
    );
    assert.equal(run.code, 2);
    assert.match(run.err, /живой профиль/);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('json plan says readOnly=true: a plan writes nothing', () => {
  const home = makeHome();
  try {
    const run = capture(() =>
      runMcpSet(options(home, { preset: 'chief', state: 'hidden', format: 'json' })),
    );
    assert.equal(run.code, 0, run.err);
    const report = JSON.parse(run.out) as {
      readOnly: boolean;
      idempotent: boolean;
      diff: string | null;
      target: { action: string; denyAfter: string[]; others: { preset: string; same: boolean }[] };
    };
    assert.equal(report.readOnly, true, 'the plan document writes nothing');
    assert.equal(report.idempotent, false);
    assert.equal(report.target.action, 'mcp-hidden');
    assert.deepEqual((report.target.denyAfter as string[]), ['$mcp']);
    assert.equal((report.target.others as { same: boolean }[]).every((entry) => entry.same), true);
    assert.equal(typeof report.diff, 'string');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});
