/**
 * Offline guard for the Remote signature.
 *
 * The typert gateway discovers a source-mode method by reading its JavaScript
 * signature after type stripping, and refuses an object parameter, a default or
 * a rest argument. `overview(request: OverviewRequest = {})` therefore mounts
 * and then fails every call with `gateway/signature-invalid` — a defect that only
 * shows up in a running Host, and fixing it there costs a reload.
 *
 * This test reads the source the way the gateway reads the runtime function:
 * strip the type annotations, keep the parameter names, and require plain
 * identifiers. It runs without the peer packages, so it is part of the normal
 * suite.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(here, '..', 'src', 'remote.ts'), 'utf8');

/** Split a parameter list on the commas that belong to it, not to a generic. */
function splitParameters(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of list) {
    if ('<({['.includes(char)) depth += 1;
    if ('>)}]'.includes(char)) depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim().length > 0) parts.push(current);
  return parts.map((part) => part.trim());
}

/**
 * Read the parameter list the way the gateway sees it at runtime: the type
 * annotation is gone, the name and any default value stay.
 */
function runtimeParameterTexts(list: string): string[] {
  return splitParameters(list).map((part) => {
    let depth = 0;
    let equals = -1;
    for (let index = 0; index < part.length; index += 1) {
      const char = part[index] ?? '';
      if ('<({['.includes(char)) depth += 1;
      else if ('>)}]'.includes(char)) depth -= 1;
      else if (char === '=' && depth === 0) {
        equals = index;
        break;
      }
    }
    const declaration = equals === -1 ? part : part.slice(0, equals);
    const fallback = equals === -1 ? '' : part.slice(equals);
    const withoutType = declaration.replace(/:\s*[\s\S]*$/, '').trim();
    const name = withoutType.endsWith('?') ? withoutType.slice(0, -1).trim() : withoutType;
    return (name + fallback).trim();
  });
}

/** The parameter list of one class method, as written between its parentheses. */
function methodParameters(source: string, method: string): string {
  const pattern = new RegExp(`\\n\\s*${method}\\(([\\s\\S]*?)\\)\\s*:`, 'm');
  const match = pattern.exec(source);
  assert.ok(match !== null, `method ${method} not found`);
  return match[1];
}

test('overview takes plain identifiers, which is what the gateway requires', () => {
  const names = runtimeParameterTexts(methodParameters(SOURCE, 'overview'));
  assert.deepEqual(names, ['preset', 'ledger', 'profile']);
  for (const name of names) assert.match(name, /^[$A-Z_a-z][$\w]*$/u);
});

test('plan takes three plain identifiers, which is what the gateway requires', () => {
  const names = runtimeParameterTexts(methodParameters(SOURCE, 'plan'));
  assert.deepEqual(names, ['preset', 'action', 'value']);
  for (const name of names) assert.match(name, /^[$A-Z_a-z][$\w]*$/u);
});

test('the guard would have caught the object-with-default signature', () => {
  const [runtime] = runtimeParameterTexts('request: OverviewRequest = {}');
  assert.equal(runtime, 'request= {}', 'the type is stripped, the default stays');
  assert.doesNotMatch(runtime, /^[$A-Z_a-z][$\w]*$/u, 'a default must not read as a parameter name');
});

test('destructuring and rest are rejected by the same rule', () => {
  for (const broken of ['{ preset }', '[first]', '...rest']) {
    const [runtime] = runtimeParameterTexts(broken);
    assert.doesNotMatch(runtime, /^[$A-Z_a-z][$\w]*$/u, `${broken} must not pass`);
  }
});

test('the endpoints are declared once each, on the service prototype', () => {
  assert.match(SOURCE, /class DshControlService extends TypertRemoteService/);
  assert.match(SOURCE, /super\(ctx, 'dshControl'\)/);
  assert.equal((SOURCE.match(/markRemoteEndpoint\(DshControlService\.prototype, 'overview'\)/g) ?? []).length, 1);
  assert.equal((SOURCE.match(/markRemoteEndpoint\(DshControlService\.prototype, 'plan'\)/g) ?? []).length, 1);
});

test('the plan endpoint never applies: it goes through the plan bridge only', () => {
  assert.match(SOURCE, /runPlanQuery\(/);
  // The only mention of `--apply` is the comment explaining that it never appears.
  const code = SOURCE.split('\n')
    .filter((line) => !line.trimStart().startsWith('*') && !line.trimStart().startsWith('//'))
    .join('\n');
  assert.doesNotMatch(code, /--apply/);
  assert.doesNotMatch(code, /runCli\(/);
});

test('applyProgress takes no parameters, which is what the gateway requires', () => {
  const names = runtimeParameterTexts(methodParameters(SOURCE, 'applyProgress'));
  assert.deepEqual(names, []);
});

test('applyProgress is declared once, like the other endpoints', () => {
  assert.equal((SOURCE.match(/markRemoteEndpoint\(DshControlService\.prototype, 'applyProgress'\)/g) ?? []).length, 1);
  assert.equal((SOURCE.match(/markRemoteEndpoint\(DshControlService\.prototype, 'applyEdit'\)/g) ?? []).length, 1);
});
