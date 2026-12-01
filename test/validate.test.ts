import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { PATCH_FILENAME } from '../src/lib/paths.ts';
import { validatePatch } from '../src/lib/validate.ts';
import type { EngineRun } from '../src/lib/compose.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = fs.readFileSync(path.join(here, 'fixtures', 'cordis.patch.web.yml'), 'utf8');

function makeProfileDir(patchText: string): { root: string; profileDir: string; env: Record<string, string> } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-validate-'));
  const profileDir = path.join(root, 'profiles', 'web');
  fs.mkdirSync(path.join(profileDir, 'node_modules'), { recursive: true });
  fs.writeFileSync(
    path.join(profileDir, 'package.json'),
    JSON.stringify({ name: 'dsh-profile-web', dsh: { profile: { bundles: [] } } }, null, 2),
    'utf8',
  );
  fs.writeFileSync(path.join(profileDir, PATCH_FILENAME), patchText, 'utf8');
  return { root, profileDir, env: { DSH_HOME: root, HOME: root } };
}

type Call = { mode: 'dump' | 'schema'; patch: string };

/** Engine stub: reads the patch from the mirror and answers both dumps. */
function makeRunner(options: {
  onDump?: (patch: string) => { status: number; stdout: string; stderr: string } | null;
  onSchema?: (patch: string) => { status: number; stdout: string; stderr: string } | null;
  baselineSchemaErrors?: number;
}): { run: EngineRun; calls: Call[] } {
  const calls: Call[] = [];
  const run: EngineRun = ({ args, cwd }) => {
    const mode = args.includes('--dump-config-schema') ? 'schema' : 'dump';
    const patch = fs.readFileSync(path.join(cwd, 'profiles', 'web', PATCH_FILENAME), 'utf8');
    calls.push({ mode, patch });
    if (mode === 'dump') {
      const custom = options.onDump?.(patch);
      if (custom !== undefined && custom !== null) return { ...custom, error: undefined };
      const tree = [
        { id: 'agent-preset-registry', name: 'x', config: { default: 'chief' } },
        { id: 'preset-chief', name: '@deepseek-ai/dsh-agent-preset', config: { id: 'chief', order: 0, plugins: [] } },
      ];
      return { status: 0, stdout: `${JSON.stringify(tree)}\n`, stderr: '' };
    }
    const custom = options.onSchema?.(patch);
    if (custom !== undefined && custom !== null) return { ...custom, error: undefined };
    const diagnostics = Array.from({ length: options.baselineSchemaErrors ?? 0 }, () => ({
      level: 'error',
      message: 'pre-existing schema noise',
    }));
    if (patch.includes('GATE_SCHEMA_FAIL')) {
      diagnostics.push({ level: 'error', path: '/9', message: 'new schema regression' });
    }
    return {
      status: 0,
      stdout: JSON.stringify({ 'x-cordis': { complete: true, diagnostics } }),
      stderr: '',
    };
  };
  return { run, calls };
}

test('a clean candidate passes the gate and reports the composed row count', () => {
  const dir = makeProfileDir(FIXTURE);
  const engine = makeRunner({});
  try {
    const result = validatePatch({
      profile: 'web',
      profileDir: dir.profileDir,
      patchText: `${FIXTURE}\n# candidate\n`,
      env: dir.env,
      enginePath: '/fake/engine.js',
      runEngine: engine.run,
    });
    assert.equal(result.ok, true);
    assert.deepEqual({ ...result.gate, treeRows: result.gate.treeRows }, {
      dumpConfig: 'ok',
      dumpConfigSchema: 'ok',
      treeRows: 2,
    });
    assert.equal(result.treeBefore?.length, 2);
    assert.equal(result.treeAfter?.length, 2);
    assert.deepEqual(result.errors, []);
    assert.equal(engine.calls.length, 4);
  } finally {
    fs.rmSync(dir.root, { recursive: true, force: true });
  }
});

