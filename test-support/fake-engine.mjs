#!/usr/bin/env node
/**
 * Fake engine for tests: implements the two boot-free dumps without mounting
 * anything. It reads the profile patch from `$DSH_HOME/profiles/<p>/` and:
 *   - `--dump-config` prints a composed tree (top-level entries, `insert`
 *     expanded) so tree diffs are stable;
 *   - `--dump-config-schema` prints `x-cordis` JSON; a patch containing
 *     `GATE_SCHEMA_FAIL` adds one error diagnostic.
 * A patch containing `GATE_BROKEN` makes every mode exit 1 with a readable error.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parse } = require('yaml');

const args = process.argv.slice(2);
const mode = args.includes('--dump-config-schema')
  ? 'schema'
  : args.includes('--dump-config')
    ? 'dump'
    : null;
const profileIndex = args.indexOf('--profile');
const profile = profileIndex >= 0 ? args[profileIndex + 1] : 'web';
const home = process.env.DSH_HOME ?? '';
const patchPath = path.join(home, 'profiles', String(profile), 'cordis.patch.yml');

if (mode === null || home.length === 0) {
  process.stderr.write('fake-engine: unsupported invocation\n');
  process.exit(64);
}

let text = '';
try {
  text = fs.readFileSync(patchPath, 'utf8');
} catch {
  process.stderr.write(`fake-engine: cannot read ${patchPath}\n`);
  process.exit(2);
}

if (text.includes('GATE_BROKEN')) {
  process.stderr.write('fake-engine: GATE_BROKEN marker found, refusing to compose\n');
  process.exit(1);
}

if (mode === 'schema') {
  const diagnostics = [];
  if (text.includes('GATE_SCHEMA_FAIL')) {
    diagnostics.push({ level: 'error', path: '/0', message: 'fake-engine: schema regression' });
  }
  process.stdout.write(`${JSON.stringify({ 'x-cordis': { complete: true, diagnostics } }, null, 2)}\n`);
  process.exit(0);
}

const entries = parse(text, {
  customTags: [
    {
      tag: 'tag:yaml.org,2002:js',
      resolve: (value) => value ?? '',
    },
  ],
}) ?? [];
const tree = [];
for (const entry of entries) {
  if (entry !== null && typeof entry === 'object' && Array.isArray(entry.insert)) {
    tree.push(...entry.insert);
  } else if (entry !== null && typeof entry === 'object') {
    tree.push(entry);
  }
}
process.stdout.write(`${JSON.stringify(tree)}\n`);
process.exit(0);
