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
    onFilter() {},
    ...overrides,
  };
}

function render(state: Record<string, unknown>, overrides: Record<string, unknown> = {}): string {
  const blocks = component.editorPanel(
    { preset: 'researcher', mcp: null, servers: {}, skills: {}, search: '', filter: 'all', phase: 'idle', confirm: false, result: null, error: null, changed: { on: [], off: [] }, ...state },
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
  const text = render({ filter: 'all' });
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
  const text = render({ filter: 'all' });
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

test('a failed apply keeps the batch, the switches and a persistent failure block', () => {
  const text = render({
    preset: 'researcher',
    mcp: 'on',
    phase: 'error',
    error: {
      code: 'gate-engine-quiet',
      message: 'проверка патча не завершилась: движок не ответил за отведённое время.',
      reasons: ['кандидат: движок не запустился: Error: spawnSync /usr/bin/node ETIMEDOUT'],
      command: 'node /repo/src/cli.ts apply edit --preset researcher --mcp on --format json --apply',
      stderr: 'gate: кандидат: движок не запустился: Error: spawnSync /usr/bin/node ETIMEDOUT',
    },
  });
  // The failure is a block of its own, not a line that disappears with the state.
  assert.match(text, /\[data-plan=failed\]/u);
  assert.match(text, /gate-engine-quiet/u, 'the code is visible');
  assert.match(text, /движок не ответил/u, 'so is the message');
  assert.match(text, /spawnSync \/usr\/bin\/node ETIMEDOUT/u, 'and the reason from the engine');
  assert.match(text, /\[data-failure-command=command\]/u, 'the very command that failed');
  assert.match(text, /\[data-action=retry-apply\]/u, 'a retry that sends the same batch');
  assert.match(text, /\[data-action=copy-apply-command\]/u, 'and a copy for a terminal');
  assert.match(text, /\[data-action=dismiss-error\]/u, 'the block can be dismissed on purpose');
  // The batch is untouched: the master switch and the summary still show it.
  assert.match(text, /\[data-action=toggle-mcp\]\[aria-checked=true\]/u, 'the switch stayed where the reader put it');
  assert.match(text, /\[data-action=apply-edit\]/u, 'and the apply button is still there');
});

test('a written-but-unconfirmed apply offers the rollback, not a retry', () => {
  const text = render({
    preset: 'researcher',
    mcp: 'on',
    phase: 'error',
    unverified: true,
    rollback: 'dsh-control rollback --profile web --to /home/sfx/.dsh/profiles/web/cordis.patch.yml.bak-20261201',
    error: {
      code: 'write-unverified',
      message: 'профиль изменён, но проверка после записи не подтвердила результат',
      reasons: ['sha256 на диске abc не совпал с проверенным def'],
      rollback: 'dsh-control rollback --profile web --to /home/sfx/.dsh/profiles/web/cordis.patch.yml.bak-20261201',
    },
  });
  assert.match(text, /\[data-plan=unverified\]/u);
  assert.match(text, /Записано, но не подтверждено/u);
  assert.match(text, /sha256 на диске/u);
  assert.match(text, /\[data-failure-rollback=rollback\]/u, 'the way back is spelled out');
  assert.match(text, /dsh-control rollback --profile web --to/u);
  assert.doesNotMatch(text, /\[data-action=retry-apply\]/u, 'a retry is the wrong move when the file already changed');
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

/* ------------------------------------------------- response to the review */

test('the badge tells the truth per view: read-only in the overview, write here', () => {
  const overview = Capabilities.serializeTree(component.content(
    { phase: 'ready', model: model(), error: null, view: 'overview', editor: null, editDiff: null, plan: null },
    t, () => undefined, 'table', null, handlers(),
  ));
  assert.match(overview, /\[data-badge=read\]/u);
  assert.match(overview, /Обзор конфигурации и последних замеров/u);
  assert.doesNotMatch(overview, /Запись в профиль/u);

  const edit = Capabilities.serializeTree(component.content(
    { phase: 'ready', model: model(), error: null, view: 'edit', editDiff: null, plan: null,
      editor: { preset: 'researcher', mcp: null, servers: {}, skills: {}, search: '', filter: 'all', phase: 'idle', confirm: false, result: null, error: null, changed: { on: [], off: [] } } },
    t, () => undefined, 'table', null, handlers(),
  ));
  assert.match(edit, /\[data-badge=write\]/u);
  assert.match(edit, /Запись в профиль/u);
  assert.match(edit, /Тумблеры одного пресета/u, 'the editor has its own subtitle');
  assert.doesNotMatch(edit, /Обзор конфигурации и последних замеров/u);
});

test('skills are ordered enabled first, then changed, then masked, then unreachable', () => {
  const text = render({
    filter: 'all',
    skills: { alpha: true, gamma: false },
    changed: { on: ['alpha'], off: [] },
  });
  const order = [...text.matchAll(/\[data-edit-row=skill:([a-z-]+)\]/gu)].map((match) => match[1]);
  assert.deepEqual(order, ['alpha', 'beta', 'gamma'], 'changed first, enabled second, then masked/unreachable by name');
});

test('the skills header counts what is on and the chips carry the numbers', () => {
  const text = render({ filter: 'all' });
  assert.match(text, /включено 1 из 3/u);
  assert.match(text, /\[data-action=skills-filter\]\[data-edit-filter=on\][\s\S]{0,40}Включённые 1/u);
  assert.match(text, /\[data-edit-filter=all\][\s\S]{0,40}Все 3/u);
  assert.match(text, /\[data-edit-filter=masked\][\s\S]{0,40}Скрытые 1/u);
});

test('the default lens is "enabled": masked skills stay out until asked for', () => {
  const onOnly = render({ filter: 'on' });
  assert.match(onOnly, /\[data-edit-row=skill:beta\]/u);
  assert.doesNotMatch(onOnly, /\[data-edit-row=skill:alpha\]/u);
  assert.match(onOnly, /\[data-edit-filter=on\]\[aria-pressed=true\]/u);
});

test('a search looks through the whole catalogue, not just the shown lens', () => {
  const text = render({ filter: 'on', search: 'gam' });
  assert.match(text, /\[data-edit-row=skill:gamma\]/u, 'an unreachable skill is found by name');
  assert.doesNotMatch(text, /\[aria-pressed=true\]/u, 'a search is not a chip');
});

test('an enabled skill reads green, a masked one neutral, an unreachable one muted', () => {
  const text = render({ filter: 'all' });
  const rowOf = (name: string): string => text.split('\n').filter((line) => line.includes(`[data-edit-row=skill:${name}]`))[0] ?? '';
  assert.ok(rowOf('beta').length > 0);
  assert.match(text, /dcp-editState\.dcp-on\[[^\]]*\]?\s*[\s\S]{0,200}?включён/u);
  assert.match(text, /dcp-editState\.dcp-off\[[^\n]*data-edit-state=off\]/u);
  assert.match(text, /dcp-editState\.dcp-muted\[[^\n]*data-edit-state=muted\]/u);
});

test('with MCP on, servers are active switches that start green', () => {
  // chief has one server masked in its policy, the rest are open.
  const text = render({ preset: 'chief', filter: 'all' });
  const switchOf = (server: string): string => text.split('\n').filter((line) => line.includes(`[data-edit-key=server:${server}]`))[0] ?? '';
  assert.match(switchOf('bitwarden'), /aria-checked=false/u, 'masked in the policy: the switch is off');
  assert.match(text, /скрыт политикой/u);
  assert.match(switchOf('google-ads'), /aria-checked=true/u, 'nothing masks it: the switch is on');
  assert.match(text, /доступен/u);
  assert.match(switchOf('cloudflare'), /\[disabled\]/u);
  assert.match(text, /выключен в mcp-manager/u);
  assert.doesNotMatch(text, /сначала включи MCP целиком/u, 'MCP is on, so nothing is blocked');
});

test('with MCP off, the server switches explain themselves instead of lying', () => {
  const text = render({ preset: 'researcher', filter: 'all' });
  assert.match(text, /сначала включи MCP целиком/u);
  const bitwarden = text.split('\n').filter((line) => line.includes('[data-edit-key=server:bitwarden]'))[0] ?? '';
  assert.match(bitwarden, /\[disabled\]/u, 'blocked while MCP itself is masked');
});

test('the summary and the apply button sit in a pinned footer', () => {
  const blocks = component.editorPanel(
    { preset: 'researcher', mcp: 'on', servers: {}, skills: {}, search: '', filter: 'all', phase: 'idle', confirm: false, result: null, error: null, changed: { on: ['MCP'], off: [] }, mcpChanged: true },
    model(), t, handlers(),
  );
  const footers = findNodes(blocks, (node) => node.props?.['data-edit-footer'] === 'summary');
  assert.equal(footers.length, 1, 'one footer holds both the summary and the button');
  const inside = Capabilities.serializeTree(footers[0]);
  assert.match(inside, /\[data-edit-summary=changes\]/u);
  assert.match(inside, /\[data-action=apply-edit\]/u);
  assert.doesNotMatch(inside, /\[disabled\]/u, 'enabled, so the reader can act without scrolling');
});

test('turning the master on opens every unmasked server at once', () => {
  // The file still says `$mcp`; the wish says "open MCP". The server switches
  // must follow the wish, otherwise the screen shows "hidden by you" for every
  // server the moment the reader opens the whole surface.
  const text = Capabilities.serializeTree(component.editorPanel(
    { preset: 'researcher', mcp: 'on', servers: {}, skills: {}, search: '', filter: 'all', phase: 'idle', confirm: false, result: null, error: null, changed: { on: ['MCP'], off: [] }, mcpChanged: true },
    model(), t, handlers(),
  ));
  const switchOf = (server: string): string => text.split('\n').filter((line) => line.includes(`[data-edit-key=server:${server}]`))[0] ?? '';
  assert.match(switchOf('bitwarden'), /aria-checked=true/u, 'opening the surface opens this server too');
  assert.match(text, /доступен/u);
  assert.doesNotMatch(text, /скрыт вами/u);
  assert.doesNotMatch(text, /сначала включи MCP целиком/u);
});

test('one server switched off by the reader says exactly that', () => {
  // chief: MCP is open, one server is masked in the policy. The reader opens that
  // server and closes another one, so both reasons have to be distinguishable.
  const text = Capabilities.serializeTree(component.editorPanel(
    { preset: 'chief', mcp: null, servers: { bitwarden: false, 'google-ads': false }, skills: {}, search: '', filter: 'all', phase: 'idle', confirm: false, result: null, error: null, changed: { on: [], off: ['google-ads'] }, mcpChanged: false },
    model(), t, handlers(),
  ));
  const switchOf = (server: string): string => text.split('\n').filter((line) => line.includes(`[data-edit-key=server:${server}]`))[0] ?? '';
  assert.match(text, /скрыт вами/u, 'the reason is the switch, not the policy');
  assert.match(switchOf('google-ads'), /aria-checked=false/u);
  assert.match(text, /\[data-changed=true\]/u, 'the row the reader touched is marked');
});

/* ------------------------------------------------- the overview is a table */

test('the overview holds the table and nothing else: no plan block, no selectors', () => {
  const text = Capabilities.serializeTree(component.content(
    { phase: 'ready', model: model(), error: null, view: 'overview', editor: null, editDiff: null },
    t, () => undefined, 'table', null, handlers(),
  ));
  assert.match(text, /\[data-layout=table\]/u, 'the table is there');
  assert.match(text, /Возможности/u);
  assert.doesNotMatch(text, /\[data-plan=ready\]/u, 'no plan card');
  assert.doesNotMatch(text, /\[data-plan=empty\]/u, 'no empty plan card either');
  assert.doesNotMatch(text, /build-plan/u, 'no build button');
  assert.doesNotMatch(text, /План изменений/u, 'no plan heading');
  assert.doesNotMatch(text, /Только план/u, 'no plan-only badge');
  assert.doesNotMatch(text, /data-plan-select/u, 'no preset/action selectors');
  assert.doesNotMatch(text, /план покажет дифф/u, 'no idle hint');
});

test('the row link is a doorway into the editor for that preset', () => {
  const text = Capabilities.serializeTree(component.content(
    { phase: 'ready', model: model(), error: null, view: 'overview', editor: null, editDiff: null },
    t, () => undefined, 'table', null, handlers(),
  ));
  assert.match(text, /\[data-action=configure-preset\]/u);
  assert.match(text, /\[data-configure-preset=researcher\]/u);
  assert.match(text, /Настроить/u);
  assert.doesNotMatch(text, /План…/u);
  // The accessible name says what it opens, so the link is not just "Настроить".
  assert.match(text, /\[title=Открыть тумблеры пресета researcher\]/u);
});

test('the editor keeps no leftovers from the old plan block', () => {
  const text = render({ preset: 'researcher', filter: 'all' });
  assert.doesNotMatch(text, /План изменений/u);
  assert.doesNotMatch(text, /Только план/u);
  assert.doesNotMatch(text, /Построить план/u);
  assert.doesNotMatch(text, /build-plan/u);
  assert.doesNotMatch(text, /data-plan-select/u);
  assert.match(text, /\[data-plan=editor\]/u);
  assert.match(text, /\[data-edit-footer=summary\]/u);
});

test('the reason for a closed MCP section is stated once, not on every server', () => {
  const text = render({ mcp: 'off' });
  // One visible line under the heading.
  assert.equal((text.match(/^\s+сначала включи MCP целиком$/gmu) ?? []).length, 1, 'one line, not one per row');
  assert.match(text, /\[data-edit-note=servers-blocked\]/u, 'and it is its own note');
  // The rows are a name and a switch: the state cell is empty, the tooltip explains.
  const row = /\[data-edit-row=server:bitwarden\][\s\S]{0,400}/u.exec(text);
  assert.ok(row !== null);
  assert.match(row![0], /\[data-edit-state=off\]>\s*<button\.dcp-switch\[title=сначала включи MCP целиком\]/u,
    'no repeated caption in the row; the switch keeps the reason as a tooltip');
});

test('with MCP on the rows do carry their own state word', () => {
  const text = render({ mcp: 'on' });
  assert.match(text, /\[data-edit-row=server:bitwarden\][\s\S]{0,200}доступен/u);
  assert.doesNotMatch(text, /\[data-edit-note=servers-blocked\]/u, 'no blocking note when nothing blocks');
});

test('the pinned footer is opaque, bordered and inset, and the list clears it', () => {
  const css = Capabilities.css;
  const footer = /\.dcp-editFooter\{([^}]*)\}/u.exec(css)?.[1] ?? '';
  assert.match(footer, /position:sticky/u);
  assert.match(footer, /background:var\(--dsw-alias-surface-primary,Canvas\)/u, 'the container colour, not transparent');
  assert.match(footer, /border-top:1px solid/u, 'a divider above');
  assert.match(footer, /padding:10px 12px/u, 'inner padding');
  assert.match(footer, /margin:4px -12px -10px/u, 'flush with the card edges');
  const list = /\.dcp-editList\{([^}]*)\}/u.exec(css)?.[1] ?? '';
  assert.match(list, /padding-bottom:12px/u, 'the scroll area keeps a gap under its last row');
  assert.match(list, /scroll-padding-bottom:12px/u);
});

test('a running apply says which stage it is on and locks every switch', () => {
  const text = render({
    preset: 'analyst',
    mcp: 'on',
    phase: 'applying',
    stage: { stage: 'gate-schema', attempt: 2, attempts: 3, running: true },
    applyStartedAt: Date.now() - 23_000,
    changed: { on: ['MCP'], off: [] },
  });
  assert.match(text, /\[data-plan=applying\]/u, 'the stage is its own block');
  assert.match(text, /data-stage=gate-schema/u);
  assert.match(text, /Проверяю схему \(попытка 2 из 3\)/u, 'the attempt is spelled out');
  assert.match(text, /прошло 2[0-9] с/u, 'and the elapsed time, so a slow gate reads as work');
  assert.match(text, /\[data-edit-summary=changes\]/u, 'the summary stays where it was');
  // Nothing can be moved while the write runs.
  assert.match(text, /\[disabled\]\[data-action=apply-edit\]\[data-busy=true\]/u, 'the apply button is inert');
  assert.match(text, /Записываю…/u, 'and says what it is doing');
  for (const row of text.match(/<button\.dcp-switch[^\n]*/gu) ?? []) {
    assert.match(row, /\[disabled\]/u, 'every switch is disabled while applying');
  }
});

test('a killed process is shown as an unknown result, without a retry', () => {
  const text = render({
    preset: 'analyst',
    mcp: 'on',
    phase: 'error',
    error: {
      code: 'timeout',
      message: 'применение не ответил за 300 с и был прерван: чем закончилась запись — неизвестно.',
      command: 'node cli.ts apply edit --preset analyst --mcp on --format json --apply --i-know',
    },
  });
  assert.match(text, /Результат неизвестен: timeout/u);
  assert.match(text, /сначала прочитайте его заново/u);
  assert.doesNotMatch(text, /\[data-action=retry-apply\]/u, 'a blind retry after a killed write is wrong');
  assert.match(text, /\[data-action=refresh-overview\]/u, 'reading the profile is the way to find out');
  assert.match(text, /\[data-action=copy-apply-command\]/u);
});

test('a busy slot is reported, not queued', () => {
  const text = render({
    preset: 'analyst',
    mcp: 'on',
    phase: 'error',
    error: { code: 'apply-busy', message: 'применение уже идёт: дождитесь его окончания, второй процесс не запускается' },
  });
  assert.match(text, /Применение не удалось: apply-busy/u);
  assert.match(text, /сейчас уже идёт другое применение/u);
  assert.doesNotMatch(text, /\[data-action=retry-apply\]/u);
});

test('while the write runs there is no cancel, because there is nothing to cancel', () => {
  const busyScreen = render({
    preset: 'analyst',
    mcp: 'on',
    phase: 'applying',
    stage: { stage: 'gate-schema', attempt: 1, attempts: 3, running: true },
    applyStartedAt: Date.now() - 12_000,
    stageStartedAt: Date.now() - 11_000,
    changed: { on: ['MCP'], off: [] },
  });
  assert.doesNotMatch(busyScreen, /data-action=reset-edit/u, 'no cancel while applying');
  assert.doesNotMatch(busyScreen, /Отмена|Cancel/u, 'and not even as inert text');
  const buttons = busyScreen.match(/<button\.dcp-[^\n]*/gu) ?? [];
  const footerButtons = buttons.filter((line) => /apply-edit|reset-edit|confirm-edit/u.test(line));
  assert.equal(footerButtons.length, 1, `the footer offers exactly one button, got ${footerButtons.join(' / ')}`);
  assert.match(footerButtons[0] ?? '', /\[disabled\]\[data-action=apply-edit\]/u, 'and it is inert');
  assert.match(busyScreen, /Записываю…/u, 'the one button says what it is doing');

  // The calm state keeps it: it drops an unstarted batch, which is a real action.
  const calm = render({ preset: 'analyst', mcp: 'on', phase: 'idle', changed: { on: ['MCP'], off: [] } });
  assert.match(calm, /\[data-action=reset-edit\]/u, 'cancel returns when nothing is running');
  // ... but not with an empty batch, where it would do nothing either.
  const empty = render({ preset: 'analyst', mcp: 'on', phase: 'idle', changed: { on: [], off: [] } });
  assert.doesNotMatch(empty, /data-action=reset-edit/u);
});

test('the two halves of the batch never share a line', () => {
  const half = render({ preset: 'analyst', mcp: 'on', phase: 'idle', changed: { on: ['MCP'], off: [] } });
  assert.match(half, /\[data-edit-summary-row=on\]/u, 'each half is its own row');
  assert.match(half, /\[data-edit-summary-row=off\]/u);
  const lines = half.split('\n');
  const onRow = lines.findIndex((line) => line.includes('[data-edit-summary-row=on]'));
  const offRow = lines.findIndex((line) => line.includes('[data-edit-summary-row=off]'));
  assert.ok(onRow >= 0 && offRow > onRow, 'the enabled half comes first');
  // The empty half says "—" next to its own label, on its own line.
  const offBlock = lines.slice(offRow, offRow + 8).join('\n');
  assert.match(offBlock, /будет выключено:/u);
  assert.match(offBlock, /—/u);
  assert.doesNotMatch(lines[onRow] ?? '', /будет выключено/u, 'the labels do not pile up on one row');
});

test('the stage shows its own seconds next to the total', () => {
  const screen = render({
    preset: 'analyst',
    mcp: 'on',
    phase: 'applying',
    stage: { stage: 'gate-schema', attempt: 2, attempts: 3, running: true },
    applyStartedAt: Date.now() - 70_000,
    stageStartedAt: Date.now() - 59_000,
    changed: { on: ['MCP'], off: [] },
  });
  assert.match(screen, /\[data-stage-seconds=true\]/u, 'the step has a clock of its own');
  assert.match(screen, /этот этап: 59 с/u);
  assert.match(screen, /\[data-stage-elapsed=true\]/u, 'and the total is still there');
  assert.match(screen, /прошло 70 с/u);
});