test('a failing --dump-config closes the gate with the full engine output', () => {
  const dir = makeProfileDir(FIXTURE);
  const engine = makeRunner({
    onDump: (patch) =>
      patch.includes('GATE_BROKEN')
        ? { status: 1, stdout: '', stderr: 'fake-engine: cannot compose\nsecond line of the error' }
        : null,
  });
  try {
    const result = validatePatch({
      profile: 'web',
      profileDir: dir.profileDir,
      patchText: `${FIXTURE}\n# GATE_BROKEN\n`,
      env: dir.env,
      enginePath: '/fake/engine.js',
      runEngine: engine.run,
    });
    assert.equal(result.ok, false);
    assert.equal(result.gate.dumpConfig, 'fail');
    assert.ok(result.errors.some((line) => line.includes('не удалось разобрать') || line.includes('завершился с кодом 1')));
    assert.ok(result.errors.some((line) => line.includes('cannot compose')));
  } finally {
    fs.rmSync(dir.root, { recursive: true, force: true });
  }
});

test('unparsable dump stdout is a gate failure', () => {
  const dir = makeProfileDir(FIXTURE);
  const engine = makeRunner({ onDump: () => ({ status: 0, stdout: 'a: [\n', stderr: '' }) });
  try {
    const result = validatePatch({
      profile: 'web',
      profileDir: dir.profileDir,
      patchText: FIXTURE,
      env: dir.env,
      enginePath: '/fake/engine.js',
      runEngine: engine.run,
    });
    // Candidate equals the current patch, so one run serves both sides.
    assert.equal(result.ok, false);
    assert.equal(result.gate.dumpConfig, 'fail');
  } finally {
    fs.rmSync(dir.root, { recursive: true, force: true });
  }
});

