import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { formatJson, formatReport, formatTable, type CheckReport } from '../src/lib/report.ts';
import { parseArgs, readVersion } from '../src/cli.ts';
import { runCheck } from '../src/commands/check.ts';

const EMPTY_REPORT: CheckReport = {
  profile: 'web',
  generatedAt: '2026-01-01T00:00:00.000Z',
  source: 'profile-only',
  presets: [],
  meta: { readOnly: true, ledger: null, notes: ['note'] },
};

const FULL_REPORT: CheckReport = {
  profile: 'web',
  generatedAt: '2026-01-01T00:00:00.000Z',
  source: 'composed',
  presets: [
    {
      id: 'researcher',
      name: 'Researcher',
      order: 10,
      model: {
        provider: 'opencode-go',
        model: 'deepseek-v4.1-flash',
        reasoningEffort: 'low',
        origin: 'tool-subagent',
        declaredBy: 'tool-researcher',
        agentPreset: 'researcher',
        allowedAgentPresets: null,
        spawns: [],
      },
      skills: {
        assigned: ['quick-research', 'universal-analysis'],
        pool: ['/pool/researcher'],
        hostProvided: ['office', 'office-docx', 'office-pptx', 'office-xlsx'],
        hiddenByPolicy: [],
        sourceCounts: { custom: 2, 'host:@deepseek-ai/dsh-skill-office': 4 },
      },
      tools: {
        rows: ['@deepseek-ai/dsh-tool-skill', '@deepseek-ai/dsh-tool-fs'],
        fsFlags: { read: true, write: false, edit: false },
        web: true,
        mcpClients: [],
        restrict: null,
        count: null,
      },
      mcp: {
        policy: { denyAllMcp: false, raw: [] },
        servers: { enabled: ['demo-server'], disabled: [] },
      },
      measured: {
        tools: 74,
        mcp: 0,
        tokens: 14626,
        skills: 2,
        sections: { mcpResourceServers: false },
        generatedAt: '2026-11-30T14:41:34.806Z',
        source: { kind: 'session-header', method: 'first request/header', host: 'live dsh.service' },
      },
      isolation: [],
      enforcement: { tools: 'declared', skills: 'visible' },
      notes: ['count=null'],
    },
  ],
  meta: { readOnly: true, ledger: { path: '/repo/evidence/measured-latest.json', generatedAt: '2026-11-30T14:41:34.806Z' }, notes: ['note'] },
};

test('JSON report keeps the documented schema', () => {
  const parsed = JSON.parse(formatJson(FULL_REPORT)) as CheckReport;
  assert.deepEqual(Object.keys(parsed).sort(), ['generatedAt', 'meta', 'presets', 'profile', 'source']);
  assert.equal(parsed.meta.readOnly, true);
  assert.equal(parsed.source, 'composed');
  const preset = parsed.presets[0];
  assert.deepEqual(Object.keys(preset).sort(), [
    'enforcement',
    'id',
    'isolation',
    'mcp',
    'measured',
    'model',
    'name',
    'notes',
    'order',
    'skills',
    'tools',
  ]);
  assert.deepEqual(Object.keys(preset.tools).sort(), [
    'count',
    'fsFlags',
    'mcpClients',
    'restrict',
    'rows',
    'web',
  ]);
  assert.deepEqual(Object.keys(preset.skills).sort(), [
    'assigned',
    'hiddenByPolicy',
    'hostProvided',
    'pool',
    'sourceCounts',
  ]);
  assert.equal(preset.tools.count, null, 'a config-derived report must not invent a tool count');
});

test('empty report is valid JSON with the same top-level keys', () => {
  const parsed = JSON.parse(formatJson(EMPTY_REPORT)) as CheckReport;
  assert.deepEqual(Object.keys(parsed).sort(), ['generatedAt', 'meta', 'presets', 'profile', 'source']);
  assert.deepEqual(parsed.presets, []);
});

test('table report always states profile, source and readOnly', () => {
  const table = formatTable(EMPTY_REPORT);
  assert.match(table, /profile\s+web/);
  assert.match(table, /source\s+profile-only/);
  assert.match(table, /readOnly\s+true/);
  assert.match(table, /presets\s+нет данных/);
});

test('table report renders preset columns and detail blocks', () => {
  const table = formatTable(FULL_REPORT);
  assert.match(table, /^ID\s+ORDER\s+MODEL/m);
  assert.match(table, /researcher\s+10\s+opencode-go\/deepseek-v4\.1-flash\/low/);
  assert.match(table, /researcher \(Researcher\)/);
  assert.match(table, /pool\s+\/pool\/researcher/);
  assert.match(table, /host\s+office, office-docx, office-pptx, office-xlsx \(host-provided\)/);
  assert.match(table, /count=unknown/);
  assert.match(table, /mcp\s+policy=none/);
  assert.match(table, /measured tools=74 mcp=0 tokens=14626 skills=2/);
  assert.match(table, /ledger\s+/);
  // Every rendered line is free of tabs, so the table cannot break alignment.
  assert.equal(table.includes('\t'), false);
});

