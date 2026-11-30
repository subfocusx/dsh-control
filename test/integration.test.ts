/**
 * Integration test against the real, live DSH installation.
 *
 * Skipped when the engine is not installed or the `web` profile is absent, so a
 * clean checkout without a DSH install stays green. It only reads: composition
 * runs on a temporary mirror and the profile patch is hashed before and after.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { composeProfile, resolveEnginePath } from '../src/lib/compose.ts';
import { buildPresetReports } from '../src/lib/presets.ts';
import { resolveProfileDir, resolveProfilePatchPath } from '../src/lib/paths.ts';
import { sha256File } from '../src/commands/check.ts';

const engine = resolveEnginePath(process.env);
const profileDir = resolveProfileDir('web', process.env);
const available = engine !== null && fs.existsSync(profileDir);

test('the live web profile composes with the engine and reports five role presets', { skip: !available ? 'DSH engine or web profile unavailable' : false }, () => {
  const patchPath = resolveProfilePatchPath('web', process.env);
  const before = sha256File(patchPath);

  const composition = composeProfile({ profile: 'web' });
  assert.equal(composition.source, 'composed');
  assert.equal(composition.engine, engine);
  assert.ok(composition.tree.length > 50, `tree looks too small: ${String(composition.tree.length)}`);

  const { presets, missing } = buildPresetReports(composition.tree, {
    managedPresetIds: composition.managedPresetIds,
    env: process.env,
    profile: 'web',
    enginePath: composition.engine,
  });

  assert.deepEqual(
    presets.map((preset) => preset.id),
    ['researcher', 'coder', 'analyst', 'tester', 'chief'],
  );
  assert.deepEqual(missing, []);

  for (const preset of presets) {
    assert.equal(preset.tools.count, null);
    assert.equal(preset.enforcement.tools, 'declared');
    assert.equal(preset.enforcement.skills, 'visible');
    assert.ok(preset.model !== null, `${preset.id}: model must resolve`);
  }

  const researcher = presets.find((preset) => preset.id === 'researcher');
  assert.ok(researcher !== undefined);
  assert.deepEqual(researcher.skills.assigned, ['quick-research', 'universal-analysis']);
  assert.equal(researcher.skills.hostProvided.length, 4);
  assert.ok(researcher.skills.hostProvided.every((name) => name.startsWith('office')));
  assert.deepEqual(researcher.tools.fsFlags, { read: true, write: false, edit: false });

  // Read-only proof: the profile patch is byte-identical after the run.
  assert.equal(sha256File(patchPath), before);
});
