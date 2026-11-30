import assert from 'node:assert/strict';
import test from 'node:test';

import { formatJson, formatReport, formatTable, type CheckReport } from '../src/lib/report.ts';
import { parseArgs, readVersion } from '../src/cli.ts';

const EMPTY_REPORT: CheckReport = {
  profile: 'web',
  generatedAt: '2026-01-01T00:00:00.000Z',
  presets: [],
  meta: { readOnly: true },
};

const FULL_REPORT: CheckReport = {
  profile: 'web',
  generatedAt: '2026-01-01T00:00:00.000Z',
  presets: [
    {
      id: 'chief',
      tools: { count: 12, bySource: { global: 10, preset: 2 }, tokensEstimate: 3456 },
      skills: { assigned: ['a', 'b'], visible: ['a'], hidden: ['b'] },
      notes: ['stub'],
    },
  ],
  meta: { readOnly: true },
};

test('JSON report keeps the documented schema', () => {
  const parsed = JSON.parse(formatJson(EMPTY_REPORT)) as CheckReport;
  assert.deepEqual(Object.keys(parsed).sort(), ['generatedAt', 'meta', 'presets', 'profile']);
  assert.equal(parsed.meta.readOnly, true);
  assert.deepEqual(parsed.presets, []);
});

test('table report always states readOnly', () => {
  const table = formatTable(EMPTY_REPORT);
  assert.match(table, /readOnly\s+true/);
  assert.match(table, /profile\s+web/);
  assert.match(table, /нет данных/);
});

test('table report renders preset columns', () => {
  const table = formatTable(FULL_REPORT);
  assert.match(table, /^ID\s+TOOLS/m);
  assert.match(table, /chief\s+12\s+3456\s+2\/1\/1\s+stub/);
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

test('package version is readable', () => {
  assert.match(readVersion(), /^\d+\.\d+\.\d+/);
});
