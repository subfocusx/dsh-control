import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  JsExpr,
  YamlError,
  displayTag,
  isJsExpr,
  parseCordisYaml,
} from '../src/lib/yaml.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): string => path.join(here, 'fixtures', name);

test('!!js stays a raw marker and is never evaluated', () => {
  const text = [
    '- id: row',
    '  disabled: !!js ctx.get("x")',
    '  config:',
    '    root: !!js >-',
    "      process.env.HOME || '/tmp'",
  ].join('\n');
  const parsed = parseCordisYaml(text);
  const row = (parsed.value as Record<string, unknown>[])[0];
  assert.ok(isJsExpr(row.disabled));
  assert.equal((row.disabled as JsExpr).source, 'ctx.get("x")');
  const config = row.config as Record<string, unknown>;
  assert.ok(isJsExpr(config.root));
  assert.equal((config.root as JsExpr).source, "process.env.HOME || '/tmp'");
  assert.deepEqual(parsed.unknownTags, []);
});

test('an unknown tag keeps its raw scalar and is reported', () => {
  const parsed = parseCordisYaml('a: !custom-ref ref-1\n');
  assert.deepEqual(parsed.value, { a: 'ref-1' });
  assert.equal(parsed.unknownTags.length, 1);
  assert.equal(displayTag(parsed.unknownTags[0].tag), '!custom-ref');
  assert.equal(parsed.unknownTags[0].line, 1);
  // The reported column is the position of the tagged node, not the tag itself.
  assert.equal(typeof parsed.unknownTags[0].column, 'number');
});

test('unknownTags: error rejects an unknown tag with a position', () => {
  assert.throws(
    () => parseCordisYaml('a: 1\nb: !weird x\n', { unknownTags: 'error', label: 'fixture.yml' }),
    (error: unknown) => {
      assert.ok(error instanceof YamlError);
      assert.match(error.message, /fixture\.yml: неизвестный YAML-тег/);
      assert.equal(error.line, 2);
      return true;
    },
  );
});

test('broken YAML raises YamlError with a line number', () => {
  const raw = fs.readFileSync(fixture('broken.yml'), 'utf8');
  assert.throws(
    () => parseCordisYaml(raw, { label: 'broken.yml' }),
    (error: unknown) => {
      assert.ok(error instanceof YamlError);
      assert.equal(error.code, 'YAML_PARSE_ERROR');
      assert.match(error.message, /broken\.yml: ошибка разбора YAML/);
      assert.match(error.message, /строка \d+/);
      assert.equal(typeof error.line, 'number');
      return true;
    },
  );
});

test('the js-tag fixture parses with markers and one unknown tag', () => {
  const raw = fs.readFileSync(fixture('tree-js-tags.yml'), 'utf8');
  const parsed = parseCordisYaml(raw);
  const preset = (parsed.value as Record<string, unknown>[])[0];
  const plugins = (preset.config as { plugins: Record<string, unknown>[] }).plugins;
  const skillConfig = plugins[0].config as { customSkillDirs: unknown[] };
  assert.ok(isJsExpr(skillConfig.customSkillDirs[0]));
  const webConfig = plugins[1].config as Record<string, unknown>;
  assert.equal(webConfig.fetch, false);
  assert.equal(webConfig.endpoint, 'ref-1');
  assert.equal(parsed.unknownTags.length, 1);
});
