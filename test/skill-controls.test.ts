/**
 * `skills catalog|grant|revoke|undo` on a throwaway profile and skill trees.
 *
 * Everything here lives in `os.tmpdir()`: a copy of the profile patch with a
 * skill-filesystem row, a mask directory, a pool and a couple of real skill
 * directories. The tests pin the three properties the handles promise:
 *
 *   - plan then apply, with the gate in between and the backup behind;
 *   - idempotency: a repeat changes neither the patch nor the disk;
 *   - undo: created files and directories disappear and the patch returns
 *     byte for byte.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  runSkillsCatalog,
  runSkillsGrant,
  runSkillsRevoke,
  runSkillsUndo,
} from '../src/commands/skills.ts';
import { isInside, planSkillCatalog, planSkillGrant, planSkillRevoke, writableRoots } from '../src/lib/skill-controls.ts';
import { readPresetSkillState } from '../src/lib/skill-mask.ts';
import { writeManifest } from '../src/lib/undo.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const fakeEngine = path.join(repo, 'test-support', 'fake-engine.mjs');

const SKILL_BODY = (name: string): string =>
  ['---', `name: ${name}`, `description: "fixture ${name}"`, '---', '', `Body of ${name}.`, ''].join('\n');

type World = {
  root: string;
  copy: string;
  patch: string;
  maskDir: string;
  pool: string;
  skills: string;
  env: NodeJS.ProcessEnv;
};

/** A profile copy with a skill-filesystem row, a mask dir, a pool and two sources. */
function makeWorld(): World {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-skills-'));
  const copy = path.join(root, 'copy');
  const maskDir = path.join(copy, 'skill-masks', 'coder');
  const pool = path.join(copy, 'skill-pools', 'coder');
  const skills = path.join(root, 'sources');

  fs.mkdirSync(maskDir, { recursive: true });
  fs.mkdirSync(pool, { recursive: true });
  fs.mkdirSync(path.join(skills, 'alpha-skill'), { recursive: true });
  fs.writeFileSync(path.join(skills, 'alpha-skill', 'SKILL.md'), SKILL_BODY('alpha-skill'), 'utf8');
  fs.mkdirSync(path.join(skills, 'catalogue', 'beta-skill'), { recursive: true });
  fs.writeFileSync(path.join(skills, 'catalogue', 'beta-skill', 'SKILL.md'), SKILL_BODY('beta-skill'), 'utf8');
  fs.mkdirSync(path.join(root, 'empty'), { recursive: true });

  const patchText = `- id: agent-preset-coder
  name: '@deepseek-ai/dsh-agent-preset'
  config:
    id: coder
    plugins:
      - id: tool-fs
        name: '@deepseek-ai/dsh-skill-filesystem'
        config:
          includeDefaultRoots: false
          customSkillDirs:
            - ${maskDir}
            - ${pool}
`;
  fs.writeFileSync(path.join(copy, 'cordis.patch.yml'), patchText, 'utf8');
  fs.writeFileSync(
    path.join(copy, 'package.json'),
    JSON.stringify({ name: 'dsh-profile-web', dsh: { profile: { bundles: [] } } }, null, 2),
    'utf8',
  );

  return {
    root,
    copy,
    patch: path.join(copy, 'cordis.patch.yml'),
    maskDir,
    pool,
    skills,
    env: { ...process.env, DSH_HOME: path.join(root, 'home'), DSH_CONTROL_ENGINE: fakeEngine },
  };
}

function capture(run: () => number): { code: number; out: string; err: string } {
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
  try {
    return { code: run(), out: out.join(''), err: err.join('') };
  } finally {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (process.stdout as any).write = outWrite;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (process.stderr as any).write = errWrite;
  }
}

function allFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        out.push(`${full}/`);
        walk(full);
      } else {
        out.push(full);
      }
    }
  };
  walk(dir);
  return out.sort();
}

/* ------------------------------------------------------------------ catalog */

