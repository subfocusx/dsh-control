/**
 * Tests for data-only skill masks (`mask skills`).
 *
 * Unit half: catalogue construction, deny computation, stub rendering, catalogue
 * order and the unknown-`--allow` refusal.
 *
 * CLI half: real subprocess runs against a synthetic profile copy with the fake
 * engine, so the guard, plan/apply split, gate, backup and idempotency are
 * exercised through the same boundary a user hits.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MASK_DESCRIPTION,
  MaskError,
  assertKnownAllow,
  buildCandidateCatalog,
  officeSkillCatalog,
  parseAllowList,
  planMasks,
  readPresetSkillState,
  renderMaskStub,
} from '../src/lib/skill-mask.ts';
import { sha256File } from '../src/lib/write.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const cli = path.join(repo, 'src', 'cli.ts');
const fakeEngine = path.join(repo, 'test-support', 'fake-engine.mjs');

const FIXTURES = path.join(here, 'fixtures');
const POOL_DIR = path.join(FIXTURES, 'skill-pools', 'vendor');
const HOME_SKILL = path.join(FIXTURES, 'skill-pools', 'home', 'home-skill');
const PATCH_TEMPLATE = fs.readFileSync(path.join(FIXTURES, 'patch-mask.yml'), 'utf8');
const OFFICE = ['office', 'office-docx', 'office-pptx', 'office-xlsx'];

/* ------------------------------------------------------------------- units */

