/**
 * The plan screen: what the section draws for one Host plan, and what it refuses
 * to draw.
 *
 * Three properties matter and each has its own group below:
 *
 *   - the mapper is honest: an idempotent plan shows "Изменений нет", an empty
 *     diff never renders as a changed plan, and `wouldWrite` is spelled out
 *     instead of inferred from the diff;
 *   - the diff is text: a skill name or a path containing `<script>` stays text,
 *     because the page must not be able to turn a plan into markup;
 *   - the section is not a writer: `Применить` is present only as a disabled
 *     button with an explanation, and no element offers an active apply.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const requireCjs = createRequire(import.meta.url);
const Capabilities = requireCjs('../client/index.js') as {
  textsFor: (locale: string) => Record<string, string>;
  createCapabilities: (react: unknown) => {
    planPanel: (
      state: Record<string, unknown>,
      t: (key: string) => string,
      handlers: Record<string, unknown>,
    ) => unknown;
    content: (
      state: Record<string, unknown>,
      t: (key: string) => string,
      onRetry?: () => void,
      layout?: string,
      attach?: unknown,
      actions?: Record<string, unknown>,
    ) => unknown;
  };
  serializeTree: (node: unknown, indent?: number) => string;
  diffLines: (diff: string) => { kind: string; text: string }[];
  wouldWriteOf: (plan: unknown) => { files: string[]; dirs: string[]; patchLines: number; added: number; removed: number };
  isIdempotentPlan: (plan: unknown) => boolean;
  planCommand: (plan: unknown) => string;
  mcpPlanAction: (preset: unknown) => string;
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

const DIFF = [
  '--- /home/sfx/.dsh/profiles/web/cordis.patch.yml (current)',
  '+++ /home/sfx/.dsh/profiles/web/cordis.patch.yml (planned)',
  '@@ -627,3 +627,6 @@',
  '       tester:',
  '         deny:',
  '           - $mcp',
  '+      chief:',
  '+        deny:',
  '+          - $mcp',
  '',
].join('\n');

function planReport(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    command: 'mcp set',
    readOnly: true,
    profile: 'web',
    patchPath: '/home/sfx/.dsh/profiles/web/cordis.patch.yml',
    live: true,
    target: { preset: 'chief', action: 'mcp-hidden', state: 'hidden', denyBefore: null, denyAfter: ['$mcp'] },
    changes: [{ kind: 'patch', summary: 'появится политика пресета: deny: ["$mcp"]' }],
    diff: DIFF,
    notes: ['прочие записи deny сохранены: researcher'],
    warnings: [],
    ops: [{ op: 'setTopLevelRowConfigField', status: 'applied' }],
    wouldWrite: { files: [], dirs: [], patchLines: 3, added: 3, removed: 0 },
    idempotent: false,
    sha256Before: 'a'.repeat(64),
    sha256After: 'b'.repeat(64),
    ...overrides,
  };
}

function ready(report: Record<string, unknown>, request: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    phase: 'ready',
    request: { preset: 'chief', action: 'mcp-hidden', value: '', ...request },
    report,
    error: null,
  };
}

const handlers = {
  onCopy() {},
  onToggleDiff() {},
  onRetry() {},
  expanded: false,
  copied: false,
};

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

/** A two-preset screen model: one hidden by policy, one with MCP available. */
function liveModel(): { profile: string; servers: { enabled: string[]; disabled: string[] }; ledger: null; presets: Record<string, unknown>[] } {
  const row = (id: string, label: string, availability: string) => ({
    id,
    name: id,
    declared: { toolRows: 4, skills: { assigned: 2, pool: 2, hostProvided: 0 }, mcpPolicy: { label, raw: label === 'hidden' ? ['$mcp'] : [] } },
    measured: { tools: 74, skills: 2, tokens: 14626, generatedAt: '2026-11-30T14:41:34.806Z', source: 'session-header' },
    mcpAvailability: availability,
  });
  return {
    profile: 'web',
    servers: { enabled: ['bitwarden'], disabled: ['cloudflare'] },
    ledger: null,
    presets: [row('researcher', 'hidden', 'unverified'), row('chief', 'none', 'available')],
  };
}

