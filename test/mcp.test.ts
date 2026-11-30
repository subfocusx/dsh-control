import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseCordisYaml } from '../src/lib/yaml.ts';
import type { Row } from '../src/lib/compose.ts';
import { collectMcpPolicies, collectMcpServers, mcpReportFor } from '../src/lib/mcp.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): string => path.join(here, 'fixtures', name);

function loadTree(name: string): Row[] {
  const parsed = parseCordisYaml(fs.readFileSync(fixture(name), 'utf8'));
  assert.ok(Array.isArray(parsed.value));
  return parsed.value as Row[];
}

const tree = loadTree('tree-mcp-facts.yml');

test('servers are split by their own enabled flag, enabled by default', () => {
  const servers = collectMcpServers(tree);
  assert.deepEqual(servers.enabled, ['bitwarden', 'google-ads']);
  assert.deepEqual(servers.disabled, ['manual-off']);
});

test('a tree without an mcp-manager declares no servers at all', () => {
  assert.deepEqual(collectMcpServers([]), { enabled: [], disabled: [] });
});

test('a `$mcp` deny is the whole-surface denial', () => {
  const policies = collectMcpPolicies(tree);
  assert.deepEqual(policies.get('researcher'), { denyAllMcp: true, raw: ['$mcp'] });
});

test('a literal deny keeps its entries and is not the whole-surface denial', () => {
  const policies = collectMcpPolicies(tree);
  assert.deepEqual(policies.get('coder'), {
    denyAllMcp: false,
    raw: ['mcp__bitwarden__*', 'bash'],
  });
  assert.deepEqual(policies.get('empty'), { denyAllMcp: false, raw: [] });
});

test('a preset without a policy reports an empty policy, not a guessed one', () => {
  const report = mcpReportFor('analyst', collectMcpServers(tree), collectMcpPolicies(tree));
  assert.deepEqual(report.policy, { denyAllMcp: false, raw: [] });
});

test('a preset policy carries the global server list verbatim', () => {
  const report = mcpReportFor('researcher', collectMcpServers(tree), collectMcpPolicies(tree));
  assert.deepEqual(report.servers, { enabled: ['bitwarden', 'google-ads'], disabled: ['manual-off'] });
});

test('a duplicated tool-visibility row resolves to the last composed policy', () => {
  const doubled: Row[] = [
    { id: 'tool-visibility', name: 'dsh-tool-visibility', config: { policies: { researcher: { deny: ['$mcp'] } } } },
    { id: 'tool-visibility', name: 'dsh-tool-visibility', config: { policies: { researcher: { deny: ['bash'] } } } },
  ];
  assert.deepEqual(collectMcpPolicies(doubled).get('researcher'), { denyAllMcp: false, raw: ['bash'] });
});
