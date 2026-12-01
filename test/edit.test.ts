/**
 * `edit` — one batch of switches for one preset, on a profile fixture.
 *
 * The editor turns several things at once, so the command has to behave like a
 * single operation: one plan, one diff, one backup, one undo. What is asserted
 * here is exactly that, plus the semantics the screen depends on:
 *
 *   - `--mcp on` deletes the whole-surface mask, `--mcp off` writes `$mcp`;
 *   - `--server <name>=off` writes only that server's pattern, and a server can
 *     stay masked while MCP itself is open;
 *   - `--skill <name>=off` writes a mask stub, `--skill <name>=on` removes it;
 *   - a repeat with the same values reports `idempotent: true` and writes
 *     nothing; a rollback restores the patch byte for byte.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildEditPlan, nextDeny, parseToggle, parseToggleArgs, runEdit, serverPattern } from '../src/commands/edit.ts';
import { readMcpPolicy } from '../src/lib/mcp-policy.ts';
import { runRollback } from '../src/commands/write.ts';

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
          - mcp__bitwarden__*
`;

type Home = { root: string; copy: string; patch: string; env: NodeJS.ProcessEnv; home: string };

function makeHome(patchText = POLICY_PATCH, skills: string[] = []): Home {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-edit-'));
  const copy = path.join(root, 'copy');
  const home = path.join(root, 'home');
  fs.mkdirSync(copy, { recursive: true });
  fs.mkdirSync(path.join(home, 'skills'), { recursive: true });
  fs.writeFileSync(
    path.join(copy, 'package.json'),
    JSON.stringify({ name: 'dsh-profile-web', dsh: { profile: { bundles: [] } } }, null, 2),
    'utf8',
  );
  fs.writeFileSync(path.join(copy, 'cordis.patch.yml'), patchText, 'utf8');
  for (const skill of skills) {
    const dir = path.join(home, 'skills', skill);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${skill}\ndescription: test skill ${skill}\n---\n`, 'utf8');
  }
  return { root, copy, patch: path.join(copy, 'cordis.patch.yml'), env: { ...process.env, DSH_HOME: home, DSH_CONTROL_ENGINE: fakeEngine }, home };
}

function capture(run: () => number): { code: number; out: string; err: string } {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  const outWrite = process.stdout.write.bind(process.stdout);
  const errWrite = process.stderr.write.bind(process.stderr);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (process.stdout as any).write = (chunk: string) => { outChunks.push(String(chunk)); return true; };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (process.stderr as any).write = (chunk: string) => { errChunks.push(String(chunk)); return true; };
  try {
    return { code: run(), out: outChunks.join(''), err: errChunks.join('') };
  } finally {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (process.stdout as any).write = outWrite;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (process.stderr as any).write = errWrite;
  }
}

function options(home: Home, extra: Record<string, unknown>): Parameters<typeof runEdit>[0] {
  return {
    profile: 'web',
    preset: null,
    mcp: null,
    servers: [],
    skills: [],
    targetCopy: home.copy,
    env: home.env,
    format: 'table',
    ...extra,
  } as Parameters<typeof runEdit>[0];
}

test('on and off are parsed, and both flag spellings work', () => {
  assert.equal(parseToggle('on'), true);
  assert.equal(parseToggle('OFF'), false);
  assert.equal(parseToggle('maybe'), null);
  assert.deepEqual(parseToggleArgs(['--server', 'bitwarden=off'], 1).consumed, 1);
  const two = parseToggleArgs(['bitwarden', 'off'], 0);
  assert.equal(two.consumed, 2);
  assert.deepEqual('toggle' in two ? two.toggle : null, { name: 'bitwarden', value: false });
  assert.equal('error' in parseToggleArgs(['bitwarden', 'nope'], 0), true);
  assert.equal(serverPattern('bitwarden'), 'mcp__bitwarden__*');
});

test('the deny list is rewritten as a whole, not patched in place', () => {
  assert.deepEqual(nextDeny(['$mcp'], { mcp: true, servers: [] }), null, 'open MCP: the key goes away');
  assert.deepEqual(nextDeny(['$mcp'], { mcp: false, servers: [] }), ['$mcp'], 'already closed');
  assert.deepEqual(nextDeny(null, { mcp: false, servers: [] }), ['$mcp']);
  assert.deepEqual(nextDeny(['$mcp'], { mcp: true, servers: [{ name: 'bitwarden', value: false }] }), ['mcp__bitwarden__*']);
  assert.deepEqual(
    nextDeny(['mcp__bitwarden__*'], { mcp: null, servers: [{ name: 'bitwarden', value: true }] }),
    null,
    'the last pattern removed empties the list, so the key goes away',
  );
  assert.deepEqual(
    nextDeny(['$mcp'], { mcp: false, servers: [{ name: 'bitwarden', value: true }] }),
    ['$mcp'],
    'a whole-surface mask wins over a per-server switch',
  );
  // A skill-only edit must not touch the MCP policy at all: the screen sends
  // `mcp: null`, and that means "leave it exactly as it is".
  assert.deepEqual(nextDeny(['$mcp'], { mcp: null, servers: [] }), ['$mcp']);
  assert.deepEqual(nextDeny(['$mcp'], { mcp: null, servers: [{ name: 'bitwarden', value: false }] }), ['$mcp'],
    'a server switch under a whole mask would be a no-op');
  assert.deepEqual(nextDeny(['bash'], { mcp: null, servers: [] }), ['bash']);
});

test('a plan for MCP on plus one masked server says exactly that', () => {
  const home = makeHome();
  try {
    const run = capture(() => runEdit(options(home, {
      preset: 'researcher',
      mcp: 'on',
      servers: [{ name: 'bitwarden', value: false }],
      format: 'json',
    })));
    assert.equal(run.code, 0, run.err);
    const report = JSON.parse(run.out) as Record<string, unknown>;
    assert.equal(report['readOnly'], true);
    assert.equal(report['idempotent'], false);
    assert.deepEqual(report['mcp'], {
      before: 'hidden',
      after: 'available',
      denyBefore: ['$mcp'],
      denyAfter: ['mcp__bitwarden__*'],
    });
    assert.deepEqual(report['servers'], [{ name: 'bitwarden', before: false, after: false }]);
    assert.match(String(report['diff']), /mcp__bitwarden__/);
    assert.equal(fs.readFileSync(home.patch, 'utf8'), POLICY_PATCH, 'a plan writes nothing');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a plan for a skill writes a mask stub and says which file', () => {
  const home = makeHome(POLICY_PATCH, ['alpha']);
  try {
    const run = capture(() => runEdit(options(home, {
      preset: 'chief',
      skills: [{ name: 'alpha', value: false }],
      format: 'json',
    })));
    assert.equal(run.code, 0, run.err);
    const report = JSON.parse(run.out) as Record<string, unknown>;
    assert.deepEqual(report['skills'], [{ name: 'alpha', before: true, after: false }]);
    const written = (report['wouldWrite'] as { files: string[]; dirs: string[] });
    assert.ok(written.files.some((file) => file.endsWith('SKILL.md')), JSON.stringify(written));
    assert.ok(!fs.existsSync(path.join(home.copy, 'skill-masks', 'chief', 'alpha', 'SKILL.md')), 'planning wrote the stub');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('apply writes, a repeat is idempotent, and rollback is byte for byte', () => {
  const home = makeHome();
  try {
    const before = fs.readFileSync(home.patch, 'utf8');
    const applied = capture(() => runEdit(options(home, {
      preset: 'researcher',
      mcp: 'on',
      servers: [{ name: 'bitwarden', value: false }],
      apply: true,
      format: 'json',
    })));
    assert.equal(applied.code, 0, applied.err);
    const report = JSON.parse(applied.out) as Record<string, unknown>;
    assert.equal(report['applied'], true);
    assert.equal(report['idempotent'], false);
    assert.ok(typeof report['backup'] === 'string', 'one backup for the batch');
    const after = fs.readFileSync(home.patch, 'utf8');
    assert.notEqual(after, before);
    assert.deepEqual(readMcpPolicy(after, 'researcher').entry?.deny, ['mcp__bitwarden__*']);
    assert.deepEqual(readMcpPolicy(after, 'coder').entry?.deny, ['mcp__bitwarden__*'], 'other presets untouched');

    const repeat = capture(() => runEdit(options(home, {
      preset: 'researcher',
      mcp: 'on',
      servers: [{ name: 'bitwarden', value: false }],
      apply: true,
      format: 'json',
    })));
    assert.equal(repeat.code, 0, repeat.err);
    const second = JSON.parse(repeat.out) as Record<string, unknown>;
    assert.equal(second['idempotent'], true, 'same values: nothing to do');
    assert.equal(second['applied'], false);
    assert.equal(second['backup'], null);
    assert.equal(fs.readFileSync(home.patch, 'utf8'), after, 'the repeat must not touch the file');

    const rolled = capture(() => runRollback({ profile: 'web', targetCopy: home.copy, env: home.env }));
    assert.equal(rolled.code, 0, rolled.err);
    assert.equal(fs.readFileSync(home.patch, 'utf8'), before, 'the rollback restores the original text');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a batch of a switch and two skills lands in one patch edit and one manifest', () => {
  const home = makeHome(POLICY_PATCH, ['alpha', 'beta']);
  try {
    const applied = capture(() => runEdit(options(home, {
      preset: 'chief',
      skills: [{ name: 'alpha', value: false }, { name: 'beta', value: false }],
      apply: true,
      format: 'json',
    })));
    assert.equal(applied.code, 0, applied.err);
    const report = JSON.parse(applied.out) as Record<string, unknown>;
    assert.equal(report['backup'], null, 'no patch change: no backup needed');
    const manifest = String(report['manifest']);
    const record = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { createdFiles: { path: string }[]; command: string };
    assert.equal(record.command, 'edit');
    assert.equal(record.createdFiles.length, 2, 'both stubs are recorded for undo');
    for (const skill of ['alpha', 'beta']) {
      assert.ok(fs.existsSync(path.join(home.copy, 'skill-masks', 'chief', skill, 'SKILL.md')), `${skill} stub`);
    }

    const undo = capture(() => runEdit(options(home, {
      preset: 'chief',
      skills: [{ name: 'alpha', value: true }, { name: 'beta', value: true }],
      apply: true,
      format: 'json',
    })));
    assert.equal(undo.code, 0, undo.err);
    for (const skill of ['alpha', 'beta']) {
      assert.ok(!fs.existsSync(path.join(home.copy, 'skill-masks', 'chief', skill, 'SKILL.md')), `${skill} stub lifted`);
    }
    assert.ok(!fs.existsSync(path.join(home.copy, 'skill-masks', 'chief', 'alpha')), 'the empty mask dir goes too');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a missing preset is a usage error, not a silent no-op', () => {
  const home = makeHome();
  try {
    const run = capture(() => runEdit(options(home, { mcp: 'on' })));
    assert.equal(run.code, 2);
    assert.match(run.err, /--preset/);
    const bad = capture(() => runEdit(options(home, { preset: 'researcher', mcp: 'maybe' })));
    assert.equal(bad.code, 2);
    assert.match(bad.err, /on\|off/);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('the plan keeps the whole-surface mask when the switch says off', () => {
  const home = makeHome();
  try {
    const plan = buildEditPlan({
      patchText: POLICY_PATCH,
      preset: 'coder',
      mcp: false,
      servers: [],
      skills: [],
      profileDir: home.copy,
      env: home.env,
    });
    assert.deepEqual(plan.mcp.denyAfter, ['$mcp']);
    assert.equal(plan.mcp.after, 'hidden');
    assert.equal(plan.changed, true);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('turning one masked skill on lifts its own stub and leaves the others alone', () => {
  const home = makeHome(POLICY_PATCH, ['alpha', 'beta']);
  try {
    // chief's own pool: the skills are reachable from it, so enabling one is
    // purely a mask question — no directory has to be added.
    const pool = path.join(home.home, 'skill-pools', 'chief');
    for (const skill of ['alpha', 'beta']) {
      fs.mkdirSync(path.join(pool, skill), { recursive: true });
      fs.writeFileSync(path.join(pool, skill, 'SKILL.md'), `---\nname: ${skill}\ndescription: test ${skill}\n---\n`, 'utf8');
    }
    // The fixture names a synthetic pool; point it at the real one so the skill
    // is reachable and the only thing left to change is the mask.
    const before = POLICY_PATCH.replaceAll('/synthetic/skill-pools/chief', pool);
    fs.writeFileSync(home.patch, before, 'utf8');
    // Mask both, then enable only alpha.
    const mask = capture(() => runEdit(options(home, {
      preset: 'chief',
      skills: [{ name: 'alpha', value: false }, { name: 'beta', value: false }],
      apply: true,
      format: 'json',
    })));
    assert.equal(mask.code, 0, mask.err);
    const stubA = path.join(home.copy, 'skill-masks', 'chief', 'alpha', 'SKILL.md');
    const stubB = path.join(home.copy, 'skill-masks', 'chief', 'beta', 'SKILL.md');
    assert.ok(fs.existsSync(stubA) && fs.existsSync(stubB), 'both stubs exist before');

    const unmask = capture(() => runEdit(options(home, {
      preset: 'chief',
      skills: [{ name: 'alpha', value: true }],
      apply: true,
      format: 'json',
    })));
    assert.equal(unmask.code, 0, unmask.err);
    const report = JSON.parse(unmask.out) as Record<string, unknown>;
    assert.deepEqual(report['skills'], [{ name: 'alpha', before: false, after: true }]);
    assert.equal(fs.existsSync(stubA), false, 'alpha stub is gone');
    assert.equal(fs.existsSync(stubB), true, 'beta stub is untouched');
    // No catalogue order was touched: the point of a per-skill mask is that
    // lifting it cannot depend on which directory wins.
    assert.equal(fs.readFileSync(home.patch, 'utf8'), before, 'no directory order was touched');
    const changes = report['changes'] as { kind: string; summary: string }[];
    assert.ok(changes.some((entry) => entry.kind === 'file' && entry.summary.includes(stubA)), JSON.stringify(changes));
    // The manifest must carry the stub text, otherwise undo cannot put it back.
    const manifest = JSON.parse(fs.readFileSync(String(report['manifest']), 'utf8')) as {
      removed: { path: string; content: { path: string; content: string }[] }[];
    };
    const restored = manifest.removed.find((entry) => entry.content.some((file) => file.path === stubA));
    assert.ok(restored !== undefined, JSON.stringify(manifest.removed));
    assert.match(restored?.content[0]?.content ?? '', /name: alpha/u, 'the stub text is recorded');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a skill that lives only in another pool gets that pool, not the mask order', () => {
  const home = makeHome(POLICY_PATCH, []);
  try {
    // A skill in a foreign pool: /home/sfx/.dsh/skill-pools/<preset> style.
    const pool = path.join(home.home, 'skill-pools', 'researcher', 'foreign');
    fs.mkdirSync(pool, { recursive: true });
    // A skill is a directory with a `SKILL.md` that carries name *and* description;
    // without the description the scanner ignores it, and the plan would then be
    // about a skill that does not exist.
    fs.writeFileSync(path.join(pool, 'SKILL.md'), '---\nname: foreign\ndescription: a test skill\n---\n', 'utf8');
    const plan = buildEditPlan({
      patchText: POLICY_PATCH,
      preset: 'chief',
      mcp: null,
      servers: [],
      skills: [{ name: 'foreign', value: true }],
      profileDir: home.copy,
      env: home.env,
    });
    const patch = plan.text;
    assert.match(patch, /skill-pools\/researcher/u, 'the pool that holds the skill is added');
    assert.ok(plan.changes.some((entry) => entry.kind === 'patch'), JSON.stringify(plan.changes));
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

/* -------------------------------------- what a failed / unconfirmed apply says */

