import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseCordisYaml } from '../src/lib/yaml.ts';
import {
  buildPresetReports,
  declarePresets,
  detectOfficeProvider,
  resolvePresetModel,
  createModelIndex,
  OFFICE_PROVIDER,
} from '../src/lib/presets.ts';
import type { Row } from '../src/lib/compose.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): string => path.join(here, 'fixtures', name);

function loadTree(name: string): Row[] {
  const parsed = parseCordisYaml(fs.readFileSync(fixture(name), 'utf8'));
  assert.ok(Array.isArray(parsed.value));
  return parsed.value as Row[];
}

const baseEnv = {
  HOME: '/home/fake',
  DSH_HOME: '/home/fake/.dsh',
  DSH_AGENTS_HOME: '/home/fake/.agents',
};

test('declarePresets finds preset rows in tree order and flattens groups', () => {
  const declarations = declarePresets(loadTree('tree-preset-pool.yml'));
  assert.deepEqual(declarations.map((preset) => preset.id), ['worker', 'chief']);
  const worker = declarations[0];
  assert.equal(worker.name, 'Worker');
  assert.equal(worker.order, 10);
  assert.equal(worker.hasToolSkillRow, true);
  assert.deepEqual(
    worker.toolRows.map((row) => row.name),
    ['@deepseek-ai/dsh-tool-skill', '@deepseek-ai/dsh-tool-fs', '@deepseek-ai/dsh-tool-web'],
  );
  const chief = declarations[1];
  // Rows nested inside `group: true` are part of the preset capability set.
  assert.ok(chief.toolRows.some((row) => row.name === '@deepseek-ai/dsh-tool-subagent'));
});

test('a preset keeps its skill pool and tool flags', () => {
  const tree = loadTree('tree-preset-pool.yml');
  const { presets } = buildPresetReports(tree, {
    managedPresetIds: ['worker'],
    env: baseEnv,
    profile: 'web',
    enginePath: null,
  });
  assert.equal(presets.length, 1);
  const worker = presets[0];
  assert.deepEqual(worker.skills.pool, ['/pools/worker']);
  assert.deepEqual(worker.skills.assigned, []);
  assert.deepEqual(worker.skills.hostProvided, []);
  assert.deepEqual(worker.tools.fsFlags, { read: true, write: false, edit: false });
  assert.equal(worker.tools.web, true);
  assert.equal(worker.tools.count, null);
  assert.equal(worker.enforcement.tools, 'declared');
  assert.equal(worker.enforcement.skills, 'visible');
  assert.ok(worker.notes.some((note) => note.includes('includeDefaultRoots=false')));
  assert.ok(worker.notes.some((note) => note.includes('count=null')));
});

test('model comes from the tool-subagent row that spawns the preset', () => {
  const tree = loadTree('tree-preset-pool.yml');
  const declarations = declarePresets(tree);
  const index = createModelIndex(tree);
  const worker = declarations.find((preset) => preset.id === 'worker');
  assert.ok(worker !== undefined);
  const model = resolvePresetModel(worker, index);
  assert.ok(model !== null);
  assert.deepEqual(
    {
      provider: model.provider,
      model: model.model,
      reasoningEffort: model.reasoningEffort,
      origin: model.origin,
      declaredBy: model.declaredBy,
      agentPreset: model.agentPreset,
      allowedAgentPresets: model.allowedAgentPresets,
    },
    {
      provider: 'test-provider',
      model: 'test-flash',
      reasoningEffort: 'low',
      origin: 'tool-subagent',
      declaredBy: 'tool-worker',
      agentPreset: 'worker',
      allowedAgentPresets: ['worker'],
    },
  );
});

test('a preset nothing spawns falls back to agent-default-model', () => {
  const tree = loadTree('tree-preset-pool.yml');
  const declarations = declarePresets(tree);
  const index = createModelIndex(tree);
  const chief = declarations.find((preset) => preset.id === 'chief');
  assert.ok(chief !== undefined);
  const model = resolvePresetModel(chief, index);
  assert.ok(model !== null);
  assert.equal(model.origin, 'agent-default-model');
  assert.equal(model.declaredBy, 'agent-default-model');
  assert.equal(model.model, 'test-model');
  // chief spawns the worker preset: its rows are reported as spawns of chief.
  assert.deepEqual(model.spawns.map((spawn) => spawn.agentPreset), ['worker']);
});

test('isolation lists the group, its isolate keys and its rows', () => {
  const tree = loadTree('tree-preset-isolation.yml');
  const { presets } = buildPresetReports(tree, {
    managedPresetIds: ['solo'],
    env: baseEnv,
    profile: 'web',
    enginePath: null,
  });
  assert.deepEqual(presets[0].isolation, [
    {
      group: 'compaction',
      isolate: ['compaction', 'toolResultPruner'],
      rows: ['@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-compaction-tool-result-pruner'],
    },
  ]);
});

