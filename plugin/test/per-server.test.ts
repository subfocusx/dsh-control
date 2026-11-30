/**
 * Per-server MCP masks: `deny: ["mcp__bitwarden__*"]` instead of `$mcp`.
 *
 * The editor in the panel needs to know whether it may offer a switch per MCP
 * server or only one master switch. That question is answered by the plugin, not
 * by the panel:
 *
 *   - `deny` entries are globs over *tool names*, matched with `matchesAny`
 *     (`*` matches any run except `/`), and MCP tools are named
 *     `mcp__<server>__<tool>`, so `mcp__<server>__*` is exactly one server;
 *   - a glob is expanded to the concrete names it matches and handed to
 *     `tools.restrict()`, so a narrower pattern restricts fewer tools — it does
 *     not need the whole surface;
 *   - `$mcp` remains the whole-surface alias (`mcp__*` plus the three native
 *     MCP-resource tools), and {@link deniesWholeMcpSurface} tells the two
 *     apart;
 *   - names that appear *after* the agent was created are also checked against
 *     the same globs, so a server that connects late is still covered.
 *
 * The fixture `test/fixtures/names-dump.json` is a real dump of one preset's
 * tool names; the policies below are the exact strings the editor would write.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { matchesAny } from '../src/glob.ts'
import { deniesWholeMcpSurface, expandPatterns } from '../src/policy.ts'
import { verifyPolicies } from '../src/verify.ts'
import type { NameDump } from '../src/verify.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixture = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'names-dump.json'), 'utf8')) as { presets: NameDump }
const dump: NameDump = fixture.presets

test('one server can be denied by its own tool-name prefix', () => {
  const bitwarden = (dump.researcher ?? []).filter(name => name.startsWith('mcp__bitwarden__'))
  assert.ok(bitwarden.length > 0, 'the fixture really has bitwarden tools')
  for (const name of bitwarden) {
    assert.equal(matchesAny(name, ['mcp__bitwarden__*']), true, `${name} must match`)
  }
  // Another server's tools stay visible: the pattern is server-scoped.
  assert.equal(matchesAny('mcp__google-ads__list_campaigns', ['mcp__bitwarden__*']), false)
  // The native MCP-resource tools are not server tools and stay visible too.
  assert.equal(matchesAny('read_mcp_resource', ['mcp__bitwarden__*']), false)
})

test('a per-server deny expands to that server\'s tools only', () => {
  const report = verifyPolicies(dump, { researcher: { deny: ['mcp__bitwarden__*'] } })
  const row = report.presets.find(entry => entry.preset === 'researcher')
  assert.ok(row !== undefined)
  assert.ok(row.deny.length > 0)
  assert.ok(row.deny.every(name => name.startsWith('mcp__bitwarden__')), 'nothing else is denied')
  assert.deepEqual(row.unmatched, [])
  assert.deepEqual(report.problems, [])
  // The whole surface is untouched: other MCP names remain visible.
  const total = dump.researcher?.length ?? 0
  assert.equal(total - row.deny.length, total - (dump.researcher ?? []).filter(name => name.startsWith('mcp__bitwarden__')).length)
  assert.equal(deniesWholeMcpSurface(['mcp__bitwarden__*']), false, 'a server mask is not a whole-surface mask')
  assert.equal(deniesWholeMcpSurface(['$mcp']), true)
  assert.equal(deniesWholeMcpSurface(['mcp__*']), true, 'the literal pattern is the whole server surface')
})

test('several server masks combine into one policy without touching the rest', () => {
  const deny = ['mcp__bitwarden__*', 'mcp__google-ads__*']
  const report = verifyPolicies(dump, { researcher: { deny } })
  const row = report.presets.find(entry => entry.preset === 'researcher')
  assert.ok(row !== undefined)
  assert.ok(row.deny.every(name => name.startsWith('mcp__bitwarden__') || name.startsWith('mcp__google-ads__')))
  assert.equal(deniesWholeMcpSurface(deny), false)
  // `mcp__*` would swallow both, so the two spellings are distinguishable.
  assert.deepEqual(expandPatterns(deny), deny, 'plain globs are left as written')
})

test('a server mask on top of $mcp is still a whole-surface mask', () => {
  assert.equal(deniesWholeMcpSurface(['$mcp', 'mcp__bitwarden__*']), true)
  // And a pattern that matches nothing is reported, not silently dropped.
  const report = verifyPolicies(dump, { researcher: { deny: ['mcp__nope__*'] } }, { onUnknown: 'error' })
  const row = report.presets.find(entry => entry.preset === 'researcher')
  assert.deepEqual(row?.unmatched, ['mcp__nope__*'], 'the editor must be able to say "this server has no tools"')
  assert.deepEqual(row?.deny, [])
})

test('late MCP names are matched by the same globs', () => {
  // The runtime path re-checks fresh names against `expandPatterns(deny)`; the
  // pattern list is what the editor writes, so the check is on that list.
  const deny = ['mcp__bitwarden__*']
  const fresh = ['mcp__bitwarden__new_tool', 'mcp__google-drive__search']
  const denied = fresh.filter(name => matchesAny(name, expandPatterns(deny)))
  assert.deepEqual(denied, ['mcp__bitwarden__new_tool'])
})
