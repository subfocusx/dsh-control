import assert from 'node:assert/strict';
import test from 'node:test';

import { buildOverview, mcpAvailabilityOf, toScreenPreset } from '../src/view.ts';
import type { CheckReport, PresetReport } from '../../src/lib/report.ts';

function preset(overrides: Partial<PresetReport> & { id: string }): PresetReport {
  return {
    name: null,
    order: 10,
    model: null,
    skills: { assigned: ['a', 'b'], pool: ['/pool'], hostProvided: ['office'], hiddenByPolicy: [], sourceCounts: {} },
    tools: {
      rows: ['@deepseek-ai/dsh-tool-skill', '@deepseek-ai/dsh-tool-fs'],
      fsFlags: { read: true, write: false, edit: false },
      web: false,
      mcpClients: [],
      restrict: null,
      count: null,
    },
    mcp: {
      policy: { denyAllMcp: false, raw: [] },
      servers: { enabled: ['bitwarden', 'google-ads'], disabled: [] },
    },
    measured: null,
    isolation: [],
    enforcement: { tools: 'declared', skills: 'visible' },
    notes: [],
    ...overrides,
  };
}

function report(presets: PresetReport[], ledger: { path: string; generatedAt: string | null } | null = null): CheckReport {
  return {
    profile: 'web',
    generatedAt: '2026-11-30T18:00:00.000Z',
    source: 'composed',
    presets,
    meta: { readOnly: true, ledger, notes: [] },
  };
}

test('declared facts stay counts of configuration facts, measured stays a measurement', () => {
  const screen = toScreenPreset(
    preset({
      id: 'researcher',
      name: 'Researcher',
      measured: {
        tools: 74,
        mcp: 0,
        tokens: 14626,
        skills: 2,
        sections: { mcpResourceServers: false },
        generatedAt: '2026-11-30T14:41:34.806Z',
        source: { kind: 'session-header', method: 'first request/header', host: 'live dsh.service' },
      },
    }),
  );
  assert.equal(screen.declared.toolRows, 2);
  assert.deepEqual(screen.declared.skills, { assigned: 2, pool: 1, hostProvided: 1 });
  assert.deepEqual(screen.declared.mcpPolicy, { label: 'none', raw: [] });
  assert.deepEqual(screen.measured, {
    tools: 74,
    skills: 2,
    tokens: 14626,
    generatedAt: '2026-11-30T14:41:34.806Z',
    source: { kind: 'session-header', method: 'first request/header', host: 'live dsh.service' },
  });
});

test('a preset without a journal record has no measured block at all', () => {
  const screen = toScreenPreset(preset({ id: 'coder' }));
  assert.equal(screen.measured, null);
  assert.equal(screen.mcpAvailability, 'unverified');
});

test('a `$mcp` policy is the only thing that makes the policy label "hidden"', () => {
  const hidden = toScreenPreset(
    preset({ id: 'researcher', mcp: { policy: { denyAllMcp: true, raw: ['$mcp'] }, servers: { enabled: ['a'], disabled: [] } } }),
  );
  assert.deepEqual(hidden.declared.mcpPolicy, { label: 'hidden', raw: ['$mcp'] });

  const literal = toScreenPreset(
    preset({ id: 'coder', mcp: { policy: { denyAllMcp: false, raw: ['mcp__bitwarden__*'] }, servers: { enabled: ['a'], disabled: [] } } }),
  );
  assert.equal(literal.declared.mcpPolicy.label, 'none');
  assert.deepEqual(literal.declared.mcpPolicy.raw, ['mcp__bitwarden__*']);
});

test('available requires a measurement that actually saw MCP tools', () => {
  const measuredNoMcp = preset({
    id: 'researcher',
    measured: {
      tools: 74,
      mcp: 0,
      tokens: 1,
      skills: 2,
      sections: { mcpResourceServers: false },
      generatedAt: 'x',
      source: null,
    },
  });
  assert.equal(mcpAvailabilityOf(measuredNoMcp), 'unverified');

  const measuredWithMcp = preset({
    id: 'chief',
    measured: {
      tools: 229,
      mcp: 141,
      tokens: 41418,
      skills: 7,
      sections: { mcpResourceServers: true },
      generatedAt: 'x',
      source: null,
    },
  });
  assert.equal(mcpAvailabilityOf(measuredWithMcp), 'available');
});

test('every declared server switched off is the only way to "disabled-globally"', () => {
  assert.equal(
    mcpAvailabilityOf(preset({ id: 'a', mcp: { policy: { denyAllMcp: false, raw: [] }, servers: { enabled: [], disabled: ['one', 'two'] } } })),
    'disabled-globally',
  );
  assert.equal(
    mcpAvailabilityOf(preset({ id: 'b', mcp: { policy: { denyAllMcp: false, raw: [] }, servers: { enabled: ['one'], disabled: ['two'] } } })),
    'unverified',
  );
  // No servers at all is not "all of them are off".
  assert.equal(
    mcpAvailabilityOf(preset({ id: 'c', mcp: { policy: { denyAllMcp: false, raw: [] }, servers: { enabled: [], disabled: [] } } })),
    'unverified',
  );
});

test('a partial report still maps every preset it carries', () => {
  const ids = ['researcher', 'coder', 'analyst', 'tester', 'chief'];
  const model = buildOverview(report(ids.map((id) => preset({ id }))));
  assert.deepEqual(model.presets.map((entry) => entry.id), ids);
  assert.ok(model.presets.every((entry) => entry.measured === null));
});

test('the model carries the journal and the global server list verbatim', () => {
  const model = buildOverview(
    report(
      [
        preset({
          id: 'chief',
          mcp: { policy: { denyAllMcp: false, raw: [] }, servers: { enabled: ['bitwarden'], disabled: ['cloudflare'] } },
        }),
      ],
      { path: '/repo/evidence/measured-latest.json', generatedAt: '2026-11-30T14:41:34.806Z' },
    ),
  );
  assert.deepEqual(model.ledger, { path: '/repo/evidence/measured-latest.json', generatedAt: '2026-11-30T14:41:34.806Z' });
  assert.deepEqual(model.servers, { enabled: ['bitwarden'], disabled: ['cloudflare'] });
});
