/**
 * Layout test of the Capabilities section.
 *
 * The card layout is a decision about the section's own width, not about the
 * window: the Settings modal is narrow even on a wide desktop. These tests pin
 * down three things the screen depends on:
 *
 * - the stylesheet switches on a container query *and* on a measured
 *   `data-layout`, so a browser without container queries still gets cards;
 * - `thead` is hidden by the card rules only, never by the base table rules;
 * - the markup carries one card heading plus exactly three labelled rows per
 *   preset, with labels that are never empty, and both numeric columns carry
 *   the alignment class.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const requireCjs = createRequire(import.meta.url);
const Capabilities = requireCjs('../client/index.js') as {
  css: string;
  textsFor: (locale: string) => Record<string, string>;
  createCapabilities: (
    react: unknown,
    options?: { overviewTimeoutMs?: number },
  ) => {
    CapabilitiesSection: (props: Record<string, unknown>) => unknown;
    content: (
      state: Record<string, unknown>,
      t: (key: string) => string,
      onRetry?: () => void,
      layout?: string,
      attach?: ((node: unknown) => void) | null,
    ) => unknown[];
    css: string;
  };
  serializeTree: (node: unknown, indent?: number) => string;
};

const ru = Capabilities.textsFor('ru');
const t = (key: string): string => ru[key] ?? key;
const css = Capabilities.css;

/** The base rules, i.e. everything outside the card scopes. */
function baseCss(): string {
  const at = css.indexOf('@container');
  const attribute = css.indexOf('[data-layout="cards"]');
  const cuts = [at, attribute].filter((index) => index >= 0);
  return css.slice(0, cuts.length > 0 ? Math.min(...cuts) : css.length);
}

function cardCss(): string {
  const at = css.indexOf('@container');
  return at < 0 ? '' : css.slice(at);
}

function model(): Record<string, unknown> {
  const preset = (id: string, name: string, tools: number, skills: number, mcp: string): unknown => ({
    id,
    name,
    declared: {
      toolRows: 4,
      skills: { assigned: skills, pool: skills, hostProvided: 0 },
      mcpPolicy: { label: mcp === 'policyHidden' ? 'hidden' : 'none', raw: mcp === 'policyHidden' ? ['$mcp'] : [] },
    },
    measured: { tools, skills, tokens: 14626, generatedAt: '2026-11-30T14:41:34.806Z', source: 'session-header' },
    mcpAvailability: mcp === 'policyHidden' ? 'unverified' : mcp,
  });
  return {
    profile: 'web',
    servers: { enabled: ['a'], disabled: ['cloudflare'] },
    ledger: null,
    presets: [
      preset('researcher', 'Researcher', 74, 2, 'policyHidden'),
      preset('coder', 'Coder', 78, 5, 'policyHidden'),
      preset('analyst', 'Analyst', 78, 3, 'policyHidden'),
      preset('tester', 'Tester', 81, 4, 'policyHidden'),
      preset('chief', 'Chief', 229, 7, 'available'),
    ],
  };
}

function mountableReact(): unknown {
  return {
    createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) {
      const merged: Record<string, unknown> = { ...(props ?? {}) };
      if (children.length > 0) merged.children = children.length === 1 ? children[0] : children;
      return { type, props: merged };
    },
    useState(initial: unknown) {
      return [typeof initial === 'function' ? (initial as () => unknown)() : initial, () => undefined];
    },
    useEffect() {
      return undefined;
    },
  };
}

/** Element tree → the `<div class="dcp-body">` node. */
function findBody(node: unknown): Record<string, unknown> | undefined {
  if (node === null || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findBody(child);
      if (found) return found;
    }
    return undefined;
  }
  const element = node as { type?: unknown; props?: Record<string, unknown> };
  if (element.props && String(element.props.className ?? '') === 'dcp-body') return element.props;
  return findBody(element.props?.children);
}

function screen(layout?: string): { text: string; body: Record<string, unknown> } {
  const react = mountableReact();
  const { content } = Capabilities.createCapabilities(react);
  // The editor is the default screen; these tests are about the table, so the
  // view is stated instead of assumed.
  const tree = content({ phase: 'ready', model: model(), error: null, view: 'overview' }, t, () => undefined, layout, null);
  const body = findBody(tree);
  assert.ok(body, 'the section renders its measured body wrapper');
  return { text: Capabilities.serializeTree(tree), body };
}