test('formatReport dispatches on format', () => {
  assert.equal(formatReport(EMPTY_REPORT, 'json'), formatJson(EMPTY_REPORT));
  assert.equal(formatReport(EMPTY_REPORT, 'table'), formatTable(EMPTY_REPORT));
});

test('parseArgs defaults to check-less state and profile web', () => {
  const parsed = parseArgs([]);
  assert.equal(parsed.command, null);
  assert.equal(parsed.profile, 'web');
  assert.equal(parsed.format, 'table');
  assert.equal(parsed.error, null);
});

test('parseArgs reads command, profile and format', () => {
  const parsed = parseArgs(['check', '--profile', 'tester', '--format=json']);
  assert.equal(parsed.command, 'check');
  assert.equal(parsed.profile, 'tester');
  assert.equal(parsed.format, 'json');
});

test('parseArgs rejects unknown command and options', () => {
  assert.equal(parseArgs(['bogus']).error, 'неизвестная команда: "bogus"');
  assert.equal(parseArgs(['check', '--nope']).error, 'неизвестная опция: --nope');
  assert.equal(parseArgs(['check', '--format', 'xml']).error, 'неизвестный формат: "xml" (ожидается table или json)');
  assert.ok(parseArgs(['check', '--profile']) !== null);
});

test('parseArgs collects repeatable --pnpm-flag for the deploy subcommands only', () => {
  const both = parseArgs([
    'apply',
    'deploy',
    '--profile',
    'web',
    '--pnpm-flag=--store-dir=/srv/store',
    '--pnpm-flag',
    '--package-import-method=copy',
  ]);
  assert.equal(both.error, null);
  assert.equal(both.command, 'apply');
  assert.equal(both.subcommand, 'deploy');
  assert.deepEqual(both.pnpmFlags, ['--store-dir=/srv/store', '--package-import-method=copy']);

  const plan = parseArgs(['plan', 'deploy', '--pnpm-flag', '--store-dir=/srv/store']);
  assert.equal(plan.error, null);
  assert.deepEqual(plan.pnpmFlags, ['--store-dir=/srv/store']);

  // The flag is deploy-only and needs a value.
  assert.equal(
    parseArgs(['check', '--pnpm-flag=--store-dir=/s']).error,
    'опция --pnpm-flag применима только к plan deploy / apply deploy',
  );
  assert.equal(
    parseArgs(['apply', '--pnpm-flag=--store-dir=/s']).error,
    'опция --pnpm-flag применима только к plan deploy / apply deploy',
  );
  assert.equal(parseArgs(['apply', 'deploy', '--pnpm-flag=']).error, 'опция --pnpm-flag требует значение');
  assert.equal(parseArgs(['apply', 'deploy', '--pnpm-flag']).error, 'опция --pnpm-flag требует значение');
});

test('package version is readable', () => {
  assert.match(readVersion(), /^\d+\.\d+\.\d+/);
});

test('runCheck prints valid JSON on stdout and diagnostics on stderr', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-cli-'));
  const profileDir = path.join(root, 'profiles', 'web');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(
    path.join(profileDir, 'cordis.patch.yml'),
    [
      '- insert:',
      "    - id: preset-tester",
      "      name: '@deepseek-ai/dsh-agent-preset'",
      '      config:',
      '        id: tester',
      '        order: 13',
      '        plugins:',
      '          - id: tool-fs',
      "            name: '@deepseek-ai/dsh-tool-fs'",
      '            config:',
      '              read: true',
      '              write: false',
      '              edit: false',
      '',
    ].join('\n'),
    'utf8',
  );

  const stdoutWrite = process.stdout.write.bind(process.stdout);
  const stderrWrite = process.stderr.write.bind(process.stderr);
  let stdout = '';
  let stderr = '';
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;

  let code: number;
  try {
    code = runCheck({
      profile: 'web',
      format: 'json',
      env: { HOME: root, DSH_HOME: root },
      compose: { enginePath: null },
      now: () => new Date('2026-01-01T00:00:00.000Z'),
    });
  } finally {
    process.stdout.write = stdoutWrite;
    process.stderr.write = stderrWrite;
    fs.rmSync(root, { recursive: true, force: true });
  }

  assert.equal(code, 0);
  const report = JSON.parse(stdout) as CheckReport;
  assert.equal(report.source, 'profile-only');
  assert.equal(report.generatedAt, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(report.presets.map((preset) => preset.id), ['tester']);
  assert.equal(report.presets[0].tools.count, null);
  assert.match(stderr, /readOnly=true/);
  // JSON on stdout stays parseable because all diagnostics went to stderr.
  assert.equal(stdout.includes('note:'), false);
});