function render(state: Record<string, unknown>): string {
  return Capabilities.serializeTree(component.planPanel(state, t, handlers));
}

/* ---------------------------------------------------------------- mapper */

test('diff lines are classified by their first character and stay text', () => {
  const lines = Capabilities.diffLines(DIFF);
  assert.equal(lines[0]?.kind, 'head');
  assert.equal(lines[2]?.kind, 'hunk');
  assert.deepEqual(
    lines.filter((line) => line.kind === 'add').map((line) => line.text),
    ['+      chief:', '+        deny:', '+          - $mcp'],
  );
  assert.deepEqual(Capabilities.diffLines(''), []);
  assert.deepEqual(Capabilities.diffLines(null as unknown as string), []);
});

test('wouldWrite is read, not invented, and defaults to empty lists', () => {
  assert.deepEqual(Capabilities.wouldWriteOf({ wouldWrite: { files: ['/a'], dirs: ['/b'], patchLines: 3, added: 2, removed: 1 } }), {
    files: ['/a'],
    dirs: ['/b'],
    patchLines: 3,
    added: 2,
    removed: 1,
  });
  assert.deepEqual(Capabilities.wouldWriteOf({}), { files: [], dirs: [], patchLines: 0, added: 0, removed: 0 });
  assert.deepEqual(Capabilities.wouldWriteOf(null), { files: [], dirs: [], patchLines: 0, added: 0, removed: 0 });
});

test('idempotency is decided by the flag, and a missing diff alone is not enough', () => {
  assert.equal(Capabilities.isIdempotentPlan({ idempotent: true, diff: null }), true);
  assert.equal(Capabilities.isIdempotentPlan({ idempotent: false, diff: null }), false, 'the flag wins over the diff');
  assert.equal(Capabilities.isIdempotentPlan(null), false);
});

test('the MCP action follows the state the table already shows', () => {
  assert.equal(Capabilities.mcpPlanAction({ declared: { mcpPolicy: { label: 'hidden' } } }), 'mcp-available');
  assert.equal(Capabilities.mcpPlanAction({ declared: { mcpPolicy: { label: 'none' } } }), 'mcp-hidden');
});

test('the copied command is the CLI line for this very plan', () => {
  assert.equal(Capabilities.planCommand({ target: { preset: 'chief', action: 'mcp-hidden' } }), 'dsh-control mcp set --preset chief --state hidden');
  assert.equal(
    Capabilities.planCommand({ target: { preset: 'coder', action: 'skill-grant', skill: 'alpha-skill' } }),
    'dsh-control skills grant --preset coder --skill alpha-skill',
  );
  assert.equal(
    Capabilities.planCommand({ target: { preset: 'coder', action: 'skill-catalog', add: ['/tmp/skills'] } }),
    'dsh-control skills catalog --preset coder --add /tmp/skills',
  );
  assert.equal(Capabilities.planCommand({ target: { action: 'nope' } }), '');
});

/* ---------------------------------------------------------------- markup */

test('a ready plan shows its title, the change, the diff and the disabled apply', () => {
  const text = render(ready(planReport()));
  assert.match(text, /План: закрыть MCP для chief/);
  assert.match(text, /Только план/);
  assert.match(text, /Что изменится/);
  assert.match(text, /появится политика пресета/);
  assert.match(text, /Дифф патча/);
  assert.match(text, /dcp-diffAdd/);
  assert.match(text, /dcp-diffHunk/);
  assert.match(text, /На диске появится/);
  assert.match(text, /ничего — меняется только патч/);
  assert.match(text, /строк патча: 3/);
  assert.match(text, /Применить/);
  assert.match(text, /\[disabled\]/, 'the apply button is disabled');
  assert.match(text, /применение появится на следующем шаге/);
  assert.match(text, /Скопировать команду/);
});

