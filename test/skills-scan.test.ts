import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  frontmatterBoolean,
  parseFrontmatter,
  parseInvocationPolicy,
  scanSkillRoot,
  scanSkillRoots,
  declaredSkillRoots,
} from '../src/lib/skills-scan.ts';
import { JsExpr } from '../src/lib/yaml.ts';

function makeRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-skills-'));
}

function writeSkill(dir: string, extraFrontmatter = '', body = 'Do the thing.\n'): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    ['---', 'name: ' + path.basename(dir), 'description: A test skill.', extraFrontmatter, '---', '', body]
      .filter((line) => line !== '')
      .join('\n'),
    'utf8',
  );
}

test('discovery is one level: child SKILL.md and root *.md files only', () => {
  const root = makeRoot();
  try {
    writeSkill(path.join(root, 'alpha'));
    // A skill nested two levels deep is not discovered, like the engine.
    writeSkill(path.join(root, 'deep', 'nested'));
    fs.writeFileSync(
      path.join(root, 'flat.md'),
      ['---', 'name: flat', 'description: A flat skill.', '---', '', 'body'].join('\n'),
      'utf8',
    );
    fs.mkdirSync(path.join(root, 'not-a-skill'), { recursive: true });

    const { skills } = scanSkillRoot({ path: root, source: 'custom' });
    assert.deepEqual(skills.map((skill) => skill.name), ['alpha', 'flat']);
    assert.equal(skills[0].source, 'custom');
    assert.equal(skills[0].modelInvocable, true);
    assert.equal(skills[0].userInvocable, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('disable-model-invocation and user-invocable follow the engine rules', () => {
  const root = makeRoot();
  try {
    writeSkill(path.join(root, 'hidden'), 'disable-model-invocation: true');
    writeSkill(path.join(root, 'cli-only'), 'user-invocable: false');
    writeSkill(path.join(root, 'both'), 'disable-model-invocation: yes\nuser-invocable: no');

    const { skills } = scanSkillRoot({ path: root, source: 'custom' });
    const byName = new Map(skills.map((skill) => [skill.name, skill]));
    assert.deepEqual(
      { model: byName.get('hidden')?.modelInvocable, user: byName.get('hidden')?.userInvocable },
      { model: false, user: true },
    );
    assert.deepEqual(
      { model: byName.get('cli-only')?.modelInvocable, user: byName.get('cli-only')?.userInvocable },
      { model: true, user: false },
    );
    assert.deepEqual(
      { model: byName.get('both')?.modelInvocable, user: byName.get('both')?.userInvocable },
      { model: false, user: false },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('invalid frontmatter is skipped with a warning, never guessed', () => {
  const root = makeRoot();
  try {
    fs.mkdirSync(path.join(root, 'no-frontmatter'));
    fs.writeFileSync(path.join(root, 'no-frontmatter', 'SKILL.md'), '# just markdown\n', 'utf8');
    fs.mkdirSync(path.join(root, 'no-description'));
    fs.writeFileSync(
      path.join(root, 'no-description', 'SKILL.md'),
      ['---', 'name: no-description', '---', 'body'].join('\n'),
      'utf8',
    );
    fs.mkdirSync(path.join(root, 'bad-name'));
    fs.writeFileSync(
      path.join(root, 'bad-name', 'SKILL.md'),
      ['---', 'name: Bad Name', 'description: nope', '---', 'body'].join('\n'),
      'utf8',
    );
    writeSkill(path.join(root, 'good'));

    const { skills, warnings } = scanSkillRoot({ path: root, source: 'custom' });
    assert.deepEqual(skills.map((skill) => skill.name), ['good']);
    assert.equal(warnings.length, 3);
    assert.ok(warnings.some((warning) => warning.includes('missing or invalid YAML frontmatter')));
    assert.ok(warnings.some((warning) => warning.includes('requires name and description')));
    assert.ok(warnings.some((warning) => warning.includes('invalid skill name')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a missing root is reported instead of silently empty', () => {
  const result = scanSkillRoots([
    { path: '/definitely/not/here', source: 'custom' },
  ]);
  assert.deepEqual(result.skills, []);
  assert.deepEqual(result.roots, [
    { path: '/definitely/not/here', source: 'custom', exists: false, skills: 0 },
  ]);
});

test('user-dsh roots skip the .system directory', () => {
  const root = makeRoot();
  try {
    fs.mkdirSync(path.join(root, '.system'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.system', 'SKILL.md'),
      ['---', 'name: system-skill', 'description: Internal.', '---', 'body'].join('\n'),
      'utf8',
    );
    writeSkill(path.join(root, 'visible'));
    const all = scanSkillRoot({ path: root, source: 'user-dsh' });
    assert.deepEqual(all.skills.map((skill) => skill.name), ['visible']);
    const kept = scanSkillRoot({ path: root, source: 'user-agents' });
    assert.deepEqual(kept.skills.map((skill) => skill.name), ['system-skill', 'visible']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('frontmatter boolean parsing matches the engine', () => {
  assert.equal(frontmatterBoolean({ 'x': true }, 'x'), true);
  assert.equal(frontmatterBoolean({ 'x': 'yes' }, 'x'), true);
  assert.equal(frontmatterBoolean({ 'x': '0' }, 'x'), false);
  assert.equal(frontmatterBoolean({}, 'x'), undefined);
  assert.throws(() => frontmatterBoolean({ x: 'maybe' }, 'x'), TypeError);
});

test('legacy invocation keys are rejected like the engine does', () => {
  assert.throws(() => parseInvocationPolicy({ modelInvocable: false }), /unsupported/);
  assert.deepEqual(parseInvocationPolicy({ 'disable-model-invocation': true }), {
    modelInvocable: false,
    userInvocable: true,
  });
});

test('parseFrontmatter returns data and body, or null without a block', () => {
  const parsed = parseFrontmatter(['---', 'name: x', 'description: d', '---', '', 'body'].join('\n'));
  assert.ok(parsed !== null);
  assert.deepEqual(parsed.data, { name: 'x', description: 'd' });
  assert.equal(parsed.body.trim(), 'body');
  assert.equal(parseFrontmatter('name: x\n'), null);
  assert.equal(parseFrontmatter('---\nname: [\n---\n'), null);
});

test('declaredSkillRoots separates literal dirs from !!js expressions', () => {
  const declared = declaredSkillRoots({
    includeDefaultRoots: false,
    customSkillDirs: ['/pool/a', new JsExpr('tag:yaml.org,2002:js', "join(baseUrl, 'skills')")],
  });
  assert.deepEqual(declared.custom, ['/pool/a']);
  assert.deepEqual(declared.unresolved, ["join(baseUrl, 'skills')"]);
  assert.equal(declared.includeDefaultRoots, false);
  // Engine default is true when the field is absent.
  assert.equal(declaredSkillRoots({}).includeDefaultRoots, true);
});