test('the stylesheet scopes the card layout to the container, not to the window', () => {
  assert.match(css, /\.dcp-body\{container-type:inline-size/u);
  assert.match(css, /@container \(max-width:520px\)/u);
  assert.match(css, /\[data-layout="cards"\] \.dcp-table thead\{?|\[data-layout="cards"\] \.dcp-table thead \{/u);
  assert.doesNotMatch(css, /@media/u, 'no viewport breakpoint is left in the layout');
});

test('thead is hidden by the card rules only', () => {
  assert.doesNotMatch(baseCss(), /thead/u, 'the table layout keeps its header');
  assert.match(cardCss(), /\.dcp-table thead \{ display: none; \}/u);
});

test('the card rules draw a card, not bare cells', () => {
  const cards = cardCss();
  assert.match(cards, /\.dcp-table tbody tr \{ display: flex; flex-direction: column;.*border: 1px solid.*border-radius: 10px/u);
  assert.match(cards, /\.dcp-table tbody td \{ display: grid; grid-template-columns: minmax/u);
  assert.match(cards, /\.dcp-label \{ display: block; \}/u);
  assert.match(cards, /td\.dcp-cardHead \.dcp-label \{ display: none; \}/u);
});

test('numeric columns are aligned and never wrap', () => {
  assert.match(baseCss(), /\.dcp-table th\.dcp-num,\.dcp-table td\.dcp-num\{font-variant-numeric:tabular-nums;\}/u);
  assert.match(baseCss(), /td\.dcp-num \.dcp-fact\{white-space:nowrap;\}/u);
  const { text } = screen('table');
  assert.match(text, /<th\.dcp-num>\s+Инструменты/u);
  assert.match(text, /<td\.dcp-cell\.dcp-num\[data-label=Инструменты\]>/u);
});

test('the table layout keeps its header and four columns', () => {
  const { text, body } = screen('table');
  assert.equal(body['data-layout'], 'table');
  assert.match(text, /<thead>/u);
  assert.match(text, /<th>\s+Пресет/u);
  assert.equal((text.match(/<td\./gu) ?? []).length, 20, 'five presets, four columns each');
});

test('the card layout hides the header and labels all three rows', () => {
  const { text, body } = screen('cards');
  assert.equal(body['data-layout'], 'cards');
  const rows = text.split('<tr[data-preset=').slice(1);
  assert.equal(rows.length, 5, 'one card per preset');
  for (const row of rows) {
    const labels = [...row.matchAll(/<span\.dcp-label>\s+([^\n]+)/gu)].map((match) => match[1]?.trim() ?? '');
    assert.ok(labels.length >= 3, 'the card carries at least its three data labels');
    const values = labels.filter((label) => label.length > 0);
    assert.deepEqual(values.slice(-3), ['Инструменты', 'Скиллы', 'MCP']);
    assert.equal(labels.length, values.length, 'no label is empty');
    assert.match(row, /<td\.dcp-cell\.dcp-cardHead\[data-label=Пресет\]>/u);
    assert.match(row, /<span\.dcp-presetId/u, 'the preset id sits under its name');
    assert.doesNotMatch(row, /<details[^>]*open/u, 'the detail lists stay collapsed');
  }
});

test('nothing is truncated: no ellipsis, no nowrap on secondary lines', () => {
  assert.doesNotMatch(css, /text-overflow/u, 'no truncation rule is left anywhere');
  const nowrap = [...css.matchAll(/([^{}]+)\{[^}]*white-space:nowrap[^}]*\}/gu)].map((match) => (match[1] ?? '').trim());
  assert.deepEqual(nowrap, ['.dcp-table td.dcp-num .dcp-fact'], 'only the measured number may refuse to wrap');
  assert.match(baseCss(), /\.dcp-note\{[^}]*white-space:normal/u);
  assert.match(
    css,
    /\[data-layout="cards"\] \.dcp-note, \[data-layout="cards"\] \.dcp-details>summary \{ white-space: normal; overflow-wrap: anywhere; \}/u,
    'the card layout explicitly allows wrapping',
  );
  const { text } = screen('cards');
  // The plan link's label is `План…` — a deliberate affordance, not truncation,
  // so it is stripped before the rule is applied to everything else.
  assert.doesNotMatch(text.replace(/План…/gu, ''), /…/u, 'no ellipsis character is rendered');
});

test('the rows share one height and keep their numbers on one alignment', () => {
  assert.match(baseCss(), /\.dcp-table tbody td\{height:76px;vertical-align:top;\}/u);
  assert.match(cardCss(), /tbody td \{ height: auto; \}/u, 'cards size themselves');
  assert.match(baseCss(), /\.dcp-table th,\.dcp-table td\{text-align:left;/u, 'header and values align the same way');
});

test('the MCP cell shows short state words and keeps the long form in the tooltip', () => {
  const { text } = screen('table');
  assert.match(text, /<span\.dcp-fact\[title=Скрыт политикой пресета\]>\s+Скрыт политикой/u);
  assert.match(text, /<details\.dcp-details\[title=Записи политики: \$mcp\]>\s+<summary>\s+Записи политики: 1/u);
  assert.match(text, /Выключено серверов: 1/u);
  assert.match(text, /\[data-action=configure-preset\]/u, 'the row offers one doorway into the editor');
  assert.match(text, /Настроить/u, 'and it says what it opens');
  assert.doesNotMatch(text, /План…/u, 'the row carries no plan link any more');
  // Nothing in a row is elided with an ellipsis character.
  assert.doesNotMatch(text, /…/u, 'nothing is elided with an ellipsis character');
});

test('the measured date and the declared line are separate single lines', () => {
  const { text } = screen('table');
  assert.match(text, /Измерено 30\.11 14:41 UTC/u);
  assert.match(text, /4 строк · 14 626 токенов/u);
  assert.match(text, /видно 2 · пул 2 · хост 0/u);
  assert.match(text, /\[title=2026-11-30 14:41 UTC\]/u, 'the full date stays in the tooltip');
});

test('the layout follows the measured container width', () => {
  const slots: unknown[] = [];
  const cleanups: (void | (() => void))[] = [];
  const effects: { index: number; run: () => unknown }[] = [];
  let cursor = 0;
  let tree: unknown;
  let ref: ((node: unknown) => void) | undefined;
  const react = {
    createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) {
      const merged: Record<string, unknown> = { ...(props ?? {}) };
      if (children.length > 0) merged.children = children.length === 1 ? children[0] : children;
      if (typeof merged.ref === 'function') {
        ref = merged.ref as (node: unknown) => void;
        delete merged.ref;
      }
      return { type, props: merged };
    },
    useState(initial: unknown) {
      const index = cursor;
      cursor += 1;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      const set = (next: unknown): void => {
        slots[index] = typeof next === 'function' ? (next as (current: unknown) => unknown)(slots[index]) : next;
      };
      return [slots[index], set];
    },
    useEffect(run: () => unknown) {
      effects.push({ index: cursor, run });
      cursor += 1;
    },
  };

  const { CapabilitiesSection } = Capabilities.createCapabilities(react, { overviewTimeoutMs: 5 });
  const ctx = { get: () => ({ rpc: { call: async () => ({ ok: true, value: { ok: true, value: model() } }) } }) };
  function render(): void {
    cursor = 0;
    tree = CapabilitiesSection({ ctx, t });
  }
  // Mount, hand the ref a 700 px box, then run the effects: the table stays.
  render();
  assert.ok(ref, 'the body wrapper exposes a ref');
  const wide = { getBoundingClientRect: () => ({ width: 700 }) };
  (ref as (node: unknown) => void)(wide);
  for (const effect of effects.splice(0)) cleanups[effect.index] = effect.run() as void | (() => void);
  render();
  assert.equal((findBody(tree) ?? {})['data-layout'], 'table');

  // The same component remounted in a 380 px container must show cards.
  const narrow = { getBoundingClientRect: () => ({ width: 380 }) };
  (ref as (node: unknown) => void)(narrow);
  render();
  assert.equal((findBody(tree) ?? {})['data-layout'], 'cards');
});
