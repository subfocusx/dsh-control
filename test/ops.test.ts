import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { applyOps, OpError, valueToNode, type WriteOp } from '../src/lib/ops.ts';
import { unifiedDiff } from '../src/lib/diff.ts';
import { parseCordisDocument, parseCordisYaml } from '../src/lib/yaml.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE_TEXT = fs.readFileSync(path.join(here, 'fixtures', 'cordis.patch.web.yml'), 'utf8');

function commentLines(text: string): string[] {
  return text.split('\n').filter((line) => /^\s*#/.test(line));
}

type Plain = Record<string, unknown>;

function parsePlain(text: string): Plain[] {
  return parseCordisYaml(text).value as Plain[];
}

function rowsOf(entry: Plain): Plain[] {
  const insert = entry['insert'];
  return Array.isArray(insert) ? (insert as Plain[]) : [entry];
}

function presetOf(tree: Plain[], id: string): Plain {
  for (const entry of tree) {
    for (const row of rowsOf(entry)) {
      const config = row['config'] as Plain | undefined;
      if (row['name'] === '@deepseek-ai/dsh-agent-preset' && config?.['id'] === id) return row;
    }
  }
  throw new Error(`preset ${id} not found`);
}

function pluginOf(preset: Plain, rowId: string): Plain {
  const search = (value: unknown): Plain | null => {
    if (Array.isArray(value)) {
      for (const entry of value) {
        const found = search(entry);
        if (found !== null) return found;
      }
      return null;
    }
    if (value === null || typeof value !== 'object') return null;
    const record = value as Plain;
    if (record['id'] === rowId && typeof record['name'] === 'string') return record;
    return search(record['plugins']) ?? search(record['config']);
  };
  const found = search(preset);
  if (found === null) throw new Error(`plugin ${rowId} not found`);
  return found;
}

function directPlugins(preset: Plain): Plain[] {
  const config = preset['config'] as Plain;
  return config['plugins'] as Plain[];
}

/** JSON-normalise a parsed document (JsExpr -> {__js}) for structural comparison. */
function normalised(text: string): unknown {
  return JSON.parse(JSON.stringify(parsePlain(text)));
}

function deleteAt(root: unknown, pathSegments: (string | number)[]): void {
  let current = root as Record<string | number, unknown>;
  for (const segment of pathSegments.slice(0, -1)) current = current[segment] as Record<string | number, unknown>;
  delete current[pathSegments[pathSegments.length - 1]];
}

function diffChangedLines(before: string, after: string): string[] {
  return unifiedDiff(before, after)
    .split('\n')
    .filter((line) => (line.startsWith('-') || line.startsWith('+')) && !line.startsWith('---') && !line.startsWith('+++'));
}

function applyOne(op: WriteOp): { text: string; status: string; ok: boolean } {
  const result = applyOps(FIXTURE_TEXT, [op]);
  return { text: result.text, status: result.outcomes[0]?.status ?? 'missing', ok: result.ok };
}

test('setPresetSkillDirs replaces the pool, keeps comments and is idempotent', () => {
  const dirs = ['/synthetic/skill-pools/a', '/synthetic/skill-pools/b'];
  const first = applyOne({ op: 'setPresetSkillDirs', preset: 'researcher', dirs });
  assert.equal(first.ok, true);
  assert.equal(first.status, 'applied');
  assert.match(first.text, /- \/synthetic\/skill-pools\/a\n\s+- \/synthetic\/skill-pools\/b/);
  assert.doesNotMatch(first.text, /- \/synthetic\/skill-pools\/researcher$/m);

  // B2: comments outside the edited node are byte-identical.
  assert.deepEqual(commentLines(first.text), commentLines(FIXTURE_TEXT));

  // B3: only customSkillDirs changed; unknown fields and !!js survive.
  const before = normalised(FIXTURE_TEXT) as Plain[];
  const after = normalised(first.text) as Plain[];
  deleteAt(presetOf(after, 'researcher'), ['config', 'plugins', 1, 'config', 'customSkillDirs']);
  const beforePreset = presetOf(before, 'researcher') as Plain;
  const beforePlugins = directPlugins(beforePreset);
  assert.equal(beforePlugins[1]?.['id'], 'skill-filesystem');
  deleteAt(presetOf(before, 'researcher'), ['config', 'plugins', 1, 'config', 'customSkillDirs']);
  assert.deepEqual(presetOf(after, 'researcher'), beforePreset);

  // The !!js expression is still a raw marker, never evaluated.
  const connection = after.find((entry) => entry['id'] === 'connection') as Plain;
  assert.deepEqual((connection['config'] as Plain)['trustedHosts'], { __js: 'ctx.webStartup.trustedHosts' });

  const second = applyOps(first.text, [{ op: 'setPresetSkillDirs', preset: 'researcher', dirs }]);
  assert.equal(second.ok, true);
  assert.equal(second.outcomes[0]?.status, 'unchanged');
  assert.equal(second.text, first.text);
  assert.equal(unifiedDiff(first.text, second.text), '');
});

test('setPresetSkillDirs creates the skill-filesystem row when the preset has none', () => {
  const removed = applyOps(FIXTURE_TEXT, [{ op: 'removePresetPluginRow', preset: 'coder', row: 'skill-filesystem' }]);
  assert.equal(removed.ok, true);
  assert.doesNotMatch(removed.text, /id: skill-filesystem[\s\S]*?customSkillDirs:\n\s+- \/synthetic\/skill-pools\/coder/);

  const created = applyOps(removed.text, [
    { op: 'setPresetSkillDirs', preset: 'coder', dirs: ['/synthetic/skill-pools/new'] },
  ]);
  assert.equal(created.ok, true);
  assert.equal(created.outcomes[0]?.status, 'applied');
  assert.match(created.text, /id: skill-filesystem\n\s+name: ["']@deepseek-ai\/dsh-skill-filesystem["']/);
  assert.match(created.text, /customSkillDirs:\n\s+- \/synthetic\/skill-pools\/new/);

  const tree = parsePlain(created.text);
  const coder = presetOf(tree, 'coder');
  const skill = pluginOf(coder, 'skill-filesystem');
  assert.deepEqual((skill['config'] as Plain)['customSkillDirs'], ['/synthetic/skill-pools/new']);

  const again = applyOps(created.text, [
    { op: 'setPresetSkillDirs', preset: 'coder', dirs: ['/synthetic/skill-pools/new'] },
  ]);
  assert.equal(again.outcomes[0]?.status, 'unchanged');
});

test('addPresetPluginRow inserts at the requested position, keeps comments, is idempotent', () => {
  const row = {
    id: 'tool-todo',
    name: '@deepseek-ai/dsh-tool-todo',
    config: { allowParallelInProgress: true },
  };
  const first = applyOne({ op: 'addPresetPluginRow', preset: 'coder', row, position: 3 });
  assert.equal(first.ok, true);
  assert.equal(first.status, 'applied');
  assert.match(first.text, /- id: tool-todo\n\s+name: ["']@deepseek-ai\/dsh-tool-todo["']/);
  assert.deepEqual(commentLines(first.text), commentLines(FIXTURE_TEXT));

  const tree = parsePlain(first.text);
  const plugins = directPlugins(presetOf(tree, 'coder'));
  assert.equal(plugins[3]?.['id'], 'tool-todo');
  assert.equal(plugins.length, 5);

  // Removing the added row from the parsed tree yields the original structure.
  const after = normalised(first.text) as Plain[];
  const coderPlugins = directPlugins(presetOf(after, 'coder'));
  coderPlugins.splice(3, 1);
  assert.deepEqual(presetOf(after, 'coder'), presetOf(normalised(FIXTURE_TEXT) as Plain[], 'coder'));

  const second = applyOps(first.text, [{ op: 'addPresetPluginRow', preset: 'coder', row, position: 3 }]);
  assert.equal(second.outcomes[0]?.status, 'unchanged');
  assert.equal(second.text, first.text);
});

test('addPresetPluginRow conflicts instead of silently overwriting a different row', () => {
  const result = applyOps(FIXTURE_TEXT, [
    {
      op: 'addPresetPluginRow',
      preset: 'coder',
      row: { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', config: { timeoutMs: 1 } },
    },
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.outcomes[0]?.status, 'error');
  assert.match(result.outcomes[0]?.message ?? '', /уже есть/);
  assert.equal(result.text, FIXTURE_TEXT);
});

test('setPresetRowConfigField touches only the target field lines', () => {
  const first = applyOne({
    op: 'setPresetRowConfigField',
    preset: 'researcher',
    row: 'tool-web',
    path: 'searchMaxResults',
    value: 7,
  });
  assert.equal(first.ok, true);
  assert.equal(first.status, 'applied');

  const changed = diffChangedLines(FIXTURE_TEXT, first.text);
  assert.equal(changed.length, 2, `expected one removed and one added line, got: ${JSON.stringify(changed)}`);
  assert.match(changed[0] ?? '', /^-.*searchMaxResults: 5$/);
  assert.match(changed[1] ?? '', /^\+.*searchMaxResults: 7$/);
  assert.deepEqual(commentLines(first.text), commentLines(FIXTURE_TEXT));

  const after = normalised(first.text) as Plain[];
  const baseline = normalised(FIXTURE_TEXT) as Plain[];
  deleteAt(pluginOf(presetOf(after, 'researcher'), 'tool-web'), ['config', 'searchMaxResults']);
  deleteAt(pluginOf(presetOf(baseline, 'researcher'), 'tool-web'), ['config', 'searchMaxResults']);
  assert.deepEqual(
    pluginOf(presetOf(after, 'researcher'), 'tool-web'),
    pluginOf(presetOf(baseline, 'researcher'), 'tool-web'),
  );
  // Sibling unknown fields of the same row survive.
  assert.equal(
    ((pluginOf(presetOf(after, 'researcher'), 'tool-fs')['config']) as Plain)['futureFsFlag'],
    'keep-me',
  );

  const second = applyOps(first.text, [
    { op: 'setPresetRowConfigField', preset: 'researcher', row: 'tool-web', path: 'searchMaxResults', value: 7 },
  ]);
  assert.equal(second.outcomes[0]?.status, 'unchanged');
  assert.equal(second.text, first.text);
});

test('setPresetRowConfigField creates a nested path without dropping siblings', () => {
  const result = applyOps(FIXTURE_TEXT, [
    {
      op: 'setPresetRowConfigField',
      preset: 'researcher',
      row: 'tool-fs',
      path: 'limits.bytes',
      value: 1024,
    },
  ]);
  assert.equal(result.ok, true);
  const plain = presetOf(parsePlain(result.text), 'researcher');
  const config = pluginOf(plain, 'tool-fs')['config'] as Plain;
  assert.deepEqual(config['limits'], { bytes: 1024 });
  assert.equal(config['readLimit'], 500);
  assert.equal(config['futureFsFlag'], 'keep-me');
});

test('removePresetPluginRow removes exactly one row and is idempotent', () => {
  const first = applyOne({ op: 'removePresetPluginRow', preset: 'researcher', row: 'tool-web' });
  assert.equal(first.ok, true);
  assert.equal(first.status, 'applied');
  assert.doesNotMatch(first.text, /id: tool-web/);
  assert.deepEqual(commentLines(first.text), commentLines(FIXTURE_TEXT));

  const plugins = directPlugins(presetOf(parsePlain(first.text), 'researcher'));
  assert.deepEqual(
    plugins.map((plugin) => plugin['id']),
    ['persona', 'skill-filesystem', 'tool-skill', 'tool-fs', 'compaction'],
  );

  const second = applyOps(first.text, [{ op: 'removePresetPluginRow', preset: 'researcher', row: 'tool-web' }]);
  assert.equal(second.outcomes[0]?.status, 'unchanged');
  assert.equal(second.text, first.text);
});

test('setSubagentAgentOption edits only the requested agentOptions fields', () => {
  const first = applyOne({
    op: 'setSubagentAgentOption',
    row: 'tool-researcher',
    model: 'synthetic-model-2',
    reasoningEffort: 'high',
  });
  assert.equal(first.ok, true);
  assert.equal(first.status, 'applied');
  assert.match(first.text, /reasoningEffort: high/);
  assert.deepEqual(commentLines(first.text), commentLines(FIXTURE_TEXT));

  const plain = presetOf(parsePlain(first.text), 'chief');
  const config = pluginOf(plain, 'tool-researcher')['config'] as Plain;
  assert.deepEqual(config['agentOptions'], {
    provider: 'synthetic-provider',
    model: 'synthetic-model-2',
    reasoningEffort: 'high',
  });
  assert.equal(config['agentPreset'], 'researcher');

  // The sibling subagent row is untouched.
  const sibling = pluginOf(plain, 'tool-coder')['config'] as Plain;
  assert.deepEqual(sibling['agentOptions'], {
    provider: 'synthetic-provider',
    model: 'synthetic-model',
    reasoningEffort: 'low',
  });

  const second = applyOps(first.text, [
    {
      op: 'setSubagentAgentOption',
      row: 'tool-researcher',
      model: 'synthetic-model-2',
      reasoningEffort: 'high',
    },
  ]);
  assert.equal(second.outcomes[0]?.status, 'unchanged');
  assert.equal(second.text, first.text);
});

test('a missing preset or row is a readable error and leaves the text untouched', () => {
  const missingPreset = applyOps(FIXTURE_TEXT, [
    { op: 'setPresetSkillDirs', preset: 'ghost', dirs: ['/x'] },
  ]);
  assert.equal(missingPreset.ok, false);
  assert.match(missingPreset.outcomes[0]?.message ?? '', /не найден/);
  assert.equal(missingPreset.text, FIXTURE_TEXT);

  const missingRow = applyOps(FIXTURE_TEXT, [
    { op: 'setPresetRowConfigField', preset: 'coder', row: 'ghost', path: 'a', value: 1 },
  ]);
  assert.equal(missingRow.ok, false);
  assert.equal(missingRow.text, FIXTURE_TEXT);

  const missingSubagent = applyOps(FIXTURE_TEXT, [
    { op: 'setSubagentAgentOption', row: 'tool-ghost', model: 'x' },
  ]);
  assert.equal(missingSubagent.ok, false);
  assert.equal(missingSubagent.text, FIXTURE_TEXT);
});

test('an ambiguous preset id is rejected instead of picking one', () => {
  const duplicated = `${FIXTURE_TEXT}\n- insert:\n    - id: preset-dup\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: researcher\n        order: 99\n        plugins: []\n`;
  const result = applyOps(duplicated, [{ op: 'setPresetSkillDirs', preset: 'researcher', dirs: ['/x'] }]);
  assert.equal(result.ok, false);
  assert.match(result.outcomes[0]?.message ?? '', /объявлен 2 раза/);
});

test('an operation after a failed one is not applied', () => {
  const result = applyOps(FIXTURE_TEXT, [
    { op: 'setPresetSkillDirs', preset: 'ghost', dirs: ['/x'] },
    { op: 'setPresetSkillDirs', preset: 'researcher', dirs: ['/x'] },
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.outcomes.length, 1);
  assert.equal(result.outcomes[0]?.status, 'error');
  assert.equal(result.text, FIXTURE_TEXT);
});

test('valueToNode keeps a __js intent value as a !!js expression', () => {
  const doc = parseCordisDocument('- id: x\n  config: {}\n');
  const node = valueToNode(doc, { nested: { __js: 'ctx.some.value' }, list: [1, 'two'] });
  doc.setIn([0, 'config'], node);
  const text = doc.toString();
  assert.match(text, /!!js ctx\.some\.value/);
  const parsed = JSON.parse(JSON.stringify(parseCordisYaml(text).value)) as Plain[];
  assert.deepEqual(parsed[0]?.['config'], { nested: { __js: 'ctx.some.value' }, list: [1, 'two'] });
});

test('addTopLevelPluginRow appends a host row, keeps comments and is idempotent', () => {
  const row = {
    id: 'tool-visibility',
    name: 'dsh-tool-visibility',
    config: { policies: { researcher: { deny: ['$mcp'] } } },
  };
  const first = applyOne({ op: 'addTopLevelPluginRow', row });
  assert.equal(first.ok, true);
  assert.equal(first.status, 'applied');
  assert.match(first.text, /- id: tool-visibility\n\s+name: ["']?dsh-tool-visibility["']?/);
  // B2: every comment of the original file survives.
  assert.deepEqual(commentLines(first.text), commentLines(FIXTURE_TEXT));

  // It is a top-level entry, not a row inside a preset: the last entry of the
  // document is the new row and no preset gained a plugin.
  const before = parsePlain(FIXTURE_TEXT);
  const after = parsePlain(first.text);
  assert.equal(after.length, before.length + 1);
  assert.equal(after[after.length - 1]?.['id'], 'tool-visibility');
  assert.deepEqual(after.slice(0, before.length), before);
  assert.equal(after.some((entry) => entry['insert'] !== undefined && JSON.stringify(entry).includes('tool-visibility')), false);

  const second = applyOps(first.text, [{ op: 'addTopLevelPluginRow', row }]);
  assert.equal(second.ok, true);
  assert.equal(second.outcomes[0]?.status, 'unchanged');
  assert.equal(second.text, first.text);
  assert.equal(unifiedDiff(first.text, second.text), '');
});

test('addTopLevelPluginRow inserts at the requested top-level position', () => {
  const row = { id: 'tool-visibility', name: 'dsh-tool-visibility', config: { policies: {} } };
  const result = applyOps(FIXTURE_TEXT, [{ op: 'addTopLevelPluginRow', row, position: 1 }]);
  assert.equal(result.ok, true);
  const entries = parsePlain(result.text);
  assert.equal(entries[1]?.['id'], 'tool-visibility');
  assert.equal(entries[0]?.['id'], 'agent-default-model');
  assert.deepEqual(commentLines(result.text), commentLines(FIXTURE_TEXT));
});

test('addTopLevelPluginRow treats a row already declared through insert as already there', () => {
  const row = { id: 'tool-visibility', name: 'dsh-tool-visibility', config: { policies: {} } };
  const withInsert = `${FIXTURE_TEXT}\n# Плагин смонтирован вставкой.\n- insert:\n    - id: tool-visibility\n      name: dsh-tool-visibility\n      config:\n        policies: {}\n`;
  const result = applyOps(withInsert, [{ op: 'addTopLevelPluginRow', row }]);
  assert.equal(result.ok, true);
  assert.equal(result.outcomes[0]?.status, 'unchanged');
  assert.equal(result.text, withInsert);

  // A differing config is a conflict, not a silent second row.
  const conflict = applyOps(withInsert, [
    { op: 'addTopLevelPluginRow', row: { ...row, config: { policies: { coder: { deny: ['$mcp'] } } } } },
  ]);
  assert.equal(conflict.ok, false);
  assert.equal(conflict.outcomes[0]?.status, 'error');
  assert.match(conflict.outcomes[0]?.message ?? '', /уже есть на верхнем уровне/);
  assert.equal(conflict.text, withInsert);
});

test('addTopLevelPluginRow keeps unknown fields and !!js of the rest of the file', () => {
  const row = { id: 'tool-visibility', name: 'dsh-tool-visibility' };
  const result = applyOps(FIXTURE_TEXT, [{ op: 'addTopLevelPluginRow', row }]);
  assert.equal(result.ok, true);
  const parsed = normalised(result.text) as Plain[];
  const original = normalised(FIXTURE_TEXT) as Plain[];
  parsed.pop();
  assert.deepEqual(parsed, original);
  // The !!js expression is still a raw marker, never evaluated.
  const connection = parsed.find((entry) => entry['id'] === 'connection') as Plain;
  assert.deepEqual((connection['config'] as Plain)['trustedHosts'], { __js: 'ctx.webStartup.trustedHosts' });
});

test('addTopLevelPluginRow rejects a missing id and a non-list document', () => {
  const noId = applyOps(FIXTURE_TEXT, [{ op: 'addTopLevelPluginRow', row: { name: 'x' } }]);
  assert.equal(noId.ok, false);
  assert.match(noId.outcomes[0]?.message ?? '', /строкового id/);
  assert.equal(noId.text, FIXTURE_TEXT);

  const notAList = applyOps('- id: a\n  config: {}\n...\n', []);
  assert.equal(notAList.ok, true);
  const bad = applyOps('just a scalar\n', [{ op: 'addTopLevelPluginRow', row: { id: 'x' } }]);
  assert.equal(bad.ok, false);
  assert.match(bad.outcomes[0]?.message ?? '', /массивом строк плагинов/);
});

test('OpError is exposed for callers that build their own reports', () => {
  assert.equal(new OpError('X', 'message').code, 'X');
  assert.equal(new OpError('X', 'message').name, 'OpError');
});