test('an MCP client row and a restrict expression are reported honestly', () => {
  const tree = loadTree('tree-preset-mcp.yml');
  const { presets } = buildPresetReports(tree, {
    managedPresetIds: ['tester'],
    env: baseEnv,
    profile: 'web',
    enginePath: null,
  });
  const tester = presets[0];
  assert.deepEqual(tester.tools.mcpClients, ['mcp-google']);
  assert.equal(tester.tools.restrict, 'unknown');
  assert.deepEqual(tester.tools.fsFlags, { read: null, write: null, edit: null });
  assert.equal(tester.tools.web, false);
  assert.ok(tester.notes.some((note) => note.includes('runtime-проверки')));
  assert.equal(tester.tools.count, null);
});

test('!!js skill dirs are reported as unresolved instead of guessed', () => {
  const tree = loadTree('tree-js-tags.yml');
  const { presets } = buildPresetReports(tree, {
    managedPresetIds: ['js'],
    env: baseEnv,
    profile: 'web',
    enginePath: null,
  });
  const preset = presets[0];
  assert.deepEqual(preset.skills.pool, []);
  assert.deepEqual(preset.skills.assigned, []);
  assert.ok(preset.notes.some((note) => note.includes('customSkillDirs содержит !!js')));
});

test('shipped presets outside the managed ids are skipped, not invented', () => {
  const tree = loadTree('tree-preset-pool.yml');
  const { presets, skipped, missing } = buildPresetReports(tree, {
    managedPresetIds: ['worker', 'ghost'],
    env: baseEnv,
    profile: 'web',
    enginePath: null,
  });
  assert.deepEqual(presets.map((preset) => preset.id), ['worker']);
  assert.deepEqual(skipped, ['chief']);
  assert.deepEqual(missing, ['ghost']);
});

test('the office provider is absent when its row is absent', () => {
  const office = detectOfficeProvider(loadTree('tree-preset-pool.yml'), baseEnv, 'web', null);
  assert.equal(office.rowId, null);
  assert.deepEqual(office.skills, []);
  assert.equal(office.origin, 'absent');
});

test('the office provider row is detected and its skills stay host-provided', () => {
  const tree = [
    { id: 'skill-office', name: OFFICE_PROVIDER },
    ...loadTree('tree-preset-pool.yml'),
  ] as Row[];
  const { presets } = buildPresetReports(tree, {
    managedPresetIds: ['worker'],
    env: baseEnv,
    profile: 'web',
    enginePath: null,
  });
  const worker = presets[0];
  assert.equal(worker.skills.hostProvided.length, 4);
  assert.equal(worker.skills.sourceCounts[`host:${OFFICE_PROVIDER}`], 4);
  assert.ok(worker.notes.some((note) => note.includes('Host-провайдера')));
});

test('office skill names come from the installed package when it is present', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'presets-office-'));
  try {
    const pkgRoot = path.join(root, 'node_modules', '@deepseek-ai', 'dsh-skill-office');
    for (const name of ['office', 'office-docx', 'office-pptx', 'office-xlsx', 'office-pdf']) {
      fs.mkdirSync(path.join(pkgRoot, 'assets', name), { recursive: true });
      fs.writeFileSync(
        path.join(pkgRoot, 'assets', name, 'SKILL.md'),
        `---\nname: ${name}\ndescription: fixture skill\n---\n\nbody\n`,
        'utf8',
      );
    }
    fs.writeFileSync(path.join(pkgRoot, 'package.json'), JSON.stringify({ name: OFFICE_PROVIDER }), 'utf8');
    const env = { HOME: root, DSH_HOME: path.join(root, '.dsh'), DSH_AGENTS_HOME: path.join(root, '.agents') };
    const tree = [
      { id: 'skill-office', name: OFFICE_PROVIDER },
      ...loadTree('tree-preset-pool.yml'),
    ] as Row[];
    const office = detectOfficeProvider(tree, env, 'web', null);
    assert.equal(office.origin, 'package-assets');
    assert.deepEqual(office.skills, ['office', 'office-docx', 'office-pdf', 'office-pptx', 'office-xlsx']);

    const { presets } = buildPresetReports(tree, { managedPresetIds: ['worker'], env, profile: 'web', enginePath: null });
    // The package set wins, and the difference from the known list is stated.
    assert.deepEqual(presets[0]?.skills.hostProvided, office.skills);
    assert.ok(presets[0]?.notes.some((note) => note.includes('другой набор office-скиллов')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