test('an active apply button never appears, and the disabled one says why', () => {
  const lines = render(ready(planReport())).split('\n');
  const buttonIndex = lines.findIndex((line) => /data-action=apply/.test(line));
  assert.ok(buttonIndex >= 0, 'the disabled apply button exists');
  assert.match(lines[buttonIndex] ?? '', /\[disabled\]/);
  assert.match(lines[buttonIndex] ?? '', /title=применение появится на следующем шаге/);
  assert.equal(lines.filter((line) => /data-action=apply/.test(line)).length, 1, 'only one apply affordance');

  // Its label is a text child of that button, so every "Применить" line must sit
  // deeper than the button line — nothing else may offer to write.
  const indent = (line: string): number => line.length - line.trimStart().length;
  for (const [index, line] of lines.entries()) {
    if (!/Применить/.test(line)) continue;
    assert.equal(index > buttonIndex, true, `"Применить" outside the disabled button: ${line}`);
    assert.equal(indent(line) > indent(lines[buttonIndex] ?? ''), true, `"Применить" is not the button's label: ${line}`);
  }
});

test('an idempotent plan shows the badge and no diff block', () => {
  const text = render(
    ready(
      planReport({ diff: null, changes: [], idempotent: true, wouldWrite: { files: [], dirs: [], patchLines: 0, added: 0, removed: 0 } }),
    ),
  );
  assert.match(text, /\[data-plan-badge=idempotent\]/);
  assert.match(text, /Изменений нет/);
  assert.doesNotMatch(text, /Дифф патча/);
  assert.match(text, /\[data-plan=empty\]/);
});

test('warnings and notes are separate lists, and the warning block is counted', () => {
  const text = render(
    ready(
      planReport({
        warnings: ['пул объявлен вне цели правки: entry заменяется'],
        notes: ['прочие записи deny сохранены: researcher'],
      }),
    ),
  );
  assert.match(text, /Предупреждения/);
  assert.match(text, /\[data-plan-warnings=1\]/);
  assert.match(text, /\.dcp-warn\.dcp-warnItem/);
  assert.match(text, /пул объявлен вне цели правки/);
  assert.match(text, /Примечания/);
  assert.match(text, /прочие записи deny сохранены/);
  assert.equal(text.indexOf('Предупреждения') < text.indexOf('Примечания'), true, 'warnings come first');
});

test('a diff with removals colours them as removals', () => {
  const text = render(
    ready(
      planReport({
        diff: '--- a\n+++ b\n@@ -1 +1 @@\n-      chief:\n+      analyst:\n',
        target: { preset: 'chief', action: 'mcp-available' },
      }),
      { action: 'mcp-available' },
    ),
  );
  assert.match(text, /dcp-diffDel/);
  assert.match(text, /dcp-diffAdd/);
  assert.match(text, /План: открыть MCP для chief/);
});

test('what appears on disk is listed from wouldWrite, files and directories alike', () => {
  const text = render(
    ready(
      planReport({
        target: { preset: 'coder', action: 'skill-grant', skill: 'alpha-skill' },
        wouldWrite: {
          files: ['/tmp/copy/skill-pools/coder/alpha-skill/SKILL.md'],
          dirs: ['/tmp/copy/skill-pools/coder/alpha-skill'],
          patchLines: 1,
          added: 1,
          removed: 0,
        },
      }),
      { preset: 'coder', action: 'skill-grant', value: 'alpha-skill' },
    ),
  );
  assert.match(text, /\[data-plan-disk=2\]/);
  assert.match(text, /skill-pools\/coder\/alpha-skill\/SKILL\.md/);
  assert.match(text, /строк патча: 1/);
  assert.match(text, /План: дать скилл для coder/);
});

