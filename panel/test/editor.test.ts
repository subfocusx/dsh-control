/**
 * The editor screen: what it draws for one preset, and what the switches mean.
 *
 * The screen replaces the "click a row, read a diff" gesture with a grid of
 * switches, so the properties that matter are:
 *
 *   - it is reachable from the section as a second view, not as a modal;
 *   - every switch reflects a fact the Host reported (`deny` patterns, catalogue
 *     state), so the reader never sees "on" for something that is masked;
 *   - changing a switch asks the Host for a fresh plan of the whole batch, and the
 *     summary is the difference, not a list of everything;
 *   - `Применить изменения` is disabled until something actually differs;
 *   - the textual diff is a disclosure, not the main body.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const requireCjs = createRequire(import.meta.url);
const Capabilities = requireCjs('../client/index.js') as {
  textsFor: (locale: string) => Record<string, string>;
  createCapabilities: (react: unknown) => {
    content: (
      state: Record<string, unknown>,
      t: (key: string) => string,
      onRetry?: () => void,
      layout?: string,
      attach?: unknown,
      actions?: Record<string, unknown>,
    ) => unknown;
    editorPanel: (
      state: Record<string, unknown>,
      model: Record<string, unknown>,
      t: (key: string) => string,
      handlers: Record<string, unknown>,
    ) => unknown[];
    serverMasked: (deny: string[], server: string) => boolean;
    summarizeBatch: (
      draft: Record<string, unknown>,
      facts: Record<string, unknown>,
    ) => { on: string[]; off: string[] };
    mcpWholeHidden: (deny: string[]) => boolean;
  };
  serializeTree: (node: unknown, indent?: number) => string;
  diffLines: (diff: string) => { kind: string; text: string }[];
};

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

const component = Capabilities.createCapabilities(stubReact());
const ru = Capabilities.textsFor('ru');
const t = (key: string): string => ru[key] ?? key;

/** A screen model the editor can work on: two presets, two servers, three skills. */
function model(): Record<string, unknown> {
  const preset = (id: string, deny: string[], skills: { name: string; state: string }[]) => ({
    id,
    name: id,
    declared: { toolRows: 4, skills: { assigned: 1, pool: 2, hostProvided: 0 }, mcpPolicy: { label: deny.length > 0 ? 'hidden' : 'none', raw: deny } },
    measured: null,
    mcpAvailability: deny.length > 0 ? 'unverified' : 'available',
    editor: { deny, skills },
  });
  return {
    profile: 'web',
    servers: { enabled: ['bitwarden', 'google-ads'], disabled: ['cloudflare'] },
    ledger: null,
    presets: [
      preset('researcher', ['$mcp'], [
        { name: 'alpha', state: 'masked' },
        { name: 'beta', state: 'enabled' },
        { name: 'gamma', state: 'unavailable' },
      ]),
      preset('chief', ['mcp__bitwarden__*'], [{ name: 'alpha', state: 'enabled' }]),
    ],
  };
}

function handlers(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    onToggleMcp() {},
    onToggleServer() {},
    onToggleSkill() {},
    onSearch() {},
    onEditorPreset() {},
    onOpenConfirm() {},
    onCloseConfirm() {},
    onCancelConfirm() {},
    onReset() {},
    onApply() {},
    onCopyRollback() {},
    onRetry() {},
    onView() {},
    ...overrides,
  };
}

function render(state: Record<string, unknown>, overrides: Record<string, unknown> = {}): string {
  const blocks = component.editorPanel(
    { preset: 'researcher', mcp: null, servers: {}, skills: {}, search: '', phase: 'idle', confirm: false, result: null, error: null, changed: { on: [], off: [] }, ...state },
    model(),
    t,
    handlers(overrides),
  );
  return Capabilities.serializeTree(blocks);
}

