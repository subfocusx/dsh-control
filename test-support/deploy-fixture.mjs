#!/usr/bin/env node
/**
 * Synthetic DSH profile for the deployment tests.
 *
 * Creates a temp `$DSH_HOME` with one profile (`web`), five presets
 * (researcher/coder/analyst/tester/chief), a skill pool per preset and a
 * `cordis.patch.yml` in the same shape as the live one. The pools contain
 * exactly the allow-list names of the deployment, so a test can tell a mask that
 * keeps everything from one that hides a skill.
 *
 * Nothing here reads or writes the live `~/.dsh`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(here, '..');
export const FAKE_ENGINE = path.join(REPO, 'test-support', 'fake-engine.mjs');

/** Presets of the fixture, in order. */
export const PRESETS = ['researcher', 'coder', 'analyst', 'tester', 'chief'];

/** Pool content of each preset: equal to the deployment allow-list. */
export const POOLS = {
  researcher: ['quick-research', 'universal-analysis'],
  coder: ['systematic-debugging', 'stitch-mcp', 'frontend-backend-link-check', 'frontend-design', 'plan-mod'],
  analyst: ['universal-analysis', 'marketing-agentic-search-optimizer', 'google-ads-audit'],
  tester: ['systematic-debugging', 'universal-testing', 'frontend-backend-link-check', 'responsive-visual-qa'],
  chief: ['quick-research', 'dispatching-parallel-agents', 'plan-mod'],
};

export const PLUGIN_PACKAGE = 'dsh-tool-visibility';

function writeSkill(dir, name) {
  const skillDir = path.join(dir, name);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: synthetic fixture skill\n---\n\nBody of ${name}.\n`,
    'utf8',
  );
}

/** Synthetic profile patch with the five presets and one skill-filesystem row each. */
export function patchText(root) {
  const lines = [
    '# СИНТЕТИЧЕСКИЙ профильный патч для тестов деплоя.',
    '- id: agent-preset-registry',
    '  config:',
    '    default: chief',
    '    selectedDefault: chief',
    '',
  ];
  let order = 10;
  for (const preset of PRESETS) {
    lines.push(
      '- insert:',
      `    - id: preset-${preset}`,
      "      name: '@deepseek-ai/dsh-agent-preset'",
      '      config:',
      `        id: ${preset}`,
      `        name: ${preset}`,
      `        order: ${String(order)}`,
      '        plugins:',
      '          - id: skill-filesystem',
      "            name: '@deepseek-ai/dsh-skill-filesystem'",
      '            config:',
      '              includeDefaultRoots: false',
      '              customSkillDirs:',
      `                - ${path.join(root, 'skill-pools', preset)}`,
      '          - id: tool-fs',
      "            name: '@deepseek-ai/dsh-tool-fs'",
      '            config:',
      '              read: true',
      '',
    );
    order += 1;
  }
  return lines.join('\n');
}

/** Snapshot of every file under a directory (relative path → sha256), sorted. */
export function snapshotTree(root) {
  const out = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[path.relative(root, full)] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(root);
  return out;
}

/**
 * Build the fixture.
 * @param {{installPlugin?: boolean, extraPool?: boolean, patchSuffix?: string}} options
 */
export function makeDeployFixture(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deploy-fixture-'));
  const profileDir = path.join(root, 'profiles', 'web');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });

  for (const [preset, names] of Object.entries(POOLS)) {
    const pool = path.join(root, 'skill-pools', preset);
    for (const name of names) writeSkill(pool, name);
    if (options.extraPool === true) writeSkill(pool, 'added-later-skill');
  }

  const manifest = {
    name: 'dsh-profile-web',
    private: true,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
    dependencies: {},
  };
  fs.mkdirSync(path.join(profileDir, 'node_modules'), { recursive: true });
  if (options.installPlugin === true) {
    manifest.dependencies[PLUGIN_PACKAGE] = `link:${path.join(REPO, 'plugin')}`;
    manifest.dsh.profile.bundles.push(PLUGIN_PACKAGE);
    const pluginDir = path.join(profileDir, 'node_modules', PLUGIN_PACKAGE);
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'package.json'), JSON.stringify({ name: PLUGIN_PACKAGE }), 'utf8');
  }
  fs.writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(
    path.join(profileDir, 'cordis.patch.yml'),
    `${patchText(root)}${options.patchSuffix ?? ''}`,
    'utf8',
  );

  // The copy is a full `$DSH_HOME` mirror: `dsh plugin --profile web` can only
  // install into `<root>/profiles/<profile>`, so the shape is part of the test.
  const copyRoot = path.join(root, 'copy');
  const copyDir = path.join(copyRoot, 'profiles', 'web');
  fs.mkdirSync(path.dirname(copyDir), { recursive: true });
  fs.cpSync(profileDir, copyDir, { recursive: true });

  const env = {};
  for (const [key, value] of Object.entries(process.env)) if (typeof value === 'string') env[key] = value;
  env.HOME = root;
  env.DSH_HOME = root;
  env.TMPDIR = path.join(root, 'tmp');
  env.DSH_CONTROL_ENGINE = FAKE_ENGINE;

  return {
    root,
    profileDir,
    copyRoot,
    copyDir,
    patch: path.join(profileDir, 'cordis.patch.yml'),
    copyPatch: path.join(copyDir, 'cordis.patch.yml'),
    tmpDir: path.join(root, 'tmp'),
    env,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}