test('a plan error uses the same diagnostic block, with its code and text', () => {
  const text = render({
    phase: 'error',
    request: { preset: 'coder', action: 'skill-grant', value: 'ghost' },
    report: null,
    error: { code: 'cli-exit', message: 'скилл "ghost" не найден', command: 'node cli.ts skills grant …' },
  });
  assert.match(text, /План: дать скилл для coder/);
  assert.match(text, /\[role=alert\]/);
  assert.match(text, /cli-exit/);
  assert.match(text, /скилл "ghost" не найден/);
  assert.match(text, /Повторить/);
});

test('a write-forbidden refusal is shown as an error, not as a plan', () => {
  const text = render({
    phase: 'error',
    request: { preset: 'chief', action: 'mcp-hidden', value: '--apply' },
    report: null,
    error: { code: 'write-forbidden', message: 'панель планирует, но не пишет: поле "value" содержит write-флаг "--apply"' },
  });
  assert.match(text, /write-forbidden/);
  assert.match(text, /не пишет/);
});

test('the diff is text: markup inside a plan cannot become markup on screen', () => {
  const hostile = planReport({
    diff: '--- a\n+++ b\n@@ -1 +1 @@\n-old\n+<script>alert(1)</script>\n+& <b>\n',
    target: { preset: 'chief', action: 'mcp-hidden' },
  });
  const text = render(ready(hostile));
  assert.match(text, /<script>alert\(1\)<\/script>/, 'the angle brackets are part of the text');
  assert.doesNotMatch(text, /type=script/);
  assert.equal(text.includes('<b>'), true);
  // The serialiser prints elements as `<type...>`, a text node keeps its indent only.
  const diffLine = text.split('\n').find((line) => line.includes('<script>alert(1)'));
  assert.ok(diffLine !== undefined);
  assert.doesNotMatch(diffLine.trimStart(), /^</, 'a diff line is a text node, not an element');
});

test('the section renders the plan block under the table', () => {
  const model = {
    profile: 'web',
    servers: { enabled: [], disabled: [] },
    ledger: null,
    presets: [
      {
        id: 'chief',
        name: 'Chief',
        declared: { toolRows: 2, skills: { assigned: 3, pool: 3, hostProvided: 0 }, mcpPolicy: { label: 'none', raw: [] } },
        measured: { tools: 229, skills: 7, tokens: 14626, generatedAt: '2026-11-30T14:41:34.806Z', source: 'session-header' },
        mcpAvailability: 'available',
      },
    ],
  };
  const text = Capabilities.serializeTree(
    component.content({ phase: 'ready', model, error: null, plan: ready(planReport()) }, t, () => {}, 'table', null, {
      onPlan() {},
      onDraft() {},
      draftOf: () => '',
    }),
  );
  assert.match(text, /dcp-table/);
  const link = text.split('\n').find((line) => line.includes('dcp-planLink'));
  assert.ok(link !== undefined, 'the row carries one compact link');
  assert.match(link, /\[data-plan-open=chief\]/);
  assert.match(link, /\[data-action=open-plan\]/);
  assert.equal((text.match(/data-action=open-plan/g) ?? []).length, 1, 'exactly one link per row');
  assert.doesNotMatch(text, /data-skill-input/, 'no inputs in the rows');
  assert.doesNotMatch(text, /data-action=skill-grant/, 'no skill buttons in the rows');
  assert.match(text, /План: закрыть MCP для chief/, 'and the plan block is below');
  assert.match(text, /\[data-plan-select=preset\]/, 'the block owns the preset selector');
  assert.match(text, /\[data-plan-select=action\]/, 'and the action selector');
  assert.match(text, /\[data-action=build-plan\]/, 'and the build button');
  assert.equal(text.indexOf('dcp-table') < text.indexOf('dcp-plan'), true);
});

