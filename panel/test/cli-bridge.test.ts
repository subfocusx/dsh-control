/**
 * The panel's only data path, tested against a fake CLI.
 *
 * Every case runs a real `spawn` of a throwaway script, so the bridge's argv
 * array, its timeout and its stream handling are exercised, not mocked away.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  ALLOWED_COMMANDS,
  buildInvocation,
  resolveCliPath,
  runCheckQuery,
  runCli,
} from '../src/cli-bridge.ts';

function tempCli(source: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-bridge-'));
  const file = path.join(dir, 'cli.ts');
  fs.writeFileSync(file, source, 'utf8');
  return file;
}

function jsonReport(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    profile: 'web',
    generatedAt: '2026-11-30T18:00:00.000Z',
    source: 'composed',
    presets: [],
    meta: { readOnly: true, ledger: null, notes: [] },
    ...extra,
  });
}

test('a successful run returns the parsed report and keeps stderr', async () => {
  const cli = tempCli(
    `process.stderr.write('note: readOnly=true\\n');\nprocess.stdout.write(${JSON.stringify(jsonReport())} + '\\n');\n`,
  );
  const result = await runCheckQuery({}, { env: { ...process.env, DSH_CONTROL_CLI: cli } });
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.deepEqual((result.report as { profile: string }).profile, 'web');
  assert.match(result.stderr, /readOnly=true/);
  assert.match(result.invocation.command, / check --format json/);
});

test('a non-zero exit is an error carrying the code, the stderr and the command', async () => {
  const cli = tempCli(`process.stderr.write('error: пресет "ghost" не найден\\n');\nprocess.exit(2);\n`);
  const result = await runCli({ command: 'check' }, { env: { ...process.env, DSH_CONTROL_CLI: cli } });
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.equal(result.error.code, 'cli-exit');
  assert.equal(result.error.exitCode, 2);
  assert.match(result.error.stderr ?? '', /ghost/);
  assert.match(result.error.command ?? '', /check --format json/);
});

test('an unparsable answer is invalid-json, not an empty success', async () => {
  const cli = tempCli(`process.stdout.write('not json at all');\n`);
  const result = await runCli({ command: 'check' }, { env: { ...process.env, DSH_CONTROL_CLI: cli } });
  assert.ok(!result.ok);
  assert.equal(result.error.code, 'invalid-json');
});

test('a timeout kills the run and reports it as a timeout', async () => {
  const cli = tempCli(`setTimeout(function () { process.stdout.write('late'); }, 5000);\n`);
  const started = Date.now();
  const result = await runCli(
    { command: 'check' },
    { env: { ...process.env, DSH_CONTROL_CLI: cli }, timeoutMs: 250 },
  );
  assert.ok(!result.ok);
  assert.equal(result.error.code, 'timeout');
  assert.ok(Date.now() - started < 4000, 'the timeout must not wait for the child');
});

test('write commands are refused before any process starts', async () => {
  const cli = tempCli(`process.stdout.write('should never run');\n`);
  for (const command of ['apply', 'plan', 'rollback', 'mask', 'diff']) {
    const result = await runCli({ command }, { env: { ...process.env, DSH_CONTROL_CLI: cli } });
    assert.ok(!result.ok);
    assert.equal(result.error.code, 'command-not-allowed');
  }
  assert.deepEqual([...ALLOWED_COMMANDS], ['check']);
});

test('a missing CLI is an explicit error, not an empty overview', async () => {
  const env = { ...process.env, DSH_CONTROL_CLI: '/nonexistent/cli.ts' };
  const located = resolveCliPath({ env, packageDir: '/nonexistent/panel' });
  assert.equal(located.ok, false);
  assert.ok(!located.ok);
  assert.equal(located.error.code, 'cli-not-found');
  assert.match(located.error.message, /DSH_CONTROL_CLI/);

  const result = await runCheckQuery({}, { env, packageDir: '/nonexistent/panel' });
  assert.ok(!result.ok);
  assert.equal(result.error.code, 'cli-not-found');
});

test('the invocation passes preset, ledger and profile as separate argv entries', () => {
  const cli = tempCli('process.exit(0);\n');
  const built = buildInvocation(
    { command: 'check', preset: 'chief', ledger: '/tmp/l.json', profile: 'web' },
    { env: { ...process.env, DSH_CONTROL_CLI: cli } },
  );
  assert.ok(built.ok);
  assert.deepEqual(built.invocation.argv, [
    'check',
    '--format',
    'json',
    '--preset',
    'chief',
    '--ledger',
    '/tmp/l.json',
    '--profile',
    'web',
  ]);
  assert.equal(built.invocation.cli, cli);
});

test('the default CLI path is the repository sibling of the panel package', () => {
  const located = resolveCliPath({ env: { ...process.env, DSH_CONTROL_CLI: '' } });
  assert.ok(located.ok);
  assert.equal(path.basename(located.cli), 'cli.ts');
  assert.equal(path.basename(path.dirname(located.cli)), 'src');
});
