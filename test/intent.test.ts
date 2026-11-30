import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { INTENT_OPS, IntentError, loadIntent, parseIntentValue } from '../src/lib/intent.ts';

const VALID = {
  ops: [
    { op: 'setPresetSkillDirs', preset: 'researcher', dirs: ['/a', '/b'] },
    { op: 'addPresetPluginRow', preset: 'coder', row: { id: 'tool-x', name: '@x/tool-x' }, position: 1 },
    { op: 'addTopLevelPluginRow', row: { id: 'tool-visibility', name: 'dsh-tool-visibility' }, position: 0 },
    { op: 'setPresetRowConfigField', preset: 'coder', row: 'tool-x', path: 'config.a.b', value: 3 },
    { op: 'setTopLevelRowConfigField', row: 'tool-visibility', path: ['policies', 'chief', 'deny'], value: ['$mcp'] },
    { op: 'removeConfigKey', scope: 'top-level', row: 'tool-visibility', path: ['policies', 'chief'] },
    { op: 'removeConfigKey', scope: 'preset', preset: 'coder', row: 'tool-fs', path: 'read' },
    { op: 'removePresetPluginRow', preset: 'coder', row: 'tool-x' },
    {
      op: 'setSubagentAgentOption',
      row: 'tool-researcher',
      provider: 'p',
      model: 'm',
      reasoningEffort: 'low',
    },
  ],
};

function problemsOf(value: unknown): string[] {
  try {
    parseIntentValue(value);
  } catch (error) {
    assert.ok(error instanceof IntentError);
    return error.problems;
  }
  return [];
}

test('a complete intent parses into typed operations', () => {
  const ops = parseIntentValue(VALID);
  assert.equal(ops.length, 9);
  assert.deepEqual(ops[0], { op: 'setPresetSkillDirs', preset: 'researcher', dirs: ['/a', '/b'] });
  assert.deepEqual(ops[2], {
    op: 'addTopLevelPluginRow',
    row: { id: 'tool-visibility', name: 'dsh-tool-visibility' },
    position: 0,
  });
  assert.deepEqual(ops[4], {
    op: 'setTopLevelRowConfigField',
    row: 'tool-visibility',
    path: ['policies', 'chief', 'deny'],
    value: ['$mcp'],
  });
  assert.deepEqual(ops[5], { op: 'removeConfigKey', scope: 'top-level', row: 'tool-visibility', path: ['policies', 'chief'] });
  assert.deepEqual(ops[6], {
    op: 'removeConfigKey',
    scope: 'preset',
    preset: 'coder',
    row: 'tool-fs',
    path: 'read',
  });
  assert.deepEqual(ops[7], { op: 'removePresetPluginRow', preset: 'coder', row: 'tool-x' });
  assert.deepEqual(INTENT_OPS, [
    'setPresetSkillDirs',
    'addPresetPluginRow',
    'addTopLevelPluginRow',
    'setPresetRowConfigField',
    'setTopLevelRowConfigField',
    'removeConfigKey',
    'removePresetPluginRow',
    'setSubagentAgentOption',
  ]);
});

test('the root must be an object with a non-empty ops array', () => {
  assert.match(problemsOf([]).join('\n'), /корень интента/);
  assert.match(problemsOf({}).join('\n'), /"ops" должно быть массивом/);
  assert.match(problemsOf({ ops: [] }).join('\n'), /"ops" пуст/);
  assert.match(problemsOf({ ops: [], extra: 1 }).join('\n'), /неизвестное поле "extra"/);
});

test('an unknown or missing operation is reported with the allowed names', () => {
  assert.match(problemsOf({ ops: [{ op: 'dropDatabase' }] }).join('\n'), /неизвестная операция "dropDatabase"/);
  assert.match(problemsOf({ ops: [{}] }).join('\n'), /отсутствует строковое поле "op"/);
  assert.match(problemsOf({ ops: ['x'] }).join('\n'), /операция должна быть объектом/);
});

test('setPresetSkillDirs validates preset and dirs', () => {
  const problems = problemsOf({ ops: [{ op: 'setPresetSkillDirs', preset: 'researcher' }] }).join('\n');
  assert.match(problems, /"dirs" должно быть массивом строк/);
  assert.match(problemsOf({ ops: [{ op: 'setPresetSkillDirs', preset: 'bad name', dirs: ['/a'] }] }).join('\n'), /некорректное имя пресета/);
  assert.match(
    problemsOf({ ops: [{ op: 'setPresetSkillDirs', preset: 'r', dirs: ['/a', ''] }] }).join('\n'),
    /dirs\[1\] должно быть непустой строкой/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'setPresetSkillDirs', preset: 'r', dirs: ['/a'], extra: 1 }] }).join('\n'),
    /неизвестное поле "extra"/,
  );
});