/** Every node of a rendered tree, depth first. */
function findNodes(tree: unknown, match: (node: { props?: Record<string, unknown> }) => boolean): { props?: Record<string, unknown> }[] {
  const found: { props?: Record<string, unknown> }[] = [];
  const walk = (node: unknown): void => {
    if (node === null || node === undefined || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const element = node as { props?: Record<string, unknown> };
    if (match(element)) found.push(element);
    const children = element.props?.['children'];
    if (children !== undefined) walk(children);
  };
  walk(tree);
  return found;
}

/* -------------------------------------------------------------- switches */

test('a server switch reads its state from the deny patterns', () => {
  assert.equal(component.mcpWholeHidden(['$mcp']), true);
  assert.equal(component.mcpWholeHidden(['mcp__*']), true);
  assert.equal(component.mcpWholeHidden(['mcp__bitwarden__*']), false);
  assert.equal(component.serverMasked(['mcp__bitwarden__*'], 'bitwarden'), true);
  assert.equal(component.serverMasked(['mcp__bitwarden__*'], 'google-ads'), false);
  assert.equal(component.serverMasked(['$mcp'], 'bitwarden'), true, 'a whole-surface mask covers every server');
  assert.equal(component.serverMasked([], 'bitwarden'), false);
});

test('the editor shows one switch per server and one per skill', () => {
  const text = render({});
  assert.match(text, /\[data-plan=editor\]/u);
  assert.match(text, /\[data-edit-row=server:bitwarden\]/u);
  assert.match(text, /\[data-edit-row=server:google-ads\]/u);
  assert.match(text, /\[data-edit-row=server:cloudflare\]/u);
  assert.match(text, /\[data-edit-row=skill:alpha\]/u);
  assert.match(text, /\[data-edit-row=skill:beta\]/u);
  assert.match(text, /\[data-edit-row=skill:gamma\]/u);
  assert.match(text, /\[data-edit-row=mcp\]/u);
});

test('a masked skill says so, and an unreachable one says "нет в пулах"', () => {
  const text = render({});
  assert.match(text, /скрыт маской/u);
  assert.match(text, /нет в пулах/u);
  assert.match(text, /включён/u);
});

test('the master switch reflects the policy, not the mood', () => {
  const hidden = render({});
  const shown = render({ preset: 'chief' });
  // researcher is denied `$mcp`, chief only one server.
  const mcpRow = (text: string): string => (text.split('\n').filter((line) => line.includes('[data-edit-row=mcp]'))[0] ?? '');
  assert.match(hidden, /\[aria-checked=false\]/u, 'the first switch of a hidden preset is off');
  assert.ok(shown.length > 0);
  assert.ok(mcpRow(hidden).length > 0);
});

test('a changed switch is highlighted and the summary names it', () => {
  const text = render({ skills: { alpha: true }, changed: { on: ['alpha'], off: [] } });
  assert.match(text, /\[data-edit-row=skill:alpha\]\[data-changed=true\]/u);
  assert.match(text, /\[data-edit-summary-on=true\]/u);
  assert.match(text, /alpha/u);
});

test('apply is disabled until something differs', () => {
  const idle = findNodes(component.editorPanel(
    { preset: 'researcher', mcp: null, servers: {}, skills: {}, search: '', phase: 'idle', confirm: false, result: null, error: null, changed: { on: [], off: [] } },
    model(),
    t,
    handlers(),
  ), (node) => node.props?.['data-action'] === 'apply-edit');
  assert.equal(idle.length, 1);
  assert.equal((idle[0]?.props as Record<string, unknown>)['disabled'], true);

  const dirty = findNodes(component.editorPanel(
    { preset: 'researcher', mcp: 'on', servers: {}, skills: {}, search: '', phase: 'idle', confirm: false, result: null, error: null, changed: { on: ['MCP'], off: [] } },
    model(),
    t,
    handlers(),
  ), (node) => node.props?.['data-action'] === 'apply-edit');
  assert.equal((dirty[0]?.props as Record<string, unknown>)['disabled'], false);
});

test('clicking a skill switch reports the name and the wanted value', () => {
  const calls: unknown[] = [];
  const blocks = component.editorPanel(
    { preset: 'researcher', mcp: null, servers: {}, skills: {}, search: '', phase: 'idle', confirm: false, result: null, error: null, changed: { on: [], off: [] } },
    model(),
    t,
    handlers({ onToggleSkill: (key: string, value: boolean) => calls.push([key, value]) }),
  );
  const row = findNodes(blocks, (node) => node.props?.['data-edit-row'] === 'skill:beta')[0];
  const toggle = findNodes(row, (node) => node.props?.['role'] === 'switch')[0];
  assert.ok(toggle !== undefined);
  (toggle?.props?.['onClick'] as () => void)();
  assert.deepEqual(calls, [['skill:beta', false]], 'beta is on, so the click turns it off');
});

test('the confirmation block lists the batch and warns about the backup', () => {
  const text = render({ confirm: true, changed: { on: ['MCP'], off: ['alpha'] } });
  assert.match(text, /\[data-plan=confirm\]/u);
  assert.match(text, /резервная копия/u);
  assert.match(text, /\[data-action=confirm-edit\]/u);
  assert.match(text, /\[data-action=cancel-edit\]/u);
});

test('the result block shows the backup, both sha values and a rollback command', () => {
  const text = render({
    phase: 'done',
    result: { profile: 'web', changedCount: 2, backup: '/home/sfx/.dsh/profiles/web/backups/x', sha256Before: 'a'.repeat(8), sha256After: 'b'.repeat(8) },
  });
  assert.match(text, /\[data-plan=applied\]/u);
  assert.match(text, /\[data-result=backup\]/u);
  assert.match(text, /backups\/x/u);
  assert.match(text, /\[data-action=copy-rollback\]/u);
  assert.match(text, /dsh-control rollback --profile web/u);
});

test('an error keeps the diagnostic block and says the switches went back', () => {
  const text = render({ phase: 'error', error: { code: 'gate-failed', message: 'гейт не пройден' } });
  assert.match(text, /гейт не пройден/u);
  assert.match(text, /\.dcp-error\[role=alert\]/u, 'the failure keeps its own diagnostic block');
  assert.match(text, /\[data-action=apply-edit\]/u, 'the switches are still there, showing the real state');
});

test('the edit diff is a disclosure under the switches', () => {
  const tree = component.content(
    {
      phase: 'ready',
      model: model(),
      error: null,
      view: 'edit',
      editor: { preset: 'researcher', mcp: null, servers: {}, skills: {}, search: '', phase: 'idle', confirm: false, result: null, error: null, changed: { on: [], off: [] } },
      editDiff: { diff: '--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y\n', idempotent: false },
      plan: null,
    },
    t,
    () => undefined,
    'table',
    null,
    handlers(),
  );
  const details = findNodes(tree, (node) => node.props?.['data-plan'] === 'edit-diff');
  assert.equal(details.length, 1, 'the diff is a details block, not the main body');
  const text = Capabilities.serializeTree(tree);
  assert.match(text, /показать, что запишется/u);
  assert.match(text, /\[data-diff-lines=5\]/u, 'five lines: two headers, one hunk, one removal, one addition');
});

test('the section offers both views and nothing else changes', () => {
  const tree = component.content(
    { phase: 'ready', model: model(), error: null, view: 'overview', editor: null, editDiff: null, plan: null },
    t,
    () => undefined,
    'table',
    null,
    handlers(),
  );
  const text = Capabilities.serializeTree(tree);
  assert.match(text, /\[data-action=view-overview\]/u);
  assert.match(text, /\[data-action=view-edit\]/u);
  assert.match(text, /\[aria-selected=true\]/u);
  const calls: string[] = [];
  const editButton = findNodes(tree, (node) => node.props?.['data-action'] === 'view-edit')[0];
  const withSpy = component.content(
    { phase: 'ready', model: model(), error: null, view: 'overview', editor: null, editDiff: null, plan: null },
    t,
    () => undefined,
    'table',
    null,
    handlers({ onView: (name: string) => calls.push(name) }),
  );
  const button = findNodes(withSpy, (node) => node.props?.['data-action'] === 'view-edit')[0];
  assert.ok(editButton !== undefined && button !== undefined);
  (button?.props?.['onClick'] as () => void)();
  assert.deepEqual(calls, ['edit'], 'the switcher asks the section for the editor view');
});

test('the search box narrows the skill list by name', () => {
  const text = render({ search: 'bet' });
  assert.match(text, /\[data-edit-row=skill:beta\]/u);
  assert.doesNotMatch(text, /\[data-edit-row=skill:alpha\]/u);
});

test('the editor never renders the apply button as an active write before a change', () => {
  const text = render({});
  const applyButtons = findNodes(component.editorPanel(
    { preset: 'researcher', mcp: null, servers: {}, skills: {}, search: '', phase: 'idle', confirm: false, result: null, error: null, changed: { on: [], off: [] } },
    model(),
    t,
    handlers(),
  ), (node) => node.props?.['data-action'] === 'apply-edit');
  assert.match(text, /Применить изменения/u);
  assert.equal(applyButtons.length, 1);
  assert.equal((applyButtons[0]?.props as Record<string, unknown>)['disabled'], true);
});

/* ------------------------------------------------------------- summary */

test('the summary is the difference between the switches and the facts', () => {
  const facts = {
    deny: ['mcp__bitwarden__*'],
    skills: [{ name: 'alpha', state: 'masked' }, { name: 'beta', state: 'enabled' }],
  };
  // Nothing touched: nothing to say.
  assert.deepEqual(component.summarizeBatch({ mcp: null, servers: {}, skills: {} }, facts), { on: [], off: [] });
  // MCP is open (only one server is masked), so turning the master off is a change.
  assert.deepEqual(component.summarizeBatch({ mcp: 'off', servers: {}, skills: {} }, facts), { on: [], off: ['MCP'] });
  // Turning it "on" when it already is: not a change.
  assert.deepEqual(component.summarizeBatch({ mcp: 'on', servers: {}, skills: {} }, facts), { on: [], off: [] });
  // The masked server can be opened on its own.
  assert.deepEqual(component.summarizeBatch({ mcp: null, servers: { bitwarden: true }, skills: {} }, facts), { on: ['bitwarden'], off: [] });
  // A masked skill turned on, an enabled skill turned off.
  assert.deepEqual(component.summarizeBatch({ mcp: null, servers: {}, skills: { alpha: true, beta: false } }, facts), {
    on: ['alpha'],
    off: ['beta'],
  });
  // A whole-surface mask makes the master switch the only meaningful one.
  assert.deepEqual(
    component.summarizeBatch({ mcp: null, servers: { bitwarden: true }, skills: {} }, { deny: ['$mcp'], skills: [] }),
    { on: [], off: [] },
    'a server cannot be opened while $mcp covers it',
  );
  assert.deepEqual(
    component.summarizeBatch({ mcp: 'on', servers: {}, skills: {} }, { deny: ['$mcp'], skills: [] }),
    { on: ['MCP'], off: [] },
    'opening the whole surface is the change',
  );
});
