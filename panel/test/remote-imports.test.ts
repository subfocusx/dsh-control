/**
 * Every name `remote.ts` imports must exist in the file it comes from.
 *
 * The Host half is loaded by the Plugin Hub by reading the source directly (type
 * stripping, no type check), so a missing import is not a compile error anywhere
 * in this repository — it is a module that throws on load, which unmounts the
 * whole `dshControl` endpoint and shows up only as "not found" in the running GUI.
 * That happened once with a registry class imported from a new module, so the guard
 * is a test rather than a habit.
 *
 * The check is static on purpose: `remote.ts` imports the Host's peer packages,
 * which this package does not have, so importing it here would fail for the wrong
 * reason.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const SOURCE = fs.readFileSync(path.join(root, 'src', 'remote.ts'), 'utf8');

/** Split `a, b as c, type D` into `{name, local, typeOnly}` entries. */
function bindings(list: string): { name: string; local: string; typeOnly: boolean }[] {
  return list
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const typeOnly = part.startsWith('type ');
      const body = typeOnly ? part.slice(5).trim() : part;
      const [name = '', alias] = body.split(/\s+as\s+/u);
      return { name: name.trim(), local: (alias ?? name).trim(), typeOnly };
    });
}

/** The `import ... from '<relative>'` statements of a module. */
function relativeImports(source: string): { specifier: string; clause: string }[] {
  const found: { specifier: string; clause: string }[] = [];
  // `[^;]` keeps the match inside one statement: a lazy `[\s\S]` would run from
  // the first import all the way down to the first relative one.
  const pattern = /import\s+([^;]*?)\s+from\s+'(\.[^']*)';/gu;
  for (const match of source.matchAll(pattern)) {
    const specifier = match[2] ?? '';
    if (!specifier.startsWith('.')) continue;
    found.push({ clause: match[1] ?? '', specifier });
  }
  return found;
}

/** Whether a module source exports this name. */
function exportsName(source: string, name: string): boolean {
  const escaped = name.replace(/[$]/gu, '\\$');
  const patterns = [
    new RegExp(`export\\s+(?:async\\s+)?function\\s+${escaped}\\b`, 'u'),
    new RegExp(`export\\s+class\\s+${escaped}\\b`, 'u'),
    new RegExp(`export\\s+(?:const|let|var)\\s+${escaped}\\b`, 'u'),
    new RegExp(`export\\s+type\\s+${escaped}\\b`, 'u'),
    new RegExp(`export\\s+interface\\s+${escaped}\\b`, 'u'),
    new RegExp(`export\\s*\\{[^}]*\\b${escaped}\\b[^}]*\\}`, 'u'),
  ];
  return patterns.some((candidate) => candidate.test(source));
}

test('every name remote.ts imports from its own modules is exported there', () => {
  const problems: string[] = [];
  let checked = 0;
  for (const { specifier, clause } of relativeImports(SOURCE)) {
    if (clause.trim() === '') continue;
    const target = path.resolve(root, 'src', specifier);
    assert.ok(fs.existsSync(target), `${specifier} exists`);
    const targetSource = fs.readFileSync(target, 'utf8');
    const named = /\{([\s\S]*?)\}/u.exec(clause);
    if (named === null) continue;
    for (const binding of bindings(named[1] ?? '')) {
      if (binding.name.length === 0) continue;
      checked += 1;
      if (!exportsName(targetSource, binding.name)) {
        problems.push(`${specifier}: ${binding.name} is imported but not exported`);
      }
    }
  }
  assert.ok(checked > 0, 'the module imports something local');
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('the guard itself recognises an export and a missing name', () => {
  assert.equal(exportsName('export class ApplyRegistry {}', 'ApplyRegistry'), true);
  assert.equal(exportsName('export type Job = { a: 1 };', 'Job'), true);
  assert.equal(exportsName('export const begun = 1;', 'begun'), true);
  assert.equal(exportsName('const hidden = 1;', 'ApplyRegistry'), false);
});