test('addPresetPluginRow requires id, name and a valid position', () => {
  assert.match(
    problemsOf({ ops: [{ op: 'addPresetPluginRow', preset: 'r', row: { name: 'n' } }] }).join('\n'),
    /row\.id должен быть непустой строкой/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'addPresetPluginRow', preset: 'r', row: { id: 'i' } }] }).join('\n'),
    /row\.name должен быть непустой строкой/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'addPresetPluginRow', preset: 'r', row: { id: 'i', name: 'n' }, position: -1 }] }).join('\n'),
    /position должен быть целым неотрицательным числом/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'addPresetPluginRow', preset: 'r', row: { id: 'i', name: 'n', config: [] } }] }).join('\n'),
    /row\.config должен быть объектом/,
  );
});

test('addTopLevelPluginRow requires an id and validates the position', () => {
  assert.match(
    problemsOf({ ops: [{ op: 'addTopLevelPluginRow', row: { name: 'n' } }] }).join('\n'),
    /row\.id должен быть непустой строкой/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'addTopLevelPluginRow', row: { id: 'i' }, position: 1.5 }] }).join('\n'),
    /position должен быть целым неотрицательным числом/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'addTopLevelPluginRow', row: { id: 'i' }, extra: 1 }] }).join('\n'),
    /неизвестное поле "extra"/,
  );
  // A row without a name is a pure config override and is accepted.
  assert.deepEqual(parseIntentValue({ ops: [{ op: 'addTopLevelPluginRow', row: { id: 'i' } }] }), [
    { op: 'addTopLevelPluginRow', row: { id: 'i' } },
  ]);
});

test('setPresetRowConfigField requires a path and a value', () => {
  assert.match(
    problemsOf({ ops: [{ op: 'setPresetRowConfigField', preset: 'r', row: 'x', path: 'a', value: 1 }] }).join('\n'),
    /^$/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'setPresetRowConfigField', preset: 'r', row: 'x', path: 'a' }] }).join('\n'),
    /отсутствует поле "value"/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'setPresetRowConfigField', preset: 'r', row: 'x', path: 'a..b', value: 1 }] }).join('\n'),
    /пустой сегмент/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'setPresetRowConfigField', preset: 'r', row: 'x', path: [], value: 1 }] }).join('\n'),
    /непустым массивом/,
  );
});

test('setSubagentAgentOption needs at least one option and no unknown keys', () => {
  assert.match(
    problemsOf({ ops: [{ op: 'setSubagentAgentOption', row: 'tool-researcher' }] }).join('\n'),
    /нужен хотя бы один из provider, model, reasoningEffort/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'setSubagentAgentOption', row: 'r', model: '', }] }).join('\n'),
    /должно быть непустой строкой/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'setSubagentAgentOption', row: 'r', model: 'm', temperature: 1 }] }).join('\n'),
    /неизвестное поле "temperature"/,
  );
});

test('all problems are collected in one error', () => {
  const problems = problemsOf({ ops: [{ op: 'x' }, { op: 'setPresetSkillDirs' }] });
  assert.equal(problems.length, 3);
});

test('loadIntent reads a file and explains JSON syntax errors', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-intent-'));
  const good = path.join(dir, 'good.json');
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(good, JSON.stringify(VALID), 'utf8');
  fs.writeFileSync(bad, '{"ops": [', 'utf8');
  try {
    assert.equal(loadIntent(good).length, 9);
    assert.throws(() => loadIntent(bad), (error: unknown) => {
      assert.ok(error instanceof IntentError);
      assert.match(error.message, /не является корректным JSON/);
      return true;
    });
    assert.throws(() => loadIntent(path.join(dir, 'missing.json')), /не удалось прочитать файл интента/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('removeConfigKey needs a scope and a preset only for scope=preset', () => {
  assert.match(
    problemsOf({ ops: [{ op: 'removeConfigKey', scope: 'top-level', preset: 'chief', row: 'r', path: 'a' }] }).join('\n'),
    /поле "preset" допустимо только при scope=preset/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'removeConfigKey', scope: 'preset', row: 'r', path: 'a' }] }).join('\n'),
    /поле "preset" должно быть непустой строкой/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'removeConfigKey', scope: 'row', row: 'r', path: 'a' }] }).join('\n'),
    /"scope" должно быть "preset" или "top-level"/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'removeConfigKey', scope: 'top-level', row: 'r' }] }).join('\n'),
    /поле "path" должно быть строкой/,
  );
});

test('setTopLevelRowConfigField validates its path like a preset row field', () => {
  assert.match(
    problemsOf({ ops: [{ op: 'setTopLevelRowConfigField', row: 'r', value: 1 }] }).join('\n'),
    /поле "path" должно быть строкой/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'setTopLevelRowConfigField', row: 'r', path: '', value: 1 }] }).join('\n'),
    /не должно быть пустым/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'setTopLevelRowConfigField', row: 'r', path: 'a..b', value: 1 }] }).join('\n'),
    /пустой сегмент/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'setTopLevelRowConfigField', row: 'r', path: 'a' }] }).join('\n'),
    /отсутствует поле "value"/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'setTopLevelRowConfigField', row: '', path: 'a', value: 1 }] }).join('\n'),
    /поле "row" должно быть непустой строкой/,
  );
  assert.match(
    problemsOf({ ops: [{ op: 'setTopLevelRowConfigField', row: 'r', path: 'a', value: 1, extra: true }] }).join('\n'),
    /неизвестное поле "extra"/,
  );
});
