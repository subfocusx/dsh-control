/**
 * The screen on the shape the live profile actually has.
 *
 * `panel/test/fixtures/check-web-live.json` is a real `dsh-control check --format
 * json` run of the `web` profile: five presets, `deny: [$mcp]` on four of them,
 * one MCP server off out of six, and measurement from a session header. It is
 * the case that made the screenshot lie once — the rows said "switched off
 * globally" for presets whose MCP is hidden *by policy*, not by a global switch.
 *
 * Two properties are pinned here:
 *
 *   - the verdict is derived, not invented: `disabled-globally` needs *every*
 *     server off, `denyAllMcp` shows as "hidden by policy", a positive measured
 *     count shows as "available", and anything else stays "unverified";
 *   - the row offers a plan for the action that state implies.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildOverview, mcpAvailabilityOf } from '../src/view.ts';
import type { CheckReport, PresetReport } from '../../src/lib/report.ts';

const requireCjs = createRequire(import.meta.url);
const Capabilities = requireCjs('../client/index.js') as {
  textsFor: (locale: string) => Record<string, string>;
  mcpStateKey: (preset: unknown) => string;
  mcpPlanAction: (preset: unknown) => string;
  createCapabilities: (react: unknown) => {
    planPanel: (state: Record<string, unknown>, t: (key: string) => string, handlers: Record<string, unknown>) => unknown;
  };
  serializeTree: (node: unknown, indent?: number) => string;
};

const here = path.dirname(fileURLToPath(import.meta.url));
const live = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'check-web-live.json'), 'utf8')) as CheckReport;
const ru = Capabilities.textsFor('ru');
const t = (key: string): string => ru[key] ?? key;

function preset(overrides: Partial<PresetReport> & { id: string }): PresetReport {
  return {
    name: null,
    order: 10,
    model: null,
    skills: { assigned: [], pool: [], hostProvided: [], hiddenByPolicy: [], sourceCounts: {} },
    tools: { rows: [], fsFlags: { read: false, write: false, edit: false }, web: false, mcpClients: [], restrict: null, count: null },
    mcp: { policy: { denyAllMcp: false, raw: [] }, servers: { enabled: ['a'], disabled: [] } },
    measured: null,
    isolation: [],
    enforcement: { tools: 'declared', skills: 'visible' },
    notes: [],
    ...overrides,
  };
}

test('the fixture is the live profile: five presets, four policies, one measurement each', () => {
  assert.deepEqual(live.presets.map((row) => row.id), ['researcher', 'coder', 'analyst', 'tester', 'chief']);
  const denied = live.presets.filter((row) => row.mcp.policy.denyAllMcp).map((row) => row.id);
  assert.deepEqual(denied, ['researcher', 'coder', 'analyst', 'tester']);
  const measured = live.presets.map((row) => [row.id, row.measured?.tools, row.measured?.tokens]);
  assert.deepEqual(measured, [
    ['researcher', 74, 14626],
    ['coder', 78, 15845],
    ['analyst', 78, 15485],
    ['tester', 81, 16085],
    ['chief', 229, 41418],
  ]);
  // Five servers on, one off: a global switch would need all six off.
  assert.equal(live.presets[0]?.mcp.servers.disabled.length, 1);
  assert.equal(live.presets[0]?.mcp.servers.enabled.length, 5);
});

test('the live rows read "hidden by policy" for four presets and "available" for chief', () => {
  const model = buildOverview(live);
  const words = model.presets.map((row) => [row.id, mcpAvailabilityOf(live.presets.filter((p) => p.id === row.id)[0] as PresetReport), Capabilities.mcpStateKey(row)]);
  assert.deepEqual(words, [
    ['researcher', 'unverified', 'policyHidden'],
    ['coder', 'unverified', 'policyHidden'],
    ['analyst', 'unverified', 'policyHidden'],
    ['tester', 'unverified', 'policyHidden'],
    ['chief', 'available', 'available'],
  ]);
  assert.equal(t('policyHidden'), 'Скрыт политикой');
  assert.equal(t('available'), 'Доступен');
  assert.equal(t('disabledGlobally'), 'Выключен глобально');
});

test('"switched off globally" needs every server off, and no server at all is not a switch', () => {
  const allOff = preset({ id: 'x', mcp: { policy: { denyAllMcp: false, raw: [] }, servers: { enabled: [], disabled: ['a', 'b'] } } });
  assert.equal(mcpAvailabilityOf(allOff), 'disabled-globally');

  const someOff = preset({ id: 'x', mcp: { policy: { denyAllMcp: false, raw: [] }, servers: { enabled: ['a'], disabled: ['b'] } } });
  assert.equal(mcpAvailabilityOf(someOff), 'unverified');

  const none = preset({ id: 'x', mcp: { policy: { denyAllMcp: false, raw: [] }, servers: { enabled: [], disabled: [] } } });
  assert.equal(mcpAvailabilityOf(none), 'unverified', 'no servers is not a global switch');

  // A policy hides the surface even when the servers are all on.
  const byPolicy = preset({ id: 'x', mcp: { policy: { denyAllMcp: true, raw: ['$mcp'] }, servers: { enabled: ['a', 'b'], disabled: [] } } });
  assert.equal(mcpAvailabilityOf(byPolicy), 'unverified');
  assert.equal(Capabilities.mcpStateKey({ id: 'x', declared: { mcpPolicy: { label: 'hidden', raw: ['$mcp'] } }, mcpAvailability: 'unverified' }), 'policyHidden');

  // A positive measurement wins over "no global switch".
  const measured = preset({
    id: 'x',
    mcp: { policy: { denyAllMcp: false, raw: [] }, servers: { enabled: ['a'], disabled: ['b'] } },
    measured: { tools: 229, skills: 7, tokens: 41418, mcp: 141, generatedAt: '2026-11-30T14:41:34.806Z', source: 'session-header', sessionId: 's', project: null, host: null, model: null } as PresetReport['measured'],
  });
  assert.equal(mcpAvailabilityOf(measured), 'available');
});

test('the row asks for the action its own state implies, on real data too', () => {
  const model = buildOverview(live);
  const actions = model.presets.map((row) => [row.id, Capabilities.mcpPlanAction(row)]);
  assert.deepEqual(actions, [
    ['researcher', 'mcp-available'],
    ['coder', 'mcp-available'],
    ['analyst', 'mcp-available'],
    ['tester', 'mcp-available'],
    ['chief', 'mcp-hidden'],
  ]);
});

test('the plan block offers the state-dependent action and a value field only for skills', () => {
  const stub = {
    createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) {
      const merged: Record<string, unknown> = { ...(props ?? {}) };
      if (children.length > 0) merged.children = children.length === 1 ? children[0] : children;
      return { type, props: merged };
    },
    useState(initial: unknown) {
      return [initial, () => undefined];
    },
    useEffect() {
      return undefined;
    },
  };
  const component = Capabilities.createCapabilities(stub);
  const model = buildOverview(live);
  const plan = {
    command: 'mcp set',
    readOnly: true,
    target: { preset: 'researcher', action: 'mcp-available' },
    changes: [{ kind: 'patch', summary: 'политика пресета снимется' }],
    diff: '--- a\n+++ b\n@@ -1 +1 @@\n-      - $mcp\n+      []\n',
    notes: [],
    warnings: [],
    wouldWrite: { files: [], dirs: [], patchLines: 1, added: 1, removed: 1 },
    idempotent: false,
  };
  const handlers = {
    presets: model.presets,
    onCopy() {},
    onToggleDiff() {},
    onSelectPreset() {},
    onSelectAction() {},
    onValue() {},
    onBuild() {},
    expanded: false,
    copied: false,
  };

  const hidden = Capabilities.serializeTree(
    component.planPanel(
      { phase: 'ready', request: { preset: 'researcher', action: 'mcp-available', value: '' }, report: plan, error: null, draft: { preset: 'researcher', action: 'mcp-available', value: '' } },
      t,
      handlers,
    ),
  );
  assert.match(hidden, /План: открыть доступ/);
  assert.match(hidden, /\[data-plan-select=preset\]/);
  assert.match(hidden, /\[data-plan-select=action\]/);
  assert.doesNotMatch(hidden, /\[data-plan-input=value\]/, 'no value field for an MCP plan');

  const skill = Capabilities.serializeTree(
    component.planPanel(
      { phase: 'ready', request: { preset: 'coder', action: 'skill-grant', value: 'plan-mod' }, report: plan, error: null, draft: { preset: 'coder', action: 'skill-grant', value: 'plan-mod' } },
      t,
      handlers,
    ),
  );
  assert.match(skill, /План: дать скилл/);
  assert.match(skill, /\[data-plan-input=value\]/);
  assert.match(skill, /\[value=plan-mod\]/, 'the field keeps what was typed');
});
