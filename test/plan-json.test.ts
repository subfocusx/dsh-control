/**
 * The machine-readable plan: `--format json` on the three handles.
 *
 * The panel is not a second writer and not a second planner: it draws the
 * document tested here. So the contract is pinned explicitly —
 *
 *   - `readOnly: true`, because a plan writes nothing (`false` appears only in the
 *     `--apply` answer);
 *   - `idempotent: true` with an empty `diff` when a repeat changes nothing;
 *   - `wouldWrite` lists what appears on disk plus how many patch lines move;
 *   - `warnings` and `notes` are separate lists, because the page colours them
 *     differently;
 *   - `target.action` names the action, so the page can say what it is planning.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { runMcpSet } from '../src/commands/mcp.ts';
import { runSkillsCatalog, runSkillsGrant, runSkillsRevoke } from '../src/commands/skills.ts';
import { PATCH_FILENAME } from '../src/lib/paths.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const FIXTURE = fs.readFileSync(path.join(here, 'fixtures', 'cordis.patch.web.yml'), 'utf8');
const fakeEngine = path.join(repo, 'test-support', 'fake-engine.mjs');

type Plan = {
  command: string;
  readOnly: boolean;
  profile: string;
  patchPath: string;
  live: boolean;
  target: Record<string, unknown>;
  changes: { kind: string; summary: string }[];
  diff: string | null;
  notes: string[];
  warnings: string[];
  ops: unknown[];
  wouldWrite: { files: string[]; dirs: string[]; patchLines: number; added: number; removed: number };
  idempotent: boolean;
  sha256Before: string | null;
  sha256After: string | null;
};

type World = { root: string; profile: string; patch: string; skills: string; env: NodeJS.ProcessEnv };

function makeWorld(): World {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-planjson-'));
  const profile = path.join(root, 'profile');
  const skills = path.join(root, 'skills');
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(path.join(skills, 'alpha-skill'), { recursive: true });
  fs.writeFileSync(
    path.join(skills, 'alpha-skill', 'SKILL.md'),
    ['---', 'name: alpha-skill', 'description: "fixture"', '---', '', 'Body.', ''].join('\n'),
    'utf8',
  );
  const text = `${FIXTURE.trimEnd()}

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
  fs.writeFileSync(path.join(profile, PATCH_FILENAME), text, 'utf8');
  fs.writeFileSync(
    path.join(profile, 'package.json'),
    JSON.stringify({ name: 'dsh-profile-web', dsh: { profile: { bundles: [] } } }, null, 2),
    'utf8',
  );
  return {
    root,
    profile,
    patch: path.join(profile, PATCH_FILENAME),
    skills,
    env: { ...process.env, DSH_HOME: path.join(root, 'home'), DSH_CONTROL_ENGINE: fakeEngine },
  };
}

/** Run one command and return its parsed stdout, with stderr for diagnostics. */
function runJson(run: () => number): { code: number; plan: Plan; err: string } {
  const out: string[] = [];
  const err: string[] = [];
  const outWrite = process.stdout.write.bind(process.stdout);
  const errWrite = process.stderr.write.bind(process.stderr);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (process.stdout as any).write = (chunk: string) => {
    out.push(String(chunk));
    return true;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (process.stderr as any).write = (chunk: string) => {
    err.push(String(chunk));
    return true;
  };
  let code = 0;
  try {
    code = run();
  } finally {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (process.stdout as any).write = outWrite;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (process.stderr as any).write = errWrite;
  }
  const text = out.join('');
  return { code, plan: JSON.parse(text) as Plan, err: err.join('') };
}

const KEYS = [
  'command',
  'readOnly',
  'profile',
  'patchPath',
  'live',
  'target',
  'changes',
  'diff',
  'notes',
  'warnings',
  'ops',
  'wouldWrite',
  'idempotent',
  'sha256Before',
  'sha256After',
];

test('a plan is a document with the same keys for every handle', () => {
  const world = makeWorld();
  try {
    const cases: { run: () => number; command: string; action: string }[] = [
      {
        run: () =>
          runMcpSet({
            profile: 'web',
            preset: 'chief',
            state: 'hidden',
            targetCopy: world.profile,
            format: 'json',
            env: world.env,
          }),
        command: 'mcp set',
        action: 'mcp-hidden',
      },
      {
        run: () =>
          runSkillsCatalog({
            profile: 'web',
            preset: 'coder',
            add: [world.skills],
            remove: [],
            targetCopy: world.profile,
            format: 'json',
            env: world.env,
          }),
        command: 'skills catalog',
        action: 'skill-catalog',
      },
      {
        run: () =>
          runSkillsGrant({
            profile: 'web',
            preset: 'coder',
            skill: 'alpha-skill',
            from: world.skills,
            targetCopy: world.profile,
            format: 'json',
            env: world.env,
          }),
        command: 'skills grant',
        action: 'skill-grant',
      },
      {
        run: () =>
          runSkillsRevoke({
            profile: 'web',
            preset: 'coder',
            skill: 'alpha-skill',
            targetCopy: world.profile,
            format: 'json',
            env: world.env,
          }),
        command: 'skills revoke',
        action: 'skill-revoke',
      },
    ];
    for (const { run, command, action } of cases) {
      const { code, plan, err } = runJson(run);
      assert.equal(code, 0, `${command}: ${err}`);
      assert.deepEqual(Object.keys(plan).sort(), [...KEYS].sort(), `${command} keys`);
      assert.equal(plan.command, command);
      assert.equal(plan.readOnly, true, 'a plan writes nothing');
      assert.equal(plan.target['action'], action);
      assert.equal(plan.idempotent, false);
      assert.equal(typeof plan.diff, 'string');
      assert.ok(Array.isArray(plan.changes) && plan.changes.length > 0);
      assert.ok(Array.isArray(plan.notes) && Array.isArray(plan.warnings));
      assert.ok(Array.isArray(plan.ops));
    }
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('a plan reads the live profile without --target-copy and still writes nothing', () => {
  const world = makeWorld();
  try {
    // The engine and the CLI both resolve a profile through `$DSH_HOME`; pointing
    // it at our fixture is what makes it the "live" profile of this world.
    const liveDir = path.join(world.env.DSH_HOME as string, 'profiles');
    fs.mkdirSync(liveDir, { recursive: true });
    fs.symlinkSync(world.profile, path.join(liveDir, 'web'), 'dir');
    const before = fs.readFileSync(world.patch, 'utf8');
    const { code, plan, err } = runJson(() =>
      runMcpSet({
        profile: 'web',
        preset: 'chief',
        state: 'hidden',
        targetCopy: null,
        format: 'json',
        env: world.env,
      }),
    );
    assert.equal(code, 0, err);
    assert.equal(fs.realpathSync(plan.patchPath), fs.realpathSync(world.patch), 'it read our fixture profile');
    assert.equal(plan.live, true, 'the plan says it looked at the live profile');
    assert.equal(plan.readOnly, true);
    assert.equal(fs.readFileSync(world.patch, 'utf8'), before, 'the plan wrote nothing');
    assert.equal(fs.existsSync(path.join(world.profile, 'backups')), false, 'and made no backup');
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('wouldWrite counts the patch lines and names the files a grant would create', () => {
  const world = makeWorld();
  try {
    const mcp = runJson(() =>
      runMcpSet({
        profile: 'web',
        preset: 'chief',
        state: 'hidden',
        targetCopy: world.profile,
        format: 'json',
        env: world.env,
      }),
    ).plan;
    assert.deepEqual(mcp.wouldWrite, { files: [], dirs: [], patchLines: 3, added: 3, removed: 0 });
    assert.equal(mcp.diff?.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++')).length, 3);

    const grant = runJson(() =>
      runSkillsGrant({
        profile: 'web',
        preset: 'coder',
        skill: 'alpha-skill',
        from: world.skills,
        targetCopy: world.profile,
        format: 'json',
        env: world.env,
      }),
    ).plan;
    assert.equal(grant.wouldWrite.files.length, 1);
    assert.match(grant.wouldWrite.files[0] ?? '', /alpha-skill\/SKILL\.md$/);
    assert.ok(grant.wouldWrite.dirs.some((dir) => dir.endsWith('alpha-skill')), 'the copied directory is listed');
    assert.equal(fs.existsSync(grant.wouldWrite.files[0] ?? ''), false, 'nothing exists yet: this is a plan');

    const revoke = runJson(() =>
      runSkillsRevoke({
        profile: 'web',
        preset: 'coder',
        skill: 'alpha-skill',
        targetCopy: world.profile,
        format: 'json',
        env: world.env,
      }),
    ).plan;
    assert.equal(revoke.wouldWrite.files.length, 1);
    assert.match(revoke.wouldWrite.files[0] ?? '', /skill-masks\/coder\/alpha-skill\/SKILL\.md$/);
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('a repeat plan is idempotent with an empty diff and nothing to write', () => {
  const world = makeWorld();
  try {
    const text = fs
      .readFileSync(world.patch, 'utf8')
      .replace('      tester:\n        deny:\n          - $mcp\n', '      tester:\n        deny:\n          - $mcp\n')
      .replace('      coder:\n        deny:\n          - $mcp', '      coder:\n        deny:\n          - $mcp');
    // chief has no policy: hide it, then plan the same thing again on the result.
    const first = runJson(() =>
      runMcpSet({ profile: 'web', preset: 'chief', state: 'hidden', targetCopy: world.profile, format: 'json', env: world.env }),
    ).plan;
    assert.equal(first.idempotent, false);
    const alreadyHidden = `${text.trimEnd()}\n      chief:\n        deny:\n          - $mcp\n`;
    fs.writeFileSync(world.patch, alreadyHidden.replace(/\n      coder:\n        deny:\n          - \$mcp\n      chief:/u, '\n      coder:\n        deny:\n          - $mcp\n      chief:'), 'utf8');
    const second = runJson(() =>
      runMcpSet({ profile: 'web', preset: 'chief', state: 'hidden', targetCopy: world.profile, format: 'json', env: world.env }),
    ).plan;
    assert.equal(second.idempotent, true);
    assert.equal(second.diff, null);
    assert.deepEqual(second.changes, []);
    assert.deepEqual(second.wouldWrite, { files: [], dirs: [], patchLines: 0, added: 0, removed: 0 });
    assert.ok(second.ops.length > 0, 'the operation still runs; it reports unchanged');
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('warnings carry what the reader must weigh, notes carry the rest', () => {
  const world = makeWorld();
  try {
    const plan = runJson(() =>
      runSkillsRevoke({
        profile: 'web',
        preset: 'coder',
        skill: 'alpha-skill',
        targetCopy: world.profile,
        format: 'json',
        env: world.env,
      }),
    ).plan;
    assert.match(plan.warnings.join('\n'), /каталог масок .* добавляется первым/);
    assert.equal(plan.notes.some((note) => note.includes('добавляется первым')), false, 'that line is a warning');
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('the apply answer keeps readOnly:false, so the plan flag never lies about writing', () => {
  const world = makeWorld();
  try {
    const { code, plan, err } = runJson(() =>
      runMcpSet({
        profile: 'web',
        preset: 'chief',
        state: 'hidden',
        targetCopy: world.profile,
        apply: true,
        format: 'json',
        env: world.env,
      }),
    );
    assert.equal(code, 0, err);
    assert.equal(plan.readOnly, false, 'an applied run is not read-only');
    assert.equal((plan as unknown as { meta: { readOnly: boolean } }).meta.readOnly, false);
    assert.equal((plan as unknown as { applied: boolean }).applied, true);
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});
