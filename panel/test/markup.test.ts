/**
 * Markup test of the Capabilities section.
 *
 * `require("react")` is replaced by a minimal `createElement`, exactly the seam
 * the browser bundle uses (`require("react")` hits the shell's module table).
 * The resulting element tree is serialised to text, so the assertions read like
 * the screen: which nodes exist, in which order, and what they say.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const requireCjs = createRequire(import.meta.url);
const Capabilities = requireCjs('../client/index.js') as {
  NS: string;
  textsFor: (locale: string) => Record<string, string>;
  mcpStateKey: (preset: unknown) => string;
  formatDate: (iso: string) => string;
  createCapabilities: (react: unknown) => {
    CapabilitiesSection: (props: Record<string, unknown>) => unknown;
    content: (state: Record<string, unknown>, t: (key: string) => string, onRetry?: () => void) => unknown[];
  };
  serializeTree: (node: unknown, indent?: number) => string;
};

/** The smallest React the component needs: `createElement` and two empty hooks. */
function stubReact(): unknown {
  return {
    createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) {
      const merged: Record<string, unknown> = { ...(props ?? {}) };
      if (children.length > 0) merged.children = children.length === 1 ? children[0] : children;
      return { type, props: merged };
    },
    useState(initial: unknown) {
      return [initial, () => undefined];
    },
    useEffect() {
      return undefined;
    },
  };
}

/** A `require` that only answers "react", like the shell's module table. */
function fakeRequire(name: string): unknown {
  if (name === 'react') return stubReact();
  throw new Error(`unexpected require("${name}")`);
}

const React = fakeRequire('react');
const component = Capabilities.createCapabilities(React);
const ru = Capabilities.textsFor('ru');
const t = (key: string): string => ru[key] ?? key;

function measured(tools: number, skills: number, date = '2026-11-30T14:41:34.806Z') {
  return {
    tools,
    skills,
    tokens: 14626,
    generatedAt: date,
    source: { kind: 'session-header', method: 'first request/header', host: 'live dsh.service' },
  };
}

function preset(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: null,
    declared: {
      toolRows: 7,
      skills: { assigned: 2, pool: 1, hostProvided: 4 },
      mcpPolicy: { label: 'none', raw: [] },
    },
    measured: null,
    mcpAvailability: 'unverified',
    ...overrides,
  };
}

const MODEL = {
  profile: 'web',
  generatedAt: '2026-11-30T18:00:00.000Z',
  ledger: { path: '/repo/evidence/measured-latest.json', generatedAt: '2026-11-30T14:41:34.806Z' },
  servers: { enabled: ['bitwarden', 'google-ads'], disabled: ['cloudflare'] },
  presets: [
    preset('researcher', {
      declared: {
        toolRows: 7,
        skills: { assigned: 2, pool: 1, hostProvided: 4 },
        mcpPolicy: { label: 'hidden', raw: ['$mcp'] },
      },
      measured: measured(74, 2),
      mcpAvailability: 'unverified',
    }),
    preset('coder', { measured: measured(78, 5) }),
    preset('analyst', { measured: measured(78, 3) }),
    preset('tester', { measured: measured(81, 4) }),
    preset('chief', { measured: measured(229, 7), mcpAvailability: 'available' })
  ]
};

function render(state: Record<string, unknown>): string {
  return Capabilities.serializeTree(component.content(state, t));
}

test('the section opens with its title, subtitle and the Read-only badge', () => {
  const text = render({ phase: 'ready', model: MODEL, error: null });
  assert.match(text, /<h2\.dcp-title>\n\s+Возможности/);
  assert.match(text, /Обзор конфигурации и последних замеров/);
  // The badge carries its own marker now: the editor view says it writes, the
  // overview stays read-only, and the test can tell them apart.
  assert.match(text, /<span\.dcp-badge\[data-badge=read\]>\n\s+Read-only/);
});

test('the table header names the four columns', () => {
  const text = render({ phase: 'ready', model: MODEL, error: null });
  assert.match(text, /<th\[data-label=]?|<th>/);
  for (const column of ['Пресет', 'Инструменты', 'Скиллы', 'MCP']) {
    assert.ok(text.includes(column), `missing column ${column}`);
  }
});

