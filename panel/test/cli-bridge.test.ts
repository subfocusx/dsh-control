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
  PLAN_ACTIONS,
  WRITE_FLAGS,
  buildEditInvocation,
  buildInvocation,
  buildPlanInvocation,
  refuseWriteAttempt,
  resolveCliPath,
  runCheckQuery,
  runCli,
  runEditQuery,
  runPlanQuery,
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

/* ------------------------------------------------------------------ plans */

test('a plan request becomes a plan-only argv, never a write', () => {
  const cli = tempCli('process.stdout.write("{}");\n');
  const env = { ...process.env, DSH_CONTROL_CLI: cli };
  const cases: { request: { preset: string; action: string; value: string }; tail: string[] }[] = [
    { request: { preset: 'chief', action: 'mcp-hidden', value: '' }, tail: ['mcp', 'set', '--preset', 'chief', '--state', 'hidden'] },
    { request: { preset: 'chief', action: 'mcp-available', value: '' }, tail: ['mcp', 'set', '--preset', 'chief', '--state', 'available'] },
    {
      request: { preset: 'coder', action: 'skill-catalog', value: '/tmp/skills' },
      tail: ['skills', 'catalog', '--preset', 'coder', '--add', '/tmp/skills'],
    },
    {
      request: { preset: 'coder', action: 'skill-grant', value: 'alpha-skill' },
      tail: ['skills', 'grant', '--preset', 'coder', '--skill', 'alpha-skill'],
    },
    {
      request: { preset: 'coder', action: 'skill-revoke', value: 'alpha-skill' },
      tail: ['skills', 'revoke', '--preset', 'coder', '--skill', 'alpha-skill'],
    },
  ];
  for (const { request, tail } of cases) {
    const built = buildPlanInvocation(request, { env });
    assert.equal(built.ok, true, JSON.stringify(request));
    assert.ok(built.ok);
    assert.deepEqual(built.invocation.argv, [...tail, '--format', 'json']);
    assert.equal(built.invocation.argv.includes('--apply'), false, 'a plan never applies');
  }
});

test('a plan request carrying a write flag is refused before any process starts', async () => {
  let spawned = 0;
  const spawnFn = (() => {
    spawned += 1;
    throw new Error('must not spawn');
  }) as unknown as typeof import('node:child_process').spawn;
  const cli = tempCli('process.stdout.write("{}");\n');
  const env = { ...process.env, DSH_CONTROL_CLI: cli };

  for (const flag of ['--apply', '--i-know', '--force', '--write', '--commit', '--yes']) {
    for (const field of ['value', 'preset', 'action'] as const) {
      const request = { preset: 'chief', action: 'mcp-hidden', value: '' };
      (request as Record<string, string>)[field] = flag;
      const built = buildPlanInvocation(request, { env });
      assert.equal(built.ok, false, `${field}=${flag} must be refused`);
      assert.ok(!built.ok);
      assert.equal(built.error.code, 'write-forbidden');
      assert.match(built.error.message, /write-флаг/);

      const result = await runPlanQuery(request, { env, spawnFn, timeoutMs: 200 });
      assert.equal(result.ok, false);
      assert.ok(!result.ok);
      assert.equal(result.error.code, 'write-forbidden');
    }
  }
  assert.equal(spawned, 0, 'a refusal never spawns the CLI');
});

test('a value that is a flag is caught even inside a skill name', () => {
  const refused = refuseWriteAttempt({ preset: 'coder', action: 'skill-grant', value: 'my-skill --apply' });
  assert.notEqual(refused, null);
  assert.equal(refused?.code, 'write-forbidden');
  assert.match(refused?.message ?? '', /"value"/);
  assert.equal(refuseWriteAttempt({ preset: 'coder', action: 'skill-grant', value: 'my-skill' }), null);
});

test('unknown actions, bad presets and empty values are refused with their own codes', () => {
  const cli = tempCli('process.stdout.write("{}");\n');
  const env = { ...process.env, DSH_CONTROL_CLI: cli };

  const action = buildPlanInvocation({ preset: 'chief', action: 'mcp-write', value: '' }, { env });
  assert.ok(!action.ok);
  assert.equal(action.error.code, 'action-not-allowed');
  assert.match(action.error.message, /mcp-hidden/);

  const preset = buildPlanInvocation({ preset: 'chief; rm -rf /', action: 'mcp-hidden', value: '' }, { env });
  assert.ok(!preset.ok);
  assert.equal(preset.error.code, 'bad-preset');

  const empty = buildPlanInvocation({ preset: 'coder', action: 'skill-grant', value: '  ' }, { env });
  assert.ok(!empty.ok);
  assert.equal(empty.error.code, 'value-required');

  const catalog = buildPlanInvocation({ preset: 'coder', action: 'skill-catalog', value: '' }, { env });
  assert.ok(!catalog.ok);
  assert.equal(catalog.error.code, 'value-required');
  assert.match(catalog.error.message, /каталога/);
});

