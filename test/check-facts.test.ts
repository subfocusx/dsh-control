/**
 * `check` as a data source for the Capabilities panel: preset filtering, the
 * measured journal, and the rule that an MCP block never becomes a tool count.
 *
 * Every case runs against a throwaway DSH home; the live profile is not touched.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { runCheck } from '../src/commands/check.ts';
import type { CheckReport } from '../src/lib/report.ts';
import { parseArgs } from '../src/cli.ts';

const PATCH = [
  '- id: mcp-manager',
  "  name: '@deepseek-ai/dsh-mcp-manager'",
  '  config:',
  '    servers:',
  '      bitwarden:',
  '        transport: stdio',
  '        command: node',
  '      google-ads:',
  '        transport: stdio',
  '        command: node',
  '        enabled: true',
  '      manual-off:',
  '        transport: stdio',
  '        command: node',
  '        enabled: false',
  '- id: tool-visibility',
  "  name: 'dsh-tool-visibility'",
  '  config:',
  '    policies:',
  '      researcher:',
  "        deny: ['$mcp']",
  '',
  '- insert:',
  '    - id: preset-researcher',
  "      name: '@deepseek-ai/dsh-agent-preset'",
  '      config:',
  '        id: researcher',
  '        order: 10',
  '        plugins:',
  '          - id: tool-fs',
  "            name: '@deepseek-ai/dsh-tool-fs'",
  '            config:',
  '              read: true',
  '              write: false',
  '              edit: false',
  '    - id: preset-coder',
  "      name: '@deepseek-ai/dsh-agent-preset'",
  '      config:',
  '        id: coder',
  '        order: 20',
  '        plugins:',
  '          - id: tool-fs',
  "            name: '@deepseek-ai/dsh-tool-fs'",
  '            config:',
  '              read: true',
  '              write: true',
  '              edit: true',
  '',
].join('\n');

const LEDGER = {
  generatedAt: '2026-11-30T14:41:34.806Z',
  source: { kind: 'session-header', method: 'first request/header', host: 'live dsh.service' },
  presets: [
    { id: 'researcher', tools: 74, mcp: 0, tokens: 14626, skills: ['a', 'b'], sections: { mcpResourceServers: false } },
  ],
};

type Ran = { code: number; stdout: string; stderr: string };

/** Run `check` with a temp DSH home and capture both streams. */
function run(settings: { ledger?: unknown; preset?: string | null }): Ran {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-facts-'));
  const profileDir = path.join(root, 'profiles', 'web');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), PATCH, 'utf8');

  const ledgerPath = path.join(root, 'evidence', 'measured-latest.json');
  if (settings.ledger !== undefined && settings.ledger !== null) {
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    fs.writeFileSync(
      ledgerPath,
      typeof settings.ledger === 'string' ? settings.ledger : JSON.stringify(settings.ledger),
      'utf8',
    );
  }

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
      preset: settings.preset ?? null,
      ledger: ledgerPath,
      env: { HOME: root, DSH_HOME: root },
      compose: { enginePath: null },
      now: () => new Date('2026-11-30T18:00:00.000Z'),
    });
  } finally {
    process.stdout.write = stdoutWrite;
    process.stderr.write = stderrWrite;
    fs.rmSync(root, { recursive: true, force: true });
  }
  return { code, stdout, stderr };
}

function reportOf(ran: Ran): CheckReport {
  return JSON.parse(ran.stdout) as CheckReport;
}

test('--preset keeps exactly one preset in the report', () => {
  const ran = run({ preset: 'coder' });
  assert.equal(ran.code, 0);
  const report = reportOf(ran);
  assert.deepEqual(report.presets.map((preset) => preset.id), ['coder']);
  assert.ok(report.meta.notes.some((note) => note.includes('фильтр --preset coder')));
});

test('--preset with an unknown id fails as a usage error instead of an empty success', () => {
  const ran = run({ preset: 'ghost' });
  assert.equal(ran.code, 2);
  assert.match(ran.stderr, /пресет "ghost" не найден/);
  assert.equal(ran.stdout, '');
});

test('without a journal every preset reports measured=null and meta says where it looked', () => {
  const ran = run({});
  assert.equal(ran.code, 0);
  const report = reportOf(ran);
  assert.equal(report.presets.length, 2);
  assert.ok(report.presets.every((preset) => preset.measured === null));
  assert.equal(report.meta.ledger?.generatedAt, null);
  assert.ok(report.meta.notes.some((note) => note.includes('measured=null')));
});

test('a partial journal measures only the presets it names', () => {
  {
    const ran = run({ ledger: LEDGER });
    const report = reportOf(ran);
    const researcher = report.presets.find((preset) => preset.id === 'researcher');
    const coder = report.presets.find((preset) => preset.id === 'coder');
    assert.equal(researcher?.measured?.tools, 74);
    assert.equal(researcher?.measured?.skills, 2);
    assert.equal(researcher?.measured?.generatedAt, '2026-11-30T14:41:34.806Z');
    assert.equal(researcher?.measured?.source?.host, 'live dsh.service');
    assert.equal(coder?.measured, null, 'a preset the journal omits is unmeasured, never zero');
    assert.equal(report.meta.ledger?.generatedAt, '2026-11-30T14:41:34.806Z');
  }
});

test('servers are split enabled/disabled and the policy is reported as a fact', () => {
  const report = reportOf(run({}));
  const researcher = report.presets.find((preset) => preset.id === 'researcher');
  const coder = report.presets.find((preset) => preset.id === 'coder');
  assert.deepEqual(researcher?.mcp.servers, { enabled: ['bitwarden', 'google-ads'], disabled: ['manual-off'] });
  assert.deepEqual(researcher?.mcp.policy, { denyAllMcp: true, raw: ['$mcp'] });
  assert.deepEqual(coder?.mcp.policy, { denyAllMcp: false, raw: [] });
});

test('the mcp block never changes tools.count: it stays null', () => {
  const report = reportOf(run({}));
  assert.ok(report.presets.every((preset) => preset.tools.count === null));
  assert.ok(report.presets.every((preset) => preset.tools.mcpClients.length === 0));
});

test('a broken journal is a warning plus measured=null, not a crash', () => {
  const ran = run({ ledger: '{ broken' });
  assert.equal(ran.code, 0);
  assert.match(ran.stderr, /warning: журнал не разобран/);
  const report = reportOf(ran);
  assert.ok(report.presets.every((preset) => preset.measured === null));
  assert.ok(report.meta.notes.some((note) => note.includes('журнал замеров не прочитан')));
});

test('parseArgs accepts --ledger for check and rejects a valueless flag', () => {
  const parsed = parseArgs(['check', '--ledger=/tmp/l.json', '--preset', 'chief']);
  assert.equal(parsed.error, null);
  assert.equal(parsed.ledger, '/tmp/l.json');
  assert.equal(parsed.preset, 'chief');
  assert.equal(parseArgs(['check', '--ledger']).error, 'опция --ledger требует значение');
});
