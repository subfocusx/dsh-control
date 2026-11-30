import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  formatReport,
  policiesFromComposedTree,
  readNameDump,
  readPolicies,
  verifyPolicies,
} from '../src/verify.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixture = path.join(here, 'fixtures', 'names-dump.json')
const dump = readNameDump(JSON.parse(readFileSync(fixture, 'utf8')))

test('the checked-in name dump has all five role presets', () => {
  assert.deepEqual(Object.keys(dump).sort(), ['analyst', 'chief', 'coder', 'researcher', 'tester'])
  for (const names of Object.values(dump)) assert.ok(names.length > 0)
})

test('a deny glob expands to 141 MCP names and leaves chief alone', () => {
  const policies = readPolicies({
    policies: {
      researcher: { deny: ['mcp__*'] },
      coder: { deny: ['mcp__*'] },
      analyst: { deny: ['mcp__*'] },
      tester: { deny: ['mcp__*'] },
    },
  })
  const report = verifyPolicies(dump, policies)
  const byPreset = new Map(report.presets.map(row => [row.preset, row]))
  for (const preset of ['researcher', 'coder', 'analyst', 'tester']) {
    const row = byPreset.get(preset)
    assert.ok(row !== undefined)
    assert.equal(row.deny.length, 141, `${preset} should deny exactly 141 MCP tools`)
    assert.ok(row.deny.every(name => name.startsWith('mcp__')))
    assert.deepEqual(row.unmatched, [])
  }
  assert.equal(byPreset.get('chief')?.policy, undefined)
  assert.equal(byPreset.get('chief')?.deny.length, 0)
  assert.deepEqual(report.missingPresets, [])
  assert.equal(report.totals.deny, 564)
})

test('unmatched patterns and missing presets are reported, not silently dropped', () => {
  const report = verifyPolicies(dump, {
    researcher: { deny: ['mcp__*', 'ghost-*'] },
    'no-such-preset': { deny: ['mcp__*'] },
  })
  const row = report.presets.find(item => item.preset === 'researcher')
  assert.deepEqual(row?.unmatched, ['ghost-*'])
  assert.deepEqual(report.missingPresets, ['no-such-preset'])
  const text = formatReport(report)
  assert.match(text, /unmatched patterns/)
  assert.match(text, /ghost-\*/)
  assert.match(text, /absent from the name dump: no-such-preset/)
})

test('readPolicies accepts a bare map and a wrapped config', () => {
  assert.deepEqual(readPolicies({ researcher: { deny: ['a'] } }), { researcher: { deny: ['a'] } })
  assert.deepEqual(readPolicies({ policies: { tester: { allow: ['b'] } } }), { tester: { allow: ['b'] } })
})

test('policies can be read back from a composed --dump-config tree', () => {
  const tree = [
    { id: 'ui-theme', name: '@deepseek-ai/dsh-client-ui-theme', config: {} },
    {
      insert: [{
        id: 'tool-visibility',
        name: 'dsh-tool-visibility',
        config: { policies: { researcher: { deny: ['mcp__*'] } }, onUnknown: 'match' },
      }],
    },
  ]
  assert.deepEqual(policiesFromComposedTree(tree), { researcher: { deny: ['mcp__*'] } })
  assert.throws(() => policiesFromComposedTree([{ id: 'other' }]), /no dsh-tool-visibility row/)
})

test('the CLI prints the expected expansion for researcher and chief', () => {
  const output = execFileSync(process.execPath, [
    path.join(here, '..', 'bin', 'verify.mjs'),
    '--names', fixture,
    '--policies', path.join(here, 'fixtures', 'policies.example.yml'),
  ], { encoding: 'utf8' })
  assert.match(output, /researcher\s+218\s+yes\s+141/)
  assert.match(output, /chief\s+229\s+no\s+0/)
  assert.match(output, /totals: presets=5 policies=4 deny=564/)
})