test('deny is the catalogue minus the allow-list', () => {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mask-unit-'));
  try {
    const catalog = buildCandidateCatalog({
      poolDirs: [POOL_DIR],
      env: { HOME: profileDir, DSH_HOME: path.join(profileDir, 'dsh') },
      profileDir,
      includeDefaultRoots: true,
      office: { names: [...OFFICE], origin: 'assumed' },
    });
    const names = catalog.candidates.map((candidate) => candidate.name);
    assert.deepEqual(names, ['alpha', 'beta', 'gamma', ...OFFICE].sort((left, right) => left.localeCompare(right)));
    const office = catalog.candidates.find((candidate) => candidate.name === 'office');
    assert.equal(office?.origin, 'assumed');
    assert.deepEqual(office?.sources, ['host-office']);

    const plan = planMasks({
      profile: 'web',
      preset: 'vendor',
      profileDir,
      allow: ['beta'],
      candidates: catalog.candidates,
      roots: catalog.roots,
      currentDirs: [POOL_DIR],
      skillFilesystemRow: 'present',
      officeOrigin: 'assumed',
      env: {},
    });
    assert.deepEqual(plan.deny, ['alpha', 'gamma', ...OFFICE].sort((left, right) => left.localeCompare(right)));
    assert.equal(plan.counts.create, plan.deny.length);
    assert.equal(plan.counts.update, 0);
    assert.equal(plan.counts.remove, 0);
  } finally {
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});

test('the stub directory is always first in customSkillDirs', () => {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mask-order-'));
  try {
    const maskDir = path.join(profileDir, 'skill-masks', 'vendor');
    const otherMask = path.join(profileDir, 'skill-masks', 'other');
    const plan = planMasks({
      profile: 'web',
      preset: 'vendor',
      profileDir,
      allow: ['alpha'],
      candidates: [
        { name: 'alpha', source: 'preset-pool', sources: ['preset-pool'], origin: 'scanned', file: null },
        { name: 'beta', source: 'preset-pool', sources: ['preset-pool'], origin: 'scanned', file: null },
      ],
      roots: [],
      // A stale own mask dir is replaced, another preset's dir is kept after ours.
      currentDirs: ['/pools/vendor', otherMask, maskDir],
      skillFilesystemRow: 'present',
      officeOrigin: 'assumed',
      env: {},
    });
    assert.equal(plan.nextDirs[0], maskDir);
    assert.deepEqual(plan.nextDirs, [maskDir, '/pools/vendor', otherMask]);
    assert.deepEqual(plan.replacedDirs, [maskDir]);
    assert.equal(plan.dirsChanged, true);

    const again = planMasks({
      profile: 'web',
      preset: 'vendor',
      profileDir,
      allow: ['alpha'],
      candidates: [{ name: 'alpha', source: 'preset-pool', sources: ['preset-pool'], origin: 'scanned', file: null }],
      roots: [],
      currentDirs: plan.nextDirs,
      skillFilesystemRow: 'present',
      officeOrigin: 'assumed',
      env: {},
    });
    assert.equal(again.dirsChanged, false);
  } finally {
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});

test('the generated stub hides the skill from model and user', () => {
  const text = renderMaskStub('alpha');
  assert.match(text, /^---\n/);
  assert.match(text, /^name: alpha$/m);
  assert.match(text, new RegExp(`^description: "${MASK_DESCRIPTION}"$`, 'm'));
  assert.match(text, /^disable-model-invocation: true$/m);
  assert.match(text, /^user-invocable: false$/m);
  assert.equal(renderMaskStub('alpha'), text);
  assert.throws(() => renderMaskStub('Not_A_Skill'), (error: unknown) => error instanceof MaskError);
});

test('--allow is parsed, trimmed, de-duplicated and sorted', () => {
  assert.deepEqual(parseAllowList(' beta, alpha ,,alpha '), ['alpha', 'beta']);
  assert.deepEqual(parseAllowList(''), []);
  assert.deepEqual(parseAllowList(null), []);
});

test('an unknown --allow name is a readable error, not a silent no-op', () => {
  const candidates = [
    { name: 'alpha', source: 'preset-pool' as const, sources: ['preset-pool' as const], origin: 'scanned' as const, file: null },
  ];
  assert.throws(
    () => assertKnownAllow(['alpha', 'ghost'], candidates),
    (error: unknown) =>
      error instanceof MaskError &&
      error.code === 'ALLOW_UNKNOWN' &&
      /ghost/.test(error.message) &&
      /каталога-кандидата/.test(error.message),
  );
});

test('office names fall back to the known list and are marked assumed', () => {
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mask-office-'));
  try {
    const office = officeSkillCatalog({ env: { HOME: emptyHome, DSH_HOME: emptyHome }, profile: 'web' });
    assert.equal(office.origin, 'assumed');
    assert.deepEqual(office.names, [...OFFICE]);
    assert.match(String(office.reason), /не найден/);
  } finally {
    fs.rmSync(emptyHome, { recursive: true, force: true });
  }
});

/**
 * A stand-in for `@deepseek-ai/dsh-skill-office` installed under `<root>/node_modules`:
 * a `package.json` and one `assets/<name>/SKILL.md` per skill, as the real package ships.
 */
function installOfficePackage(root: string, names: string[], options: { withAssets?: boolean } = {}): string {
  const pkgRoot = path.join(root, 'node_modules', '@deepseek-ai', 'dsh-skill-office');
  fs.mkdirSync(pkgRoot, { recursive: true });
  fs.writeFileSync(
    path.join(pkgRoot, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-skill-office', version: '0.0.0-fixture' }, null, 2),
    'utf8',
  );
  if (options.withAssets === false) return pkgRoot;
  for (const name of names) {
    const dir = path.join(pkgRoot, 'assets', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: fixture skill\n---\n\nbody\n`, 'utf8');
  }
  return pkgRoot;
}

test('office names are read from the installed package, not from the known list', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mask-office-pkg-'));
  try {
    installOfficePackage(root, [...OFFICE, 'office-pdf']);
    const env = { HOME: root, DSH_HOME: path.join(root, '.dsh') };
    const office = officeSkillCatalog({ env, profile: 'web' });
    assert.equal(office.origin, 'package');
    assert.equal(office.reason, null);
    assert.deepEqual(office.names, ['office', 'office-docx', 'office-pdf', 'office-pptx', 'office-xlsx']);

    const catalog = buildCandidateCatalog({
      poolDirs: [],
      env,
      profileDir: root,
      includeDefaultRoots: false,
      office,
    });
    const names = catalog.candidates.map((candidate) => candidate.name);
    assert.ok(names.includes('office-pdf'));
    assert.equal(catalog.candidates.find((candidate) => candidate.name === 'office-pdf')?.origin, 'scanned');
    // A package set that differs from the known list is used as-is and stated.
    assert.ok(catalog.notes.some((note) => note.includes('другой набор office-скиллов')));
    assert.ok(catalog.notes.some((note) => note.includes('office-pdf')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a package with the known skill set resolves as package, with no mismatch warning', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mask-office-same-'));
  try {
    installOfficePackage(root, [...OFFICE]);
    const env = { HOME: root, DSH_HOME: path.join(root, '.dsh') };
    const office = officeSkillCatalog({ env, profile: 'web' });
    assert.equal(office.origin, 'package');
    assert.deepEqual(office.names, [...OFFICE]);
    const catalog = buildCandidateCatalog({
      poolDirs: [],
      env,
      profileDir: root,
      includeDefaultRoots: false,
      office,
    });
    assert.ok(!catalog.notes.some((note) => note.includes('другой набор office-скиллов')));
    assert.equal(catalog.candidates.filter((candidate) => candidate.source === 'host-office').length, 4);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a package without assets/ falls back to the known list and says why', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mask-office-noassets-'));
  try {
    installOfficePackage(root, [], { withAssets: false });
    const office = officeSkillCatalog({ env: { HOME: root, DSH_HOME: path.join(root, '.dsh') }, profile: 'web' });
    assert.equal(office.origin, 'assumed');
    assert.deepEqual(office.names, [...OFFICE]);
    assert.match(String(office.reason), /assets/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an installed engine (DSH_INSTALL_DIR) is searched for the office package', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mask-office-install-'));
  try {
    // The package sits beside the installed engine, exactly like a real install.
    const install = path.join(root, 'node_modules', '@deepseek-ai', 'dsh');
    installOfficePackage(root, [...OFFICE]);
    fs.mkdirSync(install, { recursive: true });
    fs.writeFileSync(path.join(install, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh' }), 'utf8');
    const office = officeSkillCatalog({
      env: { HOME: path.join(root, 'empty-home'), DSH_HOME: path.join(root, 'empty-home'), DSH_INSTALL_DIR: install },
      profile: 'web',
    });
    assert.equal(office.origin, 'package');
    assert.deepEqual(office.names, [...OFFICE]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/* --------------------------------------------------------------------- CLI */

type Home = {
  root: string;
  copyDir: string;
  patch: string;
  env: Record<string, string>;
};

function makeHome(options: { marker?: string } = {}): Home {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mask-cli-'));
  const liveDir = path.join(root, 'profiles', 'web');
  fs.mkdirSync(path.join(liveDir, 'node_modules'), { recursive: true });
  fs.writeFileSync(
    path.join(liveDir, 'package.json'),
    JSON.stringify({ name: 'dsh-profile-web', dsh: { profile: { bundles: [] } } }, null, 2),
    'utf8',
  );
  const patchText =
    PATCH_TEMPLATE.replaceAll('{{POOL_DIR}}', POOL_DIR) +
    (options.marker === undefined ? '' : `\n# ${options.marker}\n`);
  fs.writeFileSync(path.join(liveDir, 'cordis.patch.yml'), patchText, 'utf8');

  // Default-root candidate: <DSH_HOME>/skills/home-skill.
  fs.cpSync(HOME_SKILL, path.join(root, 'skills', 'home-skill'), { recursive: true });

  const copyDir = path.join(root, 'copy');
  fs.cpSync(liveDir, copyDir, { recursive: true });

  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  env.HOME = root;
  env.DSH_HOME = root;
  env.DSH_CONTROL_ENGINE = fakeEngine;
  return { root, copyDir, patch: path.join(copyDir, 'cordis.patch.yml'), env };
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

function maskArgs(home: Home, extra: string[]): string[] {
  return ['mask', 'skills', '--profile', 'web', '--target-copy', home.copyDir, '--format', 'json', ...extra];
}

function readJson(text: string): Record<string, unknown> {
  return JSON.parse(text) as Record<string, unknown>;
}

function stubDir(home: Home, preset: string, name: string): string {
  return path.join(home.copyDir, 'skill-masks', preset, name);
}

test('apply writes stubs, puts the mask dir first and takes a backup', () => {
  const home = makeHome();
  const before = sha256File(home.patch);
  try {
    const result = run(home, maskArgs(home, ['--preset', 'vendor', '--allow', 'alpha,beta', '--apply']));
    assert.equal(result.status, 0, result.stderr);
    const report = readJson(result.stdout);
    assert.equal(report['applied'], true);
    assert.equal(report['patchChanged'], true);
    assert.deepEqual(report['gate'], { dumpConfig: 'ok', dumpConfigSchema: 'ok', treeRows: 3 });

    const stubs = report['stubs'] as { created: string[]; updated: string[]; removed: string[] };
    assert.deepEqual(stubs.created, ['gamma', 'home-skill', ...OFFICE].sort((left, right) => left.localeCompare(right)));
    assert.equal(stubs.updated.length, 0);
    assert.equal(stubs.removed.length, 0);
    assert.equal(report['changedFiles'], stubs.created.length);

    for (const name of stubs.created) {
      const file = path.join(stubDir(home, 'vendor', name), 'SKILL.md');
      assert.equal(fs.readFileSync(file, 'utf8'), renderMaskStub(name));
    }

    const dirs = report['customSkillDirs'] as { before: string[]; after: string[]; changed: boolean };
    assert.deepEqual(dirs.before, [POOL_DIR]);
    assert.deepEqual(dirs.after, [path.join(home.copyDir, 'skill-masks', 'vendor'), POOL_DIR]);
    assert.equal(dirs.changed, true);
    assert.match(fs.readFileSync(home.patch, 'utf8'), /- ".*\/skill-masks\/vendor"/);

    const backup = report['backup'] as string;
    assert.equal(sha256File(backup), before);
    assert.equal(report['sha256Before'], before);
    assert.equal(report['sha256After'], sha256File(home.patch));
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a repeated apply changes no file and takes no new backup', () => {
  const home = makeHome();
  try {
    assert.equal(run(home, maskArgs(home, ['--preset', 'vendor', '--allow', 'alpha,beta', '--apply'])).status, 0);
    const afterFirst = sha256File(home.patch);
    const backupsAfterFirst = fs.readdirSync(path.join(home.copyDir, 'backups')).length;

    const second = run(home, maskArgs(home, ['--preset', 'vendor', '--allow', 'alpha,beta', '--apply']));
    assert.equal(second.status, 0, second.stderr);
    const report = readJson(second.stdout);
    assert.equal(report['applied'], false);
    assert.equal(report['patchChanged'], false);
    assert.equal(report['changedFiles'], 0);
    assert.equal(report['backup'], null);
    assert.equal(report['sha256Before'], afterFirst);
    assert.equal(report['sha256After'], afterFirst);
    assert.equal(sha256File(home.patch), afterFirst);
    assert.equal(fs.readdirSync(path.join(home.copyDir, 'backups')).length, backupsAfterFirst);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a stale stub is deleted when a name becomes allowed', () => {
  const home = makeHome();
  try {
    const first = run(home, maskArgs(home, ['--preset', 'vendor', '--allow', 'alpha', '--apply']));
    assert.equal(first.status, 0, first.stderr);
    assert.ok(fs.existsSync(path.join(stubDir(home, 'vendor', 'beta'), 'SKILL.md')));

    const second = run(home, maskArgs(home, ['--preset', 'vendor', '--allow', 'alpha,beta', '--apply']));
    assert.equal(second.status, 0, second.stderr);
    const report = readJson(second.stdout);
    const stubs = report['stubs'] as { created: string[]; updated: string[]; removed: string[] };
    assert.deepEqual(stubs.removed, ['beta']);
    assert.deepEqual(stubs.created, []);
    assert.equal(fs.existsSync(stubDir(home, 'vendor', 'beta')), false);
    assert.ok(fs.existsSync(path.join(stubDir(home, 'vendor', 'gamma'), 'SKILL.md')));
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('an unknown --allow name fails with exit 2 and writes nothing', () => {
  const home = makeHome();
  const before = sha256File(home.patch);
  try {
    const result = run(home, maskArgs(home, ['--preset', 'vendor', '--allow', 'alpha,ghost', '--apply']));
    assert.equal(result.status, 2);
    assert.match(result.stderr, /ghost/);
    assert.match(result.stderr, /каталога-кандидата/);
    assert.equal(sha256File(home.patch), before);
    assert.equal(fs.existsSync(path.join(home.copyDir, 'skill-masks')), false);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('--allow-none hides everything and an empty --allow refuses without it', () => {
  const home = makeHome();
  try {
    const refused = run(home, maskArgs(home, ['--preset', 'vendor', '--allow', '', '--apply']));
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /--allow-none/);
    assert.equal(fs.existsSync(path.join(home.copyDir, 'skill-masks')), false);

    const result = run(home, maskArgs(home, ['--preset', 'vendor', '--allow-none', '--apply']));
    assert.equal(result.status, 0, result.stderr);
    const report = readJson(result.stdout);
    assert.deepEqual(report['allow'], []);
    const deny = report['deny'] as string[];
    assert.deepEqual(deny, ['alpha', 'beta', 'gamma', 'home-skill', ...OFFICE].sort((left, right) => left.localeCompare(right)));
    assert.equal((report['stubs'] as { created: string[] }).created.length, deny.length);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a preset without a skill-filesystem row gets the row created', () => {
  const home = makeHome();
  try {
    // `bare` mounts no pool, so the default root name is the allowed candidate.
    const result = run(home, maskArgs(home, ['--preset', 'bare', '--allow', 'home-skill', '--apply']));
    assert.equal(result.status, 0, result.stderr);
    const report = readJson(result.stdout);
    const dirs = report['customSkillDirs'] as { before: string[] | null; after: string[] };
    assert.equal(dirs.before, null);
    assert.deepEqual(dirs.after, [path.join(home.copyDir, 'skill-masks', 'bare')]);
    assert.equal((report['notes'] as string[]).some((note) => /нет строки skill-filesystem/.test(note)), true);

    const patch = fs.readFileSync(home.patch, 'utf8');
    assert.match(patch, /id: skill-filesystem/);
    const state = readPresetSkillState(patch, 'bare');
    assert.equal(state.hasRow, true);
    assert.deepEqual(state.dirs, [path.join(home.copyDir, 'skill-masks', 'bare')]);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('a failing gate refuses the run and leaves the copy untouched', () => {
  const home = makeHome({ marker: 'GATE_BROKEN' });
  const before = sha256File(home.patch);
  try {
    const result = run(home, maskArgs(home, ['--preset', 'vendor', '--allow', 'alpha', '--apply']));
    assert.equal(result.status, 2);
    assert.match(result.stderr, /гейт валидации не пройден/);
    assert.match(result.stderr, /GATE_BROKEN|dump-config/);
    assert.equal(sha256File(home.patch), before);
    assert.equal(fs.existsSync(path.join(home.copyDir, 'skill-masks')), false);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});

test('broken YAML in the patch refuses the run before anything is written', () => {
  const home = makeHome();
  const before = sha256File(home.patch);
  try {
    fs.writeFileSync(home.patch, '- id: [unclosed\n', 'utf8');
    const brokenSha = sha256File(home.patch);
    const result = run(home, maskArgs(home, ['--preset', 'vendor', '--allow', 'alpha', '--apply']));
    assert.equal(result.status, 2);
    assert.match(result.stderr, /ошибка разбора YAML/);
    assert.equal(sha256File(home.patch), brokenSha);
    assert.equal(fs.existsSync(path.join(home.copyDir, 'skill-masks')), false);
    assert.notEqual(brokenSha, before);
  } finally {
    fs.rmSync(home.root, { recursive: true, force: true });
  }
});