test('a new schema error fails the gate, pre-existing ones do not', () => {
  const dir = makeProfileDir(FIXTURE);
  const baseline = makeRunner({ baselineSchemaErrors: 3 });
  const regression = makeRunner({ baselineSchemaErrors: 3 });
  try {
    const clean = validatePatch({
      profile: 'web',
      profileDir: dir.profileDir,
      patchText: `${FIXTURE}\n# candidate\n`,
      env: dir.env,
      enginePath: '/fake/engine.js',
      runEngine: baseline.run,
    });
    assert.equal(clean.ok, true);
    assert.equal(clean.baseline.schemaErrors, 3);
    assert.equal(clean.newSchemaErrors.length, 0);

    const failed = validatePatch({
      profile: 'web',
      profileDir: dir.profileDir,
      patchText: `${FIXTURE}\n# GATE_SCHEMA_FAIL\n`,
      env: dir.env,
      enginePath: '/fake/engine.js',
      runEngine: regression.run,
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.gate.dumpConfigSchema, 'fail');
    assert.equal(failed.newSchemaErrors.length, 1);
    assert.match(failed.newSchemaErrors[0]?.message ?? '', /new schema regression/);
  } finally {
    fs.rmSync(dir.root, { recursive: true, force: true });
  }
});

test('a wrong field type is rejected locally, before the engine runs', () => {
  const dir = makeProfileDir(FIXTURE);
  const engine = makeRunner({});
  const broken = FIXTURE.replace('        order: 10', '        order: "не число"');
  try {
    const result = validatePatch({
      profile: 'web',
      profileDir: dir.profileDir,
      patchText: broken,
      env: dir.env,
      enginePath: '/fake/engine.js',
      runEngine: engine.run,
    });
    assert.equal(result.ok, false);
    assert.equal(result.gate.dumpConfig, 'fail');
    assert.equal(result.gate.dumpConfigSchema, 'fail');
    assert.ok(result.errors.some((line) => line.includes('локальная проверка типов') && line.includes('order')));
    assert.equal(engine.calls.length, 0);
  } finally {
    fs.rmSync(dir.root, { recursive: true, force: true });
  }
});

test('without an engine the gate fails instead of pretending to validate', () => {
  const dir = makeProfileDir(FIXTURE);
  try {
    const result = validatePatch({
      profile: 'web',
      profileDir: dir.profileDir,
      patchText: FIXTURE,
      env: dir.env,
      enginePath: null,
    });
    assert.equal(result.ok, false);
    assert.equal(result.gate.dumpConfig, 'fail');
    assert.match(result.errors.join('\n'), /движок DSH не найден/);
  } finally {
    fs.rmSync(dir.root, { recursive: true, force: true });
  }
});

test('an identical candidate reuses the baseline runs', () => {
  const dir = makeProfileDir(FIXTURE);
  const engine = makeRunner({});
  try {
    const result = validatePatch({
      profile: 'web',
      profileDir: dir.profileDir,
      patchText: FIXTURE,
      env: dir.env,
      enginePath: '/fake/engine.js',
      runEngine: engine.run,
    });
    assert.equal(result.ok, true);
    assert.equal(engine.calls.length, 2);
    assert.ok(result.diagnostics.some((line) => line.includes('совпадает с текущим')));
  } finally {
    fs.rmSync(dir.root, { recursive: true, force: true });
  }
});

/* ------------------------------------------------- transient engine failures */

/** An engine that fails the first `failures` schema calls, then works. */
function makeFlakyRunner(failures: number, mode: 'timeout' | 'race'): { run: EngineRun; calls: Call[] } {
  const base = makeRunner({});
  let seen = 0;
  const run: EngineRun = (request) => {
    const isSchema = request.args.includes('--dump-config-schema');
    if (isSchema && seen < failures) {
      seen += 1;
      base.calls.push({ mode: 'schema', patch: '' });
      if (mode === 'timeout') {
        return { status: null, stdout: '', stderr: '', error: 'spawnSync /usr/bin/node ETIMEDOUT' };
      }
      return {
        status: 1,
        stdout: '',
        stderr: 'dsh: error: [/215] unrecognized Loader tree carrier; use cordis:group',
        error: undefined,
      };
    }
    return base.run(request);
  };
  return { run, calls: base.calls };
}

test('a silent engine is retried instead of failing the gate', () => {
  const dir = makeProfileDir(FIXTURE);
  const engine = makeFlakyRunner(2, 'timeout');
  try {
    const result = validatePatch({
      profile: 'web',
      profileDir: dir.profileDir,
      patchText: `${FIXTURE}\n# candidate\n`,
      env: dir.env,
      enginePath: '/fake/engine.js',
      runEngine: engine.run,
      attempts: 3,
      pauseMs: 0,
    });
    assert.equal(result.ok, true, 'the third attempt passed');
    const schema = result.engineCalls.filter((call) => call.label === 'schema');
    assert.equal(schema[0]?.attempts, 3, 'one schema call took three attempts');
    assert.equal(result.exhausted, false);
  } finally {
    fs.rmSync(dir.root, { recursive: true, force: true });
  }
});

test('a loader race is retried too, and a real schema error is not', () => {
  const dir = makeProfileDir(FIXTURE);
  const racing = makeFlakyRunner(1, 'race');
  try {
    const result = validatePatch({
      profile: 'web',
      profileDir: dir.profileDir,
      patchText: `${FIXTURE}\n# candidate\n`,
      env: dir.env,
      enginePath: '/fake/engine.js',
      runEngine: racing.run,
      attempts: 3,
      pauseMs: 0,
    });
    assert.equal(result.ok, true, 'the race went away on the second attempt');

    // A broken candidate is never retried: waiting does not fix a schema error.
    const broken = makeRunner({});
    const rejected = validatePatch({
      profile: 'web',
      profileDir: dir.profileDir,
      patchText: `${FIXTURE}\n# GATE_SCHEMA_FAIL\n`,
      env: dir.env,
      enginePath: '/fake/engine.js',
      runEngine: broken.run,
      attempts: 3,
      pauseMs: 0,
    });
    assert.equal(rejected.ok, false);
    const schemaCalls = rejected.engineCalls.filter((call) => call.label === 'schema');
    assert.deepEqual(schemaCalls.map((call) => call.attempts), [1, 1], 'one attempt each, no retries');
    assert.match(rejected.errors.join('\n'), /новая ошибка схемы/u);
  } finally {
    fs.rmSync(dir.root, { recursive: true, force: true });
  }
});

test('an engine that never answers ends with a clear reason and no write', () => {
  const dir = makeProfileDir(FIXTURE);
  const silent: EngineRun = () => ({ status: null, stdout: '', stderr: '', error: 'spawnSync /usr/bin/node ETIMEDOUT' });
  try {
    const result = validatePatch({
      profile: 'web',
      profileDir: dir.profileDir,
      patchText: `${FIXTURE}\n# candidate\n`,
      env: dir.env,
      enginePath: '/fake/engine.js',
      runEngine: silent,
      attempts: 2,
      pauseMs: 0,
    });
    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /движок не ответил за отведённое время/u);
    assert.match(result.errors.join('\n'), /повторите применение/u);
    assert.ok(result.engineCalls.every((call) => call.transient !== null), 'every call is marked transient');
  } finally {
    fs.rmSync(dir.root, { recursive: true, force: true });
  }
});