test('catalog appends a directory, keeps the mask first and is idempotent', () => {
  const world = makeWorld();
  try {
    const before = fs.readFileSync(world.patch, 'utf8');
    const plan = capture(() =>
      runSkillsCatalog({
        profile: 'web',
        preset: 'coder',
        add: [path.join(world.skills, 'catalogue')],
        remove: [],
        targetCopy: world.copy,
        env: world.env,
      }),
    );
    assert.equal(plan.code, 0, plan.err);
    assert.match(plan.out, /dirs after\s+\[.*catalogue"\]/);
    assert.equal(fs.readFileSync(world.patch, 'utf8'), before, 'plan writes nothing');

    const apply = capture(() =>
      runSkillsCatalog({
        profile: 'web',
        preset: 'coder',
        add: [path.join(world.skills, 'catalogue')],
        remove: [],
        targetCopy: world.copy,
        apply: true,
        env: world.env,
      }),
    );
    assert.equal(apply.code, 0, apply.err);
    assert.match(apply.out, /applied\s+yes/);
    const dirs = readPresetSkillState(fs.readFileSync(world.patch, 'utf8'), 'coder').dirs ?? [];
    assert.deepEqual(dirs, [world.maskDir, world.pool, path.join(world.skills, 'catalogue')]);
    assert.equal(dirs[0], world.maskDir, 'the mask directory is still first');

    const after = fs.readFileSync(world.patch, 'utf8');
    const repeat = capture(() =>
      runSkillsCatalog({
        profile: 'web',
        preset: 'coder',
        add: [path.join(world.skills, 'catalogue')],
        remove: [],
        targetCopy: world.copy,
        apply: true,
        env: world.env,
      }),
    );
    assert.equal(repeat.code, 0, repeat.err);
    assert.match(repeat.out, /applied\s+no \(идемпотентный повтор\)/);
    assert.equal(fs.readFileSync(world.patch, 'utf8'), after);
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('catalog refuses a missing dir, a dir without skills, the last dir and the mask', () => {
  const world = makeWorld();
  try {
    const base = { profile: 'web', preset: 'coder', targetCopy: world.copy, env: world.env, remove: [] as string[] };
    const missing = capture(() => runSkillsCatalog({ ...base, add: [path.join(world.root, 'nope')] }));
    assert.equal(missing.code, 2);
    assert.match(missing.err, /каталога нет/);

    const empty = capture(() => runSkillsCatalog({ ...base, add: [path.join(world.root, 'empty')] }));
    assert.equal(empty.code, 2);
    assert.match(empty.err, /нет ни одного SKILL\.md/);

    const mask = capture(() => runSkillsCatalog({ ...base, add: [world.maskDir] }));
    assert.equal(mask.code, 2);
    assert.match(mask.err, /каталог масок нельзя добавлять/);

    const lastTwo = capture(() =>
      runSkillsCatalog({ ...base, add: [], remove: [world.maskDir, world.pool] }),
    );
    assert.equal(lastTwo.code, 2);
    assert.match(lastTwo.err, /каталог масок .* удалять нельзя|последний каталог/);

    // Only the mask remains: allowed, the preset still has a directory.
    const poolRemoved = capture(() => runSkillsCatalog({ ...base, add: [], remove: [world.pool] }));
    assert.equal(poolRemoved.code, 0, poolRemoved.err);
    assert.match(poolRemoved.out, /dirs after\s+\[".*skill-masks\/coder"\]/);
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('catalog refuses to empty the list entirely', () => {
  const world = makeWorld();
  try {
    const single = fs
      .readFileSync(world.patch, 'utf8')
      .replace(`            - ${world.maskDir}\n            - ${world.pool}`, `            - ${world.pool}`);
    fs.writeFileSync(world.patch, single, 'utf8');
    const run = capture(() =>
      runSkillsCatalog({
        profile: 'web',
        preset: 'coder',
        add: [],
        remove: [world.pool],
        targetCopy: world.copy,
        env: world.env,
      }),
    );
    assert.equal(run.code, 2);
    assert.match(run.err, /последний каталог скиллов/);
    assert.equal(fs.readFileSync(world.patch, 'utf8'), single, 'nothing was written');
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('the planner refuses to rewrite a list that carries !!js', () => {
  const world = makeWorld();
  try {
    const text = fs
      .readFileSync(world.patch, 'utf8')
      .replace(`            - ${world.pool}`, `            - !!js process.env.POOL`);
    fs.writeFileSync(world.patch, text, 'utf8');
    assert.throws(
      () =>
        planSkillCatalog({
          patchText: text,
          preset: 'coder',
          profileDir: world.copy,
          env: world.env,
          add: [path.join(world.skills, 'catalogue')],
          remove: [],
        }),
      /содержит !!js/,
    );
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('a mask directory that is not first stops the catalog edit', () => {
  const world = makeWorld();
  try {
    const text = fs
      .readFileSync(world.patch, 'utf8')
      .replace(
        `            - ${world.maskDir}\n            - ${world.pool}`,
        `            - ${world.pool}\n            - ${world.maskDir}`,
      );
    assert.throws(
      () =>
        planSkillCatalog({
          patchText: text,
          preset: 'coder',
          profileDir: world.copy,
          env: world.env,
          add: [path.join(world.skills, 'catalogue')],
          remove: [],
        }),
      /не первый в customSkillDirs/,
    );
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------ grant/revoke */

test('grant copies one skill into the pool and a repeat is a no-op', () => {
  const world = makeWorld();
  try {
    const plan = capture(() =>
      runSkillsGrant({
        profile: 'web',
        preset: 'coder',
        skill: 'alpha-skill',
        from: world.skills,
        targetCopy: world.copy,
        env: world.env,
      }),
    );
    assert.equal(plan.code, 0, plan.err);
    assert.match(plan.out, /source        .*alpha-skill/);
    assert.match(plan.out, /target        .*skill-pools\/coder\/alpha-skill/);
    assert.equal(fs.existsSync(path.join(world.pool, 'alpha-skill')), false, 'plan copies nothing');

    const apply = capture(() =>
      runSkillsGrant({
        profile: 'web',
        preset: 'coder',
        skill: 'alpha-skill',
        from: world.skills,
        targetCopy: world.copy,
        apply: true,
        env: world.env,
      }),
    );
    assert.equal(apply.code, 0, apply.err);
    assert.match(apply.out, /applied\s+yes/);
    assert.equal(
      fs.readFileSync(path.join(world.pool, 'alpha-skill', 'SKILL.md'), 'utf8'),
      SKILL_BODY('alpha-skill'),
    );

    const repeat = capture(() =>
      runSkillsGrant({
        profile: 'web',
        preset: 'coder',
        skill: 'alpha-skill',
        from: world.skills,
        targetCopy: world.copy,
        apply: true,
        env: world.env,
      }),
    );
    assert.equal(repeat.code, 0, repeat.err);
    assert.match(repeat.out, /applied\s+no \(идемпотентный повтор\)/);
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('link mode creates a symlink instead of a copy', () => {
  const world = makeWorld();
  try {
    const run = capture(() =>
      runSkillsGrant({
        profile: 'web',
        preset: 'coder',
        skill: 'alpha-skill',
        from: world.skills,
        mode: 'link',
        targetCopy: world.copy,
        apply: true,
        env: world.env,
      }),
    );
    assert.equal(run.code, 0, run.err);
    const target = path.join(world.pool, 'alpha-skill');
    assert.equal(fs.lstatSync(target).isSymbolicLink(), true);
    assert.equal(fs.readlinkSync(target), path.join(world.skills, 'alpha-skill'));
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('revoke masks one skill, keeps sources and is idempotent', () => {
  const world = makeWorld();
  try {
    const apply = capture(() =>
      runSkillsRevoke({
        profile: 'web',
        preset: 'coder',
        skill: 'alpha-skill',
        targetCopy: world.copy,
        apply: true,
        env: world.env,
      }),
    );
    assert.equal(apply.code, 0, apply.err);
    const stub = path.join(world.maskDir, 'alpha-skill', 'SKILL.md');
    assert.match(fs.readFileSync(stub, 'utf8'), /disable-model-invocation: true/);
    assert.match(fs.readFileSync(stub, 'utf8'), /user-invocable: false/);
    assert.equal(fs.existsSync(path.join(world.skills, 'alpha-skill', 'SKILL.md')), true, 'sources untouched');

    const repeat = capture(() =>
      runSkillsRevoke({
        profile: 'web',
        preset: 'coder',
        skill: 'alpha-skill',
        targetCopy: world.copy,
        apply: true,
        env: world.env,
      }),
    );
    assert.equal(repeat.code, 0, repeat.err);
    assert.match(repeat.out, /applied\s+no \(идемпотентный повтор\)/);
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('grant lifts an existing mask and undo brings the stub back', () => {
  const world = makeWorld();
  try {
    capture(() =>
      runSkillsRevoke({
        profile: 'web',
        preset: 'coder',
        skill: 'alpha-skill',
        targetCopy: world.copy,
        apply: true,
        env: world.env,
      }),
    );
    const stub = path.join(world.maskDir, 'alpha-skill', 'SKILL.md');
    assert.equal(fs.existsSync(stub), true);

    const before = fs.readFileSync(world.patch, 'utf8');
    const grant = capture(() =>
      runSkillsGrant({
        profile: 'web',
        preset: 'coder',
        skill: 'alpha-skill',
        from: world.skills,
        targetCopy: world.copy,
        apply: true,
        env: world.env,
      }),
    );
    assert.equal(grant.code, 0, grant.err);
    assert.match(grant.out, /removed\s+1: .*skill-masks\/coder\/alpha-skill/);
    assert.equal(fs.existsSync(stub), false, 'the stub is gone');

    const undo = capture(() =>
      runSkillsUndo({ profile: 'web', targetCopy: world.copy, env: world.env }),
    );
    assert.equal(undo.code, 0, undo.err);
    assert.match(undo.out, /restored\s+2/);
    assert.equal(fs.existsSync(stub), true, 'the stub is back');
    assert.match(fs.readFileSync(stub, 'utf8'), /disable-model-invocation: true/);
    assert.equal(fs.readFileSync(world.patch, 'utf8'), before, 'the patch is back byte for byte');
    assert.equal(fs.existsSync(path.join(world.pool, 'alpha-skill')), false, 'the copy is gone');
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('grant refuses an unknown skill and an unknown preset', () => {
  const world = makeWorld();
  try {
    const unknownSkill = capture(() =>
      runSkillsGrant({
        profile: 'web',
        preset: 'coder',
        skill: 'no-such-skill',
        targetCopy: world.copy,
        env: world.env,
      }),
    );
    assert.equal(unknownSkill.code, 2);
    assert.match(unknownSkill.err, /не найден; просмотрены/);

    const unknownPreset = capture(() =>
      runSkillsGrant({
        profile: 'web',
        preset: 'ghost',
        skill: 'alpha-skill',
        targetCopy: world.copy,
        env: world.env,
      }),
    );
    assert.equal(unknownPreset.code, 2);
    assert.match(unknownPreset.err, /не найден в профильном патче/);
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

/* --------------------------------------------------------------------- undo */

test('undo walks the history one manifest at a time and restores the patch', () => {
  const world = makeWorld();
  try {
    const pristine = fs.readFileSync(world.patch, 'utf8');
    capture(() =>
      runSkillsCatalog({
        profile: 'web',
        preset: 'coder',
        add: [path.join(world.skills, 'catalogue')],
        remove: [],
        targetCopy: world.copy,
        apply: true,
        env: world.env,
      }),
    );
    capture(() =>
      runSkillsGrant({
        profile: 'web',
        preset: 'coder',
        skill: 'alpha-skill',
        from: world.skills,
        targetCopy: world.copy,
        apply: true,
        env: world.env,
      }),
    );
    assert.equal(fs.existsSync(path.join(world.pool, 'alpha-skill', 'SKILL.md')), true);

    const first = capture(() => runSkillsUndo({ profile: 'web', targetCopy: world.copy, env: world.env }));
    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /identical\s+yes/);
    assert.equal(fs.existsSync(path.join(world.pool, 'alpha-skill')), false, 'the granted copy is removed');

    const second = capture(() => runSkillsUndo({ profile: 'web', targetCopy: world.copy, env: world.env }));
    assert.equal(second.code, 0, second.err);
    assert.equal(fs.readFileSync(world.patch, 'utf8'), pristine, 'pristine again');

    const third = capture(() => runSkillsUndo({ profile: 'web', targetCopy: world.copy, env: world.env }));
    assert.equal(third.code, 2);
    assert.match(third.err, /манифестов отката нет/);
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('undo refuses a manifest that points outside the recorded roots', () => {
  const world = makeWorld();
  try {
    const outside = path.join(world.root, 'outside.txt');
    fs.writeFileSync(outside, 'do not delete me', 'utf8');
    writeManifest(world.copy, {
      command: 'skills grant',
      profile: 'web',
      createdAt: new Date().toISOString(),
      roots: [world.copy],
      patch: null,
      createdDirs: [],
      createdFiles: [{ path: outside, content: null }],
      removed: [],
    });
    const run = capture(() => runSkillsUndo({ profile: 'web', targetCopy: world.copy, env: world.env }));
    assert.equal(run.code, 2);
    assert.match(run.err, /вне разрешённых корней/);
    assert.equal(fs.existsSync(outside), true);
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

/* ---------------------------------------------------------------- planning */

test('writable roots include the shared pools only for the live profile', () => {
  const env = { ...process.env, DSH_HOME: '/tmp/dsh-home' };
  const copy = writableRoots({ profileDir: '/tmp/copy', env, live: false });
  const live = writableRoots({ profileDir: '/tmp/live/web', env, live: true });
  assert.deepEqual(copy, ['/tmp/copy']);
  assert.equal(live.includes('/tmp/dsh-home/skill-pools'), true);
  assert.equal(isInside('/tmp/copy', '/tmp/copy/skill-pools/coder'), true);
  assert.equal(isInside('/tmp/copy', '/tmp/other/skill-pools/coder'), false);
});

test('a copy never plans a write into the live pool or the live mask directory', () => {
  const world = makeWorld();
  try {
    const foreign = fs
      .readFileSync(world.patch, 'utf8')
      .replace(`            - ${world.pool}`, '            - /home/nobody/.dsh/skill-pools/coder');
    const plan = planSkillGrant({
      patchText: foreign,
      preset: 'coder',
      skill: 'alpha-skill',
      profileDir: world.copy,
      env: { ...process.env, DSH_HOME: '/tmp/dsh-home' },
      mode: 'copy',
      from: world.skills,
      live: false,
    });
    assert.equal(isInside(world.copy, plan.target), true, `target stays inside the copy: ${plan.target}`);
    assert.match(plan.warnings.join('\n'), /вне цели правки/);
    assert.equal(
      plan.nextDirs.some((dir) => dir.startsWith('/home/nobody')),
      false,
      'the foreign pool entry is replaced, not kept',
    );
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('revoke puts a foreign mask entry inside the edited profile', () => {
  const world = makeWorld();
  try {
    const text = fs
      .readFileSync(world.patch, 'utf8')
      .replace(`            - ${world.maskDir}`, '            - /home/nobody/.dsh/profiles/web/skill-masks/coder');
    const plan = planSkillRevoke({
      patchText: text,
      preset: 'coder',
      skill: 'alpha-skill',
      profileDir: world.copy,
      env: world.env,
    });
    assert.equal(plan.stubPath, path.join(world.maskDir, 'alpha-skill', 'SKILL.md'));
    assert.equal(plan.nextDirs[0], world.maskDir);
    assert.match(plan.warnings.join('\n'), /указывает на другой профиль/);
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('add is refused when the catalogue has no SKILL.md at all', () => {
  const world = makeWorld();
  try {
    fs.mkdirSync(path.join(world.root, 'shallow', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(world.root, 'shallow', 'readme.md'), 'no skills here', 'utf8');
    const run = capture(() =>
      runSkillsCatalog({
        profile: 'web',
        preset: 'coder',
        add: [path.join(world.root, 'shallow')],
        remove: [],
        targetCopy: world.copy,
        env: world.env,
      }),
    );
    assert.equal(run.code, 2);
    assert.match(run.err, /нет ни одного SKILL\.md/);
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});

test('allFiles sees what grant created, so the undo checks are real', () => {
  const world = makeWorld();
  try {
    assert.deepEqual(allFiles(path.join(world.pool, 'nothing')), []);
    capture(() =>
      runSkillsGrant({
        profile: 'web',
        preset: 'coder',
        skill: 'alpha-skill',
        from: world.skills,
        targetCopy: world.copy,
        apply: true,
        env: world.env,
      }),
    );
    assert.deepEqual(allFiles(path.join(world.pool, 'alpha-skill')), [
      path.join(world.pool, 'alpha-skill', 'SKILL.md'),
    ]);
  } finally {
    fs.rmSync(world.root, { recursive: true, force: true });
  }
});
