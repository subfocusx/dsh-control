import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  defaultLedgerPath,
  measuredFor,
  parseLedger,
  readLedger,
  resolveLedgerPath,
} from '../src/lib/ledger.ts';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-ledger-'));
}

const FULL = {
  generatedAt: '2026-11-30T14:41:34.806Z',
  source: { kind: 'session-header', method: 'first request/header', host: 'live dsh.service' },
  presets: [
    {
      id: 'researcher',
      tools: 74,
      mcp: 0,
      tokens: 14626,
      skills: ['quick-research', 'universal-analysis'],
      sections: { mcpResourceServers: false },
    },
    {
      id: 'chief',
      tools: 229,
      mcp: 141,
      tokens: 41418,
      skills: ['office'],
      sections: { mcpResourceServers: true },
    },
  ],
};

test('the default journal path is the repository evidence directory', () => {
  const resolved = defaultLedgerPath();
  assert.equal(path.basename(resolved), 'measured-latest.json');
  assert.equal(path.basename(path.dirname(resolved)), 'evidence');
});

test('an explicit --ledger path wins over the default', () => {
  assert.equal(resolveLedgerPath('/tmp/x.json'), '/tmp/x.json');
  assert.equal(resolveLedgerPath(null), defaultLedgerPath());
  assert.equal(resolveLedgerPath('   '), defaultLedgerPath());
});

test('an absent journal is success with no ledger, not an error', () => {
  const dir = tempDir();
  try {
    const read = readLedger(path.join(dir, 'missing.json'));
    assert.equal(read.ok, true);
    assert.ok(read.ok);
    assert.equal(read.ledger, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a present journal is parsed with its date and source', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'ledger.json');
    fs.writeFileSync(file, JSON.stringify(FULL), 'utf8');
    const read = readLedger(file);
    assert.ok(read.ok);
    assert.ok(read.ledger !== null);
    assert.equal(read.ledger.generatedAt, '2026-11-30T14:41:34.806Z');
    assert.deepEqual(read.ledger.source, FULL.source);
    assert.equal(read.ledger.presets.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a broken journal is reported as an error, never as an empty measurement', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'broken.json');
    fs.writeFileSync(file, '{ not json', 'utf8');
    const read = readLedger(file);
    assert.equal(read.ok, false);
    assert.ok(!read.ok);
    assert.match(read.error, /журнал не разобран/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a journal without a presets array is rejected', () => {
  assert.throws(() => parseLedger({ generatedAt: 'x' }), /нет массива presets/);
  assert.throws(() => parseLedger('nope'), /JSON-объектом/);
});

test('measured carries the count, the sections flag and the provenance', () => {
  const ledger = parseLedger(FULL);
  assert.deepEqual(measuredFor('chief', ledger), {
    tools: 229,
    mcp: 141,
    tokens: 41418,
    skills: 1,
    sections: { mcpResourceServers: true },
    generatedAt: '2026-11-30T14:41:34.806Z',
    source: { kind: 'session-header', method: 'first request/header', host: 'live dsh.service' },
  });
});

test('a preset absent from a partial journal has no measurement', () => {
  const ledger = parseLedger({ ...FULL, presets: [FULL.presets[0]] });
  assert.equal(measuredFor('chief', ledger), null);
  assert.equal(measuredFor('researcher', ledger)?.tools, 74);
});

test('no journal at all means no measurement for every preset', () => {
  assert.equal(measuredFor('researcher', null), null);
});

test('missing numbers stay null instead of being invented as zero', () => {
  const ledger = parseLedger({ generatedAt: 'x', presets: [{ id: 'solo', skills: [] }] });
  assert.deepEqual(measuredFor('solo', ledger), {
    tools: null,
    mcp: null,
    tokens: null,
    skills: 0,
    sections: { mcpResourceServers: null },
    generatedAt: 'x',
    source: null,
  });
});