test('clicking the row link calls the handler with that preset, and never throws', () => {
  const model = liveModel();
  const seen: string[] = [];
  const tree = component.content({ phase: 'ready', model, error: null }, t, () => {}, 'table', null, {
    onOpen: (preset: string) => seen.push(preset),
  });
  const links = findNodes(tree, (node) => node.props?.['data-action'] === 'open-plan');
  assert.equal(links.length, model.presets.length, 'one link per row');
  const researcherLink = links.find((node) => node.props?.['data-plan-open'] === 'researcher');
  assert.ok(researcherLink !== undefined);
  const click = researcherLink.props?.['onClick'] as () => void;
  assert.equal(typeof click, 'function');
  click();
  assert.deepEqual(seen, ['researcher'], 'the handler receives the row preset id');
});

test('the section wires every handler the markup can ask for', () => {
  // The handlers the component itself passes down; a new one that the section
  // forgets to forward is exactly the bug this test exists for.
  const names = ['onOpen', 'onSelectPreset', 'onSelectAction', 'onValue', 'onBuild', 'onCopy', 'onToggleDiff'];
  const calls: string[] = [];
  const actions: Record<string, unknown> = {};
  for (const name of names) actions[name] = () => calls.push(name);
  const model = liveModel();
  // A skill plan renders the value field as well, so the walk below covers every
  // interactive node the section can produce.
  const plan = ready(planReport({ diff: DIFF, target: { preset: 'coder', action: 'skill-grant', skill: 'plan-mod' } }), {
    preset: 'coder',
    action: 'skill-grant',
    value: 'plan-mod',
  });

  const tree = component.content({ phase: 'ready', model, error: null, plan }, t, () => {}, 'table', null, actions);

  // Every interactive node must be wired to something: a handler reachable from
  // the tree is a handler the section forwarded.
  const interactive = findNodes(tree, (node) => typeof node.props?.onClick === 'function' || typeof node.props?.onChange === 'function');
  assert.ok(interactive.length > 0);
  for (const node of interactive) {
    const handler = (node.props?.['onClick'] ?? node.props?.['onChange']) as () => void;
    handler();
  }
  for (const name of names) {
    assert.ok(calls.includes(name), `handler ${name} never reached the markup`);
  }
});

test('a missing handler is a no-op, not a crash inside a click', () => {
  const model = liveModel();
  // Nothing wired at all: the old code threw `TypeError: actions.onOpen is not a function`.
  const tree = component.content({ phase: 'ready', model, error: null }, t, () => {}, 'cards', null);
  const whileWarn = console.warn;
  console.warn = () => undefined;
  try {
    for (const node of findNodes(tree, (item) => typeof item.props?.onClick === 'function')) {
      assert.doesNotThrow(() => (node.props?.['onClick'] as () => void)());
    }
  } finally {
    console.warn = whileWarn;
  }
});

test('before the first plan the block still exists, with its controls and a hint', () => {
  const model = liveModel();
  const text = Capabilities.serializeTree(
    component.content({ phase: 'ready', model, error: null }, t, () => {}, 'table', null, {}),
  );
  assert.match(text, /\[data-plan=idle\]/);
  assert.match(text, /План изменений/);
  assert.match(text, /выбери пресет и действие/);
  assert.match(text, /\[data-plan-select=preset\]/);
  assert.match(text, /\[data-action=build-plan\]/);
});

test('the idle block never claims a plan: no diff, no apply, no copy', () => {
  const model = liveModel();
  const text = Capabilities.serializeTree(
    component.content({ phase: 'ready', model, error: null }, t, () => {}, 'cards', null, {}),
  );
  assert.match(text, /\[data-plan=idle\]/);
  assert.doesNotMatch(text, /Дифф патча/);
  assert.doesNotMatch(text, /\[data-action=apply\]/);
  assert.doesNotMatch(text, /\[data-action=copy\]/);
});