test('a gate that never answers reports a quiet engine and writes nothing', () => {
  const home = makeHome();
  try {
    const silent = (): { status: number | null; stdout: string; stderr: string; error: string } => ({
      status: null,
      stdout: '',
      stderr: '',
      error: 'spawnSync /usr/bin/node ETIMEDOUT',
    });
    const run = capture(() => runEdit(options(home, {
      preset: 'researcher',
      mcp: 'on',
      apply: true,
      format: 'json',
      runEngine: silent,
      attempts: 2,
      pauseMs: 0,
    })));
    assert.equal(run.code, 2, 'a pre-write refusal is a usage-level stop, not a crash');
    const report = JSON.parse(run.out) as Record<string, any>;
    assert.equal(report.ok, false);
    assert.equal(report.written, false, 'the answer says plainly that nothing was written');
    assert.equal(report.error.code, 'gate-engine-quiet');
    assert.match(String(report.error.message), /Файл не изменён/u);
    assert.match(String(report.error.message), /повторите применение/u);
    assert.ok(String(report.error.command).includes('--apply'), 'the command a terminal would run');
    assert.ok(Array.isArray(report.error.reasons) && report.error.reasons.length > 0);
    assert.equal(fs.readFileSync(home.patch, 'utf8'), POLICY_PATCH, 'the profile is untouched');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('an apply that lands confirms itself: verified, with a rollback command', () => {
  const home = makeHome();
  try {
    const run = capture(() => runEdit(options(home, {
      preset: 'researcher',
      mcp: 'on',
      apply: true,
      format: 'json',
    })));
    assert.equal(run.code, 0, run.err);
    const report = JSON.parse(run.out) as Record<string, any>;
    assert.equal(report.written, true);
    assert.equal(report.verified, true, 'the post-write check looked at the file');
    assert.equal(report.verification.problems.length, 0);
    assert.match(String(report.rollback), /dsh-control rollback --profile web --to /u);
    assert.notEqual(report.sha256Before, report.sha256After);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('verifyWritten compares the bytes on disk, and says what disagreed', async () => {
  const { verifyWritten } = await import('../src/commands/edit.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-verify-'));
  const patch = path.join(dir, 'cordis.patch.yml');
  try {
    fs.writeFileSync(patch, '- id: a\n  name: x\n', 'utf8');
    const steps = { createdDirs: [], createdFiles: [], removed: [] };
    const good = verifyWritten({
      patchPath: patch,
      expected: '- id: a\n  name: x\n',
      expectedSha: createHash('sha256').update('- id: a\n  name: x\n').digest('hex'),
      steps,
    });
    assert.equal(good.ok, true);
    assert.deepEqual(good.problems, []);

    fs.writeFileSync(patch, '- id: a\n  name: y\n', 'utf8');
    const drifted = verifyWritten({
      patchPath: patch,
      expected: '- id: a\n  name: x\n',
      expectedSha: createHash('sha256').update('- id: a\n  name: x\n').digest('hex'),
      steps: { createdDirs: [], createdFiles: [{ path: path.join(dir, 'missing.md'), content: null }], removed: [{ path: patch, content: [] }] },
    });
    assert.equal(drifted.ok, false);
    assert.match(drifted.problems.join('\n'), /sha256 на диске/u);
    assert.match(drifted.problems.join('\n'), /файл не создан/u);
    assert.match(drifted.problems.join('\n'), /файл не удалён/u);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--i-know without --target-copy writes the live profile: that is the panel path', () => {
  const home = makeHome();
  try {
    const livePatch = path.join(home.home, 'profiles', 'web', 'cordis.patch.yml');
    fs.mkdirSync(path.dirname(livePatch), { recursive: true });
    fs.writeFileSync(livePatch, POLICY_PATCH, 'utf8');
    const before = fs.readFileSync(livePatch, 'utf8');
    const run = capture(() => runEdit(options(home, {
      preset: 'researcher',
      mcp: 'on',
      apply: true,
      targetCopy: null,
      iKnow: true,
      format: 'json',
    })));
    assert.equal(run.code, 0, run.err);
    const report = JSON.parse(run.out) as Record<string, unknown>;
    assert.equal(report['written'], true);
    assert.equal(report['verified'], true);
    assert.notEqual(fs.readFileSync(livePatch, 'utf8'), before, 'the live profile changed');
    assert.ok(String(report['rollback']).includes(String(report['backup'])));
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('without --i-know and without --target-copy nothing is written, and the refusal is machine-readable', () => {
  const home = makeHome();
  try {
    const livePatch = path.join(home.home, 'profiles', 'web', 'cordis.patch.yml');
    fs.mkdirSync(path.dirname(livePatch), { recursive: true });
    fs.writeFileSync(livePatch, POLICY_PATCH, 'utf8');
    const before = fs.readFileSync(livePatch, 'utf8');
    const run = capture(() => runEdit(options(home, {
      preset: 'researcher',
      mcp: 'on',
      apply: true,
      targetCopy: null,
      format: 'json',
    })));
    assert.equal(run.code, 2);
    const report = JSON.parse(run.out) as Record<string, any>;
    assert.equal(report.ok, false);
    assert.equal(report.written, false);
    assert.equal(report.error.code, 'TARGET_COPY_REQUIRED');
    assert.match(String(report.error.message), /--i-know/u, 'the message names the way out');
    assert.equal(fs.readFileSync(livePatch, 'utf8'), before, 'the profile is untouched');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('an apply announces its stages on stderr, in the order they happen', () => {
  const home = makeHome();
  try {
    const livePatch = path.join(home.home, 'profiles', 'web', 'cordis.patch.yml');
    fs.mkdirSync(path.dirname(livePatch), { recursive: true });
    fs.writeFileSync(livePatch, POLICY_PATCH, 'utf8');
    const run = capture(() => runEdit(options(home, {
      preset: 'researcher',
      mcp: 'on',
      apply: true,
      iKnow: true,
      targetCopy: null,
      format: 'json',
    })));
    assert.equal(run.code, 0, run.err);
    const stages = run.err.split('\n').filter((line) => line.startsWith('stage: '));
    assert.ok(stages.includes('stage: writing'), 'the write is announced first');
    assert.ok(stages.some((line) => /^stage: gate-(config|schema) 1\/\d/u.test(line)), 'the gate attempts are named');
    assert.equal(stages[stages.length - 1], 'stage: verify', 'and the read-back closes the sequence');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('an idempotent apply reports that it wrote nothing, and says so in JSON', () => {
  const home = makeHome();
  try {
    const livePatch = path.join(home.home, 'profiles', 'web', 'cordis.patch.yml');
    fs.mkdirSync(path.dirname(livePatch), { recursive: true });
    fs.writeFileSync(livePatch, POLICY_PATCH, 'utf8');
    const before = fs.readFileSync(livePatch, 'utf8');
    // researcher is already masked in the fixture: asking for the same state again
    // changes nothing, so the gate still runs but no file step is committed.
    const run = capture(() => runEdit(options(home, {
      preset: 'researcher',
      mcp: 'off',
      apply: true,
      iKnow: true,
      targetCopy: null,
      format: 'json',
    })));
    assert.equal(run.code, 0, run.err);
    const report = JSON.parse(run.out) as Record<string, unknown>;
    assert.equal(report['changed'], false);
    assert.equal(report['written'], false, 'nothing was written');
    assert.equal(report['verified'], true);
    assert.equal(fs.readFileSync(livePatch, 'utf8'), before, 'the file did not move');
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});