test('a plan run returns the plan document and keeps the CLI stderr', async () => {
  const cli = tempCli(
    [
      "process.stderr.write('note: readOnly=true\\n');",
      'process.stdout.write(JSON.stringify({ command: "mcp set", readOnly: true, idempotent: false, diff: "--- a", wouldWrite: { files: [], dirs: [], patchLines: 1 } }));',
    ].join('\n'),
  );
  const result = await runPlanQuery(
    { preset: 'chief', action: 'mcp-hidden', value: '' },
    { env: { ...process.env, DSH_CONTROL_CLI: cli }, timeoutMs: 5000 },
  );
  assert.ok(result.ok);
  assert.equal((result.report as { readOnly: boolean }).readOnly, true);
  assert.match(result.stderr, /readOnly=true/);
  assert.match(result.invocation.command, /mcp set --preset chief --state hidden --format json/);
});

test('a plan that fails in the CLI reports cli-exit with its stderr', async () => {
  const cli = tempCli(`process.stderr.write('error: пресет "ghost" не найден\\n');\nprocess.exit(2);\n`);
  const result = await runPlanQuery(
    { preset: 'ghost', action: 'mcp-hidden', value: '' },
    { env: { ...process.env, DSH_CONTROL_CLI: cli }, timeoutMs: 5000 },
  );
  assert.ok(!result.ok);
  assert.equal(result.error.code, 'cli-exit');
  assert.match(result.error.stderr ?? '', /ghost/);
});

test('a structured CLI failure is lifted instead of being flattened to an exit code', async () => {
  const cli = tempCli([
    "process.stdout.write(JSON.stringify({",
    "  command: 'edit', ok: false, written: false,",
    "  error: {",
    "    code: 'gate-engine-quiet',",
    "    message: 'проверка патча не завершилась: движок не ответил за отведённое время. Файл не изменён',",
    "    reasons: ['кандидат: движок не запустился: Error: spawnSync /usr/bin/node ETIMEDOUT'],",
    "    command: 'node cli.ts apply edit --preset analyst --mcp on --format json --apply'",
    "  }",
    "}));",
    "process.stderr.write('gate: движок не ответил\\n');",
    "process.exit(2);",
    "",
  ].join('\n'));
  const env = { ...process.env, DSH_CONTROL_CLI: cli };
  const result = await runEditQuery(
    { preset: 'analyst', mcp: 'on', servers: [], skills: [] },
    { env, apply: true, iKnow: true, timeoutMs: 5_000 },
  );
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.equal(result.error.code, 'gate-engine-quiet', 'the reason survives the bridge');
  assert.match(result.error.message, /Файл не изменён/u);
  assert.equal(result.error.written, false);
  assert.deepEqual(result.error.reasons, ['кандидат: движок не запустился: Error: spawnSync /usr/bin/node ETIMEDOUT']);
  assert.match(result.error.command ?? '', /--apply/u);
  assert.equal(result.error.exitCode, 2);
  assert.match(result.error.stderr ?? '', /движок не ответил/u, 'stderr is kept as well');
});

test('a failure without a JSON document stays a plain exit code', async () => {
  const cli = tempCli('process.stdout.write("not json"); process.stderr.write("boom\\n"); process.exit(3);\n');
  const env = { ...process.env, DSH_CONTROL_CLI: cli };
  const result = await runEditQuery(
    { preset: 'analyst', mcp: 'on', servers: [], skills: [] },
    { env, apply: true, iKnow: true, timeoutMs: 5_000 },
  );
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.equal(result.error.code, 'cli-exit');
  assert.match(result.error.message, /код 3/u);
});

test('stderr lines reach the stage display as they arrive, not only at exit', async () => {
  const cli = tempCli([
    "process.stderr.write('stage: writing\\n');",
    "setTimeout(() => {",
    "  process.stderr.write('stage: gate-schema 2/');",
    "  setTimeout(() => {",
    "    process.stderr.write('3\\n');",
    "    process.stdout.write(JSON.stringify({ ok: true, written: true, verified: true, changed: true }));",
    "    process.exit(0);",
    "  }, 120);",
    "}, 120);",
  ].join('\n'));
  const seen: string[] = [];
  const result = await runEditQuery(
    { preset: 'analyst', mcp: 'on', servers: [], skills: [] },
    { env: { ...process.env, DSH_CONTROL_CLI: cli }, apply: true, iKnow: true, timeoutMs: 10_000, onStderrLine: (line) => seen.push(line) },
  );
  assert.equal(result.ok, true);
  assert.deepEqual(seen, ['stage: writing', 'stage: gate-schema 2/3'],
    'the split line is joined and delivered once, in order');
});

test('a target copy is passed as --target-copy and wins over the live profile', () => {
  const built = buildEditInvocation(
    { preset: 'analyst', mcp: 'on', servers: [], skills: [] },
    { apply: true, iKnow: true, targetCopy: '/tmp/controls-verify', env: { ...process.env, DSH_CONTROL_CLI: '/repo/src/cli.ts' } },
  );
  assert.equal(built.ok, true);
  assert.ok(built.ok);
  const at = built.invocation.argv.indexOf('--target-copy');
  assert.ok(at > 0, 'the copy is named on the command line');
  assert.equal(built.invocation.argv[at + 1], '/tmp/controls-verify');

  // Without a copy the invocation is unchanged: `--i-know` alone means live.
  const live = buildEditInvocation(
    { preset: 'analyst', mcp: 'on', servers: [], skills: [] },
    { apply: true, iKnow: true, env: { ...process.env, DSH_CONTROL_CLI: '/repo/src/cli.ts' } },
  );
  assert.ok(live.ok);
  assert.equal(live.invocation.argv.includes('--target-copy'), false);
});