test('all five presets are on screen, each with its measured number and date', () => {
  const text = render({ phase: 'ready', model: MODEL, error: null });
  for (const id of ['researcher', 'coder', 'analyst', 'tester', 'chief']) {
    assert.ok(text.includes(`[data-preset=${id}]`), `missing row ${id}`);
  }
  assert.equal((text.match(/\[data-preset=/g) ?? []).length, 5);
  assert.ok(text.includes('74'), 'researcher tools');
  assert.ok(text.includes('229'), 'chief tools');
  assert.ok(text.includes('Измерено'), 'measured numbers are labelled');
  assert.ok(text.includes('Измерено 30.11 14:41 UTC'), 'the short measurement date is shown');
  assert.ok(text.includes('[title=2026-11-30 14:41 UTC]'), 'the full date lives in the tooltip');
});

test('declared values sit next to the measured ones as short dense lines', () => {
  const text = render({ phase: 'ready', model: MODEL, error: null });
  assert.ok(text.includes('7 строк'), 'the declared tool rows');
  assert.ok(text.includes('видно 2 · пул 1 · хост 4'), 'the declared skill split');
  assert.ok(text.includes('токенов'), 'the measured token count');
});

test('an empty journal says "Нет замера" for every preset instead of inventing numbers', () => {
  const empty = {
    ...MODEL,
    presets: MODEL.presets.map((entry: Record<string, unknown>) => ({ ...entry, measured: null }))
  };
  const text = render({ phase: 'ready', model: empty, error: null });
  assert.equal((text.match(/Нет замера/g) ?? []).length, 10, 'two measured cells per preset row');
  assert.equal(text.includes('Измерено'), false);
});

test('the MCP cell uses the four agreed states and never says "заблокирован"', () => {
  const text = render({ phase: 'ready', model: MODEL, error: null });
  assert.ok(text.includes('Скрыт политикой пресета'), 'policy-hidden row');
  assert.ok(text.includes('Доступен'), 'measured MCP row');
  assert.ok(text.includes('Не проверено'), 'unverified rows');
  assert.equal(text.includes('заблокирован'), false);

  const allOff = {
    ...MODEL,
    presets: MODEL.presets.map((entry: Record<string, unknown>) => ({
      ...entry,
      declared: { ...(entry.declared as object), mcpPolicy: { label: 'none', raw: [] } },
      measured: null,
      mcpAvailability: 'disabled-globally'
    }))
  };
  const offText = render({ phase: 'ready', model: allOff, error: null });
  assert.ok(offText.includes('Выключен глобально'));
});

test('an error renders a diagnostic block with the code and text, not an empty table', () => {
  const text = render({
    phase: 'error',
    model: null,
    error: { code: 'cli-exit', message: 'check завершился с кодом 2', command: 'node cli.ts check --format json', stderr: 'error: пресет не найден' }
  });
  assert.ok(text.includes('Проверка не удалась: cli-exit'));
  assert.ok(text.includes('check завершился с кодом 2'));
  assert.ok(text.includes('node cli.ts check --format json'));
  assert.ok(text.includes('error: пресет не найден'));
  assert.ok(text.includes('[role=alert]'));
  assert.equal(text.includes('<table'), false);

  const noRetry = render({ phase: 'error', model: null, error: { code: 'x', message: 'y' } });
  assert.ok(noRetry.includes('x'));
});

test('the loading and empty states have their own copy', () => {
  assert.match(render({ phase: 'loading', model: null, error: null }), /Загрузка…/);
  assert.match(render({ phase: 'ready', model: { ...MODEL, presets: [] }, error: null }), /Пресеты не найдены/);
});

test('every state word exists in both locales', () => {
  const keys = ['nav', 'title', 'subtitle', 'readOnly', 'colPreset', 'colTools', 'colSkills', 'colMcp', 'measured', 'notMeasured', 'declared', 'policyHidden', 'disabledGlobally', 'available', 'unverified', 'errorTitle', 'retry'];
  const en = Capabilities.textsFor('en');
  const ru = Capabilities.textsFor('ru');
  for (const key of keys) {
    assert.equal(typeof en[key], 'string', `en.${key}`);
    assert.equal(typeof ru[key], 'string', `ru.${key}`);
  }
  assert.equal(ru.nav, 'Возможности');
  assert.equal(ru.measured, 'Измерено');
  assert.equal(ru.notMeasured, 'Нет замера');
  assert.equal(ru.declared, 'Конфигурация');
  assert.equal(ru.policyHidden, 'Скрыт политикой');
  assert.equal(ru.policyHiddenFull, 'Скрыт политикой пресета');
  assert.equal(ru.disabledGlobally, 'Выключен глобально');
  assert.equal(ru.available, 'Доступен');
  assert.equal(ru.unverified, 'Не проверено');
  assert.equal(Capabilities.textsFor('ru-RU').nav, 'Возможности');
  assert.equal(Capabilities.textsFor('en-US').nav, 'Capabilities');
});

test('the MCP state precedence is policy first, then the Host verdict', () => {
  assert.equal(Capabilities.mcpStateKey({ declared: { mcpPolicy: { label: 'hidden' } }, mcpAvailability: 'available' }), 'policyHidden');
  assert.equal(Capabilities.mcpStateKey({ declared: { mcpPolicy: { label: 'none' } }, mcpAvailability: 'available' }), 'available');
  assert.equal(Capabilities.mcpStateKey({ declared: { mcpPolicy: { label: 'none' } }, mcpAvailability: 'disabled-globally' }), 'disabledGlobally');
  assert.equal(Capabilities.mcpStateKey({ declared: { mcpPolicy: { label: 'none' } }, mcpAvailability: 'unverified' }), 'unverified');
});

test('the component itself renders the header before any data arrives', () => {
  const element = component.CapabilitiesSection({ ctx: { remote: {} }, t });
  const text = Capabilities.serializeTree(element);
  assert.match(text, /Возможности/);
  // The first screen after opening the section is the editor, and the badge says
  // so: this view writes. The table keeps `Read-only` for its own tab.
  assert.match(text, /Запись в профиль/u);
  assert.match(text, /Загрузка…/);
});

test('measurement dates are formatted from the ISO value', () => {
  assert.equal(Capabilities.formatDate('2026-11-30T14:41:34.806Z'), '2026-11-30 14:41 UTC');
  assert.equal(Capabilities.formatDate(''), '');
  assert.equal(Capabilities.formatDate('not-a-date'), 'not-a-date');
});
