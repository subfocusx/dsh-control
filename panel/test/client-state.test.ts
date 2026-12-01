/**
 * State-machine test of the Capabilities section.
 *
 * The section reads the Host once per mount: `loading` → `ready` or `error`.
 * A transport that never settles used to park the screen on `Loading…` forever,
 * because nothing rejected the promise and nothing enforced a budget. This test
 * mounts the real component against a miniature React runtime and drives the
 * transport through every path that matters:
 *
 * - a call that resolves late still reaches the table;
 * - a call that never settles reaches the `remote-timeout` error;
 * - a missing transport, a rejected call and an endpoint error all render the
 *   diagnostic block instead of the loading line.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const requireCjs = createRequire(import.meta.url);
const Capabilities = requireCjs('../client/index.js') as {
  NS: string;
  textsFor: (locale: string) => Record<string, string>;
  createCapabilities: (
    react: unknown,
    options?: { overviewTimeoutMs?: number },
  ) => {
    CapabilitiesSection: (props: Record<string, unknown>) => unknown;
    content: (state: Record<string, unknown>, t: (key: string) => string) => unknown[];
  };
  serializeTree: (node: unknown, indent?: number) => string;
};

const ru = Capabilities.textsFor('ru');
const t = (key: string): string => ru[key] ?? key;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/** One element tree rendered by the mini runtime. */
type Tree = unknown;

interface HookSlot {
  state?: unknown;
  /** React keeps one setter identity per slot; a fresh one would re-run effects. */
  set?: (next: unknown) => void;
  deps?: readonly unknown[];
  cleanup?: (() => void) | undefined;
}

/**
 * The smallest React that commits effects and re-renders on state changes.
 *
 * Hooks live in one ordered slot array, exactly like React: `useState` and
 * `useEffect` share the cursor, so the component's hook order has to stay
 * stable across renders — which is itself worth exercising.
 */
class MiniRuntime {
  readonly slots: HookSlot[] = [];
  private cursor = 0;
  private pending: { index: number; run: () => unknown }[] = [];
  private dirty = false;
  private component: ((props: Record<string, unknown>) => Tree) | undefined;
  private props: Record<string, unknown> = {};
  tree: Tree;

  readonly react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => {
      const merged: Record<string, unknown> = { ...(props ?? {}) };
      if (children.length > 0) merged.children = children.length === 1 ? children[0] : children;
      return { type, props: merged };
    },
    useState: (initial: unknown) => {
      const index = this.cursor;
      this.cursor += 1;
      const slot = (this.slots[index] ??= {});
      if (!('state' in slot)) slot.state = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      slot.set ??= (next: unknown): void => {
        slot.state = typeof next === 'function' ? (next as (current: unknown) => unknown)(slot.state) : next;
        this.dirty = true;
      };
      return [slot.state, slot.set];
    },
    useEffect: (run: () => unknown, deps?: readonly unknown[]) => {
      const index = this.cursor;
      this.cursor += 1;
      const slot = (this.slots[index] ??= {});
      const changed = slot.deps === undefined
        || deps === undefined
        || deps.length !== slot.deps.length
        || deps.some((value, position) => !Object.is(value, slot.deps?.[position]));
      slot.deps = deps;
      if (changed) this.pending.push({ index, run });
    },
  };

  /** Render once; effects wait for {@link commit}. */
  render(component: (props: Record<string, unknown>) => Tree, props: Record<string, unknown>): Tree {
    this.component = component;
    this.props = props;
    this.cursor = 0;
    this.dirty = false;
    this.tree = component(props);
    return this.tree;
  }

  /** Run due effects and re-render until the tree stops changing. */
  commit(): Tree {
    for (let pass = 0; pass < 20; pass += 1) {
      const runnable = this.pending;
      this.pending = [];
      for (const effect of runnable) {
        const slot = (this.slots[effect.index] ??= {});
        const cleanup = effect.run();
        slot.cleanup = typeof cleanup === 'function' ? (cleanup as () => void) : undefined;
      }
      if (!this.dirty || this.component === undefined) break;
      this.render(this.component, this.props);
    }
    return this.tree;
  }

  /** Unmount: run every cleanup, as the shell does on a section switch. */
  unmount(): void {
    for (const slot of this.slots) slot.cleanup?.();
  }
}

/** A model with one preset, enough to reach the table. */
function model(): Record<string, unknown> {
  return {
    profile: 'web',
    generatedAt: '2026-11-30T16:05:00.756Z',
    servers: { enabled: ['bitwarden'], disabled: [] },
    ledger: { path: '/home/sfx/work/code/dsh-control-b/evidence/measured-latest.json', generatedAt: '2026-11-30T14:41:34.806Z' },
    presets: [{
      id: 'chief',
      label: 'Chief',
      declared: { toolRows: 12, skills: { assigned: 7, pool: 7 }, mcpPolicy: { label: 'none', raw: [] } },
      measured: { tools: 229, skills: 7, tokens: 41418, generatedAt: '2026-11-30T14:41:34.806Z', source: 'session-header' },
      mcpAvailability: 'available',
    }],
  };
}

interface Contexts {
  ctx: Record<string, unknown>;
  calls: { channel: string; endpoint: string; payload: unknown }[];
}

/** A client context whose Connection answers with `answer`. */
function contextWith(answer: (payload: unknown) => Promise<unknown>): Contexts {
  const calls: Contexts['calls'] = [];
  return {
    calls,
    ctx: {
      connection: {
        rpc: {
          call(channel: string, endpoint: string, payload: unknown) {
            calls.push({ channel, endpoint, payload });
            return answer(payload);
          },
        },
      },
    },
  };
}

function text(tree: Tree): string {
  return Capabilities.serializeTree(tree);
}

/** Switch the section to the table: the editor is the default screen. */
function openOverview(runtime: MiniRuntime): void {
  const found = findClick(runtime.tree, (node) => node.props?.['data-action'] === 'view-overview');
  assert.ok(found, 'the overview tab is on screen');
  found.props.onClick();
  runtime.commit();
}

/** Depth-first search for a node the click helper can use. */
function findClick(
  node: unknown,
  match: (node: { props?: Record<string, unknown> }) => boolean,
): { props: Record<string, unknown> & { onClick: () => void } } | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const candidate = node as { props?: Record<string, unknown>; props?: { children?: unknown } };
  const props = candidate.props;
  if (props && match({ props }) && typeof props['onClick'] === 'function') {
    return { props: props as Record<string, unknown> & { onClick: () => void } };
  }
  const children = props?.['children'];
  const list = Array.isArray(children) ? children : children === undefined ? [] : [children];
  for (const child of list) {
    const hit = findClick(child, match);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

test('a late answer still reaches the table', async () => {
  const { ctx, calls } = contextWith(async () => {
    await sleep(50);
    return { ok: true, value: { ok: true, value: model() } };
  });
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });

  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  assert.match(text(runtime.tree), /Загрузка…/u, 'the first commit shows the loading line');

  await sleep(80);
  runtime.commit();

  // The editor is the default screen now; the table is one tab away and is still
  // the place where the measured numbers live.
  openOverview(runtime);
  const screen = text(runtime.tree);
  assert.doesNotMatch(screen, /Загрузка…/u, 'the loading line is gone');
  assert.match(screen, /chief/u, 'the preset row is rendered');
  assert.match(screen, /229/u, 'the measured tool count is rendered');
  assert.deepEqual(calls, [{ channel: '/api', endpoint: 'dshControl/overview', payload: { args: {} } }]);
});

test('a transport that never settles ends in remote-timeout, not in loading', async () => {
  const { ctx } = contextWith(() => new Promise(() => {}));
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 30 });

  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  assert.match(text(runtime.tree), /Загрузка…/u);

  await sleep(60);
  runtime.commit();

  const screen = text(runtime.tree);
  assert.doesNotMatch(screen, /Загрузка…/u, 'the section left the loading state');
  assert.match(screen, /remote-timeout/u, 'the error carries the timeout code');
  assert.match(screen, /Хост не ответил/u, 'the message says the Host did not answer');
  assert.match(screen, /Повторить/u, 'the error offers a retry');
});

test('the transport is resolved through ctx.get when the context offers it', async () => {
  const seen: string[] = [];
  const ctx = {
    get(name: string): unknown {
      seen.push(name);
      return { rpc: { call: async () => ({ ok: true, value: { ok: true, value: model() } }) } };
    },
  };
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });

  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  await sleep(10);
  runtime.commit();

  assert.deepEqual(seen, ['connection']);
  assert.match(text(runtime.tree), /chief/u);
});

test('a missing transport is reported, not awaited', async () => {
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });

  runtime.render(CapabilitiesSection, { ctx: {}, t });
  runtime.commit();
  await sleep(5);
  runtime.commit();

  const screen = text(runtime.tree);
  assert.doesNotMatch(screen, /Загрузка…/u);
  assert.match(screen, /remote-unavailable/u);
});

test('a rejected call becomes a visible remote-failed error', async () => {
  const { ctx } = contextWith(async () => {
    throw new Error('socket closed');
  });
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });

  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  await sleep(10);
  runtime.commit();

  const screen = text(runtime.tree);
  assert.doesNotMatch(screen, /Загрузка…/u);
  assert.match(screen, /remote-failed/u);
  assert.match(screen, /socket closed/u);
});

test('an endpoint error keeps its own code', async () => {
  const { ctx } = contextWith(async () => ({ ok: false, error: { code: 'cli-exit', message: 'check exited with 2' } }));
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });

  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  await sleep(10);
  runtime.commit();

  const screen = text(runtime.tree);
  assert.match(screen, /cli-exit/u);
  assert.match(screen, /check exited with 2/u);
});

test('the inner answer envelope is unwrapped too', async () => {
  const { ctx } = contextWith(async () => ({
    ok: true,
    value: { ok: false, error: { code: 'invalid-report', message: 'не удалось разобрать отчёт' } },
  }));
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });

  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  await sleep(10);
  runtime.commit();

  assert.match(text(runtime.tree), /invalid-report/u);
});

test('an unmounted section ignores a late answer', async () => {
  let release: (value: unknown) => void = () => {};
  const { ctx } = contextWith(() => new Promise((resolve) => { release = resolve; }));
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });

  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  runtime.unmount();
  release({ ok: true, value: { ok: true, value: model() } });
  await sleep(10);

  const slot = runtime.slots[0];
  assert.equal((slot.state as Record<string, unknown>).phase, 'loading', 'no state change after unmount');
});

test('the section opens on the editor, not on the table', async () => {
  const { ctx } = contextWith(async () => ({ ok: true, value: { ok: true, value: model() } }));
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });
  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  await sleep(20);
  runtime.commit();

  const screen = text(runtime.tree);
  assert.match(screen, /\[data-plan=editor\]/u, 'the editor is what the reader lands on');
  assert.match(screen, /\[data-action=view-edit\]\[aria-selected=true\]/u);
  assert.match(screen, /\[data-action=view-overview\]\[aria-selected=false\]/u);
  assert.match(screen, /Запись в профиль/u, 'and the badge says it writes');
  assert.doesNotMatch(screen, /\.dcp-table/u, 'the table waits on its own tab');
});

test('the row link in the table opens the editor on that preset', async () => {
  const { ctx } = contextWith(async () => ({ ok: true, value: { ok: true, value: model() } }));
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });
  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  await sleep(20);
  runtime.commit();

  openOverview(runtime);
  const link = findClick(runtime.tree, (node) => node.props?.['data-action'] === 'configure-preset');
  assert.ok(link, 'the row carries a doorway');
  assert.equal(link.props['data-configure-preset'], 'chief');
  link.props.onClick();
  runtime.commit();

  const screen = text(runtime.tree);
  assert.match(screen, /\[data-action=view-edit\]\[aria-selected=true\]/u, 'the click switched the view');
  assert.match(screen, /\[data-plan=editor\]\[data-editor-preset=chief\]/u, 'and it carries the preset of that row');
  assert.doesNotMatch(screen, /\.dcp-table/u);
  assert.match(screen, /Запись в профиль/u, 'the badge follows the view');
});

/* ------------------------------------ a failed apply keeps what the reader built */

/** A context whose answers depend on the endpoint, not on the call order. */
function routingContext(answers: {
  edit?: (payload: unknown) => unknown;
  apply?: (payload: unknown) => unknown;
}): { ctx: Record<string, unknown>; calls: { channel: string; endpoint: string; payload: unknown }[] } {
  const calls: { channel: string; endpoint: string; payload: unknown }[] = [];
  return {
    calls,
    ctx: {
      connection: {
        rpc: {
          call(channel: string, endpoint: string, payload: unknown) {
            calls.push({ channel, endpoint, payload });
            if (endpoint === 'dshControl/overview') {
              return Promise.resolve({ ok: true, value: { ok: true, value: model() } });
            }
            if (endpoint === 'dshControl/applyEdit' && answers.apply) {
              return Promise.resolve(answers.apply(payload));
            }
            if (endpoint === 'dshControl/edit') {
              // A plan for the batch: enough for the summary, never a write.
              const plan = answers.edit ? answers.edit(payload) : { ok: true, value: { ok: true, value: { diff: null, idempotent: false } } };
              return Promise.resolve(plan);
            }
            return Promise.resolve({ ok: false, error: { code: 'unknown-endpoint', message: endpoint } });
          },
        },
      },
    },
  };
}

/** Click a hook by its `data-action` and let the runtime settle. */
function click(runtime: MiniRuntime, action: string): void {
  const found = findClick(runtime.tree, (node) => node.props?.['data-action'] === action);
  assert.ok(found, `a ${action} control is on screen`);
  found.props.onClick();
  runtime.commit();
}

test('a failed apply keeps every switch and shows the failure, and a retry resends the same batch', async () => {
  const { ctx, calls: seen } = routingContext({
    apply: () => ({
      ok: false,
      error: {
        code: 'gate-engine-quiet',
        message: 'проверка патча не завершилась: движок не ответил за отведённое время. Файл не изменён',
        reasons: ['кандидат: движок не запустился: Error: spawnSync /usr/bin/node ETIMEDOUT'],
        command: 'node cli.ts apply edit --preset analyst --mcp on --format json --apply',
        exitCode: 2,
      },
    }),
  });
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });
  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  await sleep(20);
  runtime.commit();

  const initial = /\[data-action=toggle-mcp\]\[aria-checked=(true|false)\]/u.exec(text(runtime.tree))?.[1];
  click(runtime, 'toggle-mcp');
  await sleep(50);
  runtime.commit();
  const flipped = /\[data-action=toggle-mcp\]\[aria-checked=(true|false)\]/u.exec(text(runtime.tree))?.[1];
  assert.notEqual(flipped, initial, 'the reader moved the switch');

  click(runtime, 'apply-edit');
  runtime.commit();
  click(runtime, 'confirm-edit');
  await sleep(60);
  runtime.commit();

  const screen = text(runtime.tree);
  assert.match(screen, /\[data-plan=failed\]/u, 'the failure is on screen');
  assert.match(screen, /gate-engine-quiet/u);
  assert.match(screen, /\[data-action=retry-apply\]/u);
  assert.match(screen, /\[data-edit-row=mcp\]\[data-changed=true\]/u, 'the change is still staged');
  assert.match(screen, new RegExp('\\[data-action=toggle-mcp\\]\\[aria-checked=' + flipped + '\\]'), 'the switch stayed where the reader put it');

  const applied = seen.filter((call) => call.endpoint === 'dshControl/applyEdit');
  assert.equal(applied.length, 1);

  click(runtime, 'retry-apply');
  await sleep(60);
  runtime.commit();
  const retried = seen.filter((call) => call.endpoint === 'dshControl/applyEdit');
  assert.equal(retried.length, 2, 'the retry reached the host');
  assert.deepEqual(retried[1].payload, retried[0].payload, 'with the very same payload');
  assert.match(text(runtime.tree), /\[data-edit-row=mcp\]\[data-changed=true\]/u, 'and the batch is still there');
});

test('a written-but-unconfirmed apply offers the rollback instead of a retry', async () => {
  const { ctx } = routingContext({
    apply: () => ({
      ok: true,
      value: {
        ok: true,
        value: {
          command: 'edit',
          written: true,
          verified: false,
          applied: true,
          changed: true,
          backup: '/home/sfx/.dsh/profiles/web/cordis.patch.yml.bak-20261201-113000',
          rollback: 'dsh-control rollback --profile web --to /home/sfx/.dsh/profiles/web/cordis.patch.yml.bak-20261201-113000',
          verification: { ok: false, problems: ['sha256 на диске abc не совпал с проверенным def'] },
        },
      },
    }),
  });
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });
  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  await sleep(20);
  runtime.commit();
  click(runtime, 'toggle-mcp');
  await sleep(50);
  runtime.commit();
  click(runtime, 'apply-edit');
  runtime.commit();
  click(runtime, 'confirm-edit');
  await sleep(80);
  runtime.commit();
  await sleep(40);
  runtime.commit();

  const screen = text(runtime.tree);
  assert.match(screen, /\[data-plan=unverified\]/u, 'its own state, not "failed"');
  assert.match(screen, /Записано, но не подтверждено/u);
  assert.match(screen, /sha256 на диске/u);
  assert.match(screen, /\[data-failure-rollback=rollback\]/u);
  assert.match(screen, /dsh-control rollback --profile web --to/u);
  assert.doesNotMatch(screen, /\[data-action=retry-apply\]/u, 'retrying a written profile is the wrong move');
});

test('after a write the section re-reads the host instead of freezing on the loading line', async () => {
  const { ctx, calls } = routingContext({
    apply: () => ({
      ok: true,
      value: { ok: true, value: { command: 'edit', written: true, verified: true, applied: true, changed: true, diff: null, backup: '/b', sha256Before: 'a', sha256After: 'b' } },
    }),
  });
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });
  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  await sleep(20);
  runtime.commit();
  click(runtime, 'toggle-mcp');
  await sleep(50);
  runtime.commit();
  click(runtime, 'apply-edit');
  runtime.commit();
  click(runtime, 'confirm-edit');
  await sleep(80);
  runtime.commit();
  await sleep(40);
  runtime.commit();

  const overviewCalls = calls.filter((call) => call.endpoint === 'dshControl/overview');
  assert.equal(overviewCalls.length, 2, 'the table was read again after the write');
  const screen = text(runtime.tree);
  assert.doesNotMatch(screen, /Загрузка…/u, 'and the section is not stuck on loading');
  assert.match(screen, /Применено|Applied/u, 'the result block is shown');
});

/* ------------------------------------- a write in flight: stages, no second press */

test('while the write runs the screen shows the host stages and refuses a second press', async () => {
  let release: ((value: unknown) => void) | null = null;
  const stages = [
    { stage: 'writing', attempt: 1, attempts: 1, running: true },
    { stage: 'gate-config', attempt: 1, attempts: 3, running: true },
    { stage: 'gate-schema', attempt: 2, attempts: 3, running: true },
  ];
  let polled = 0;
  const calls: { endpoint: string; payload: unknown }[] = [];
  const ctx = {
    connection: {
      rpc: {
        call(_channel: string, endpoint: string, payload: unknown) {
          calls.push({ endpoint, payload });
          if (endpoint === 'dshControl/overview') return Promise.resolve({ ok: true, value: { ok: true, value: model() } });
          if (endpoint === 'dshControl/edit') return Promise.resolve({ ok: true, value: { ok: true, value: { diff: null, idempotent: false } } });
          if (endpoint === 'dshControl/applyProgress') {
            const job = stages[Math.min(polled, stages.length - 1)];
            polled += 1;
            return Promise.resolve({ ok: true, value: { ok: true, value: { job } } });
          }
          if (endpoint === 'dshControl/applyEdit') {
            return new Promise((resolve) => { release = resolve; });
          }
          return Promise.resolve({ ok: false, error: { code: 'unknown-endpoint', message: endpoint } });
        },
      },
    },
  };
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });
  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  await sleep(20);
  runtime.commit();
  click(runtime, 'toggle-mcp');
  await sleep(50);
  runtime.commit();
  click(runtime, 'apply-edit');
  runtime.commit();
  click(runtime, 'confirm-edit');
  await sleep(60);
  runtime.commit();

  // Stage one arrives from the host and is drawn as words, not as a spinner.
  await sleep(300);
  runtime.commit();
  let screen = text(runtime.tree);
  assert.match(screen, /\[data-plan=applying\]/u, 'the stage block is on screen');
  assert.match(screen, /\[data-edit-summary=changes\]/u, 'the summary stays');
  assert.match(screen, /\[disabled\]\[data-action=apply-edit\]/u, 'apply is inert while writing');

  await sleep(800);
  runtime.commit();
  screen = text(runtime.tree);
  assert.ok(/data-stage=(writing|gate-config|gate-schema)/u.test(screen), 'a real stage name is shown');
  assert.ok(polled >= 2, `the screen polls the host (polled ${String(polled)})`);

  // A second press is impossible: the button renders disabled and the handler is inert.
  const applyButton = findClick(runtime.tree, (node) => node.props?.['data-action'] === 'apply-edit');
  assert.ok(applyButton, 'the apply button is on screen');
  assert.equal(applyButton.props.disabled, true, 'and reports itself disabled');
  const applies = calls.filter((call) => call.endpoint === 'dshControl/applyEdit');
  click(runtime, 'apply-edit');
  await sleep(50);
  runtime.commit();
  assert.equal(calls.filter((call) => call.endpoint === 'dshControl/applyEdit').length, applies.length,
    'a second press did not reach the host');

  // The answer lands: the stage block goes away and the result takes its place.
  release?.({ ok: true, value: { ok: true, value: { command: 'edit', written: true, verified: true, applied: true, changed: true, diff: null, backup: '/b', sha256Before: 'a', sha256After: 'b' } } });
  await sleep(80);
  runtime.commit();
  await sleep(60);
  runtime.commit();
  screen = text(runtime.tree);
  assert.doesNotMatch(screen, /\[data-plan=applying\]/u, 'the stage block is gone');
  assert.match(screen, /\[data-plan=applied\]/u, 'the result is shown');
});

test('an apply the host calls busy is reported, and no second job is started', async () => {
  const { ctx, calls } = routingContext({
    apply: () => ({ ok: false, error: { code: 'apply-busy', message: 'применение уже идёт: дождитесь его окончания, второй процесс не запускается' } }),
  });
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });
  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  await sleep(20);
  runtime.commit();
  click(runtime, 'toggle-mcp');
  await sleep(50);
  runtime.commit();
  click(runtime, 'apply-edit');
  runtime.commit();
  click(runtime, 'confirm-edit');
  await sleep(80);
  runtime.commit();
  const screen = text(runtime.tree);
  assert.match(screen, /apply-busy/u);
  assert.doesNotMatch(screen, /\[data-action=retry-apply\]/u, 'no retry into a busy slot');
  assert.match(screen, /\[data-edit-row=mcp\]\[data-changed=true\]/u, 'the batch is untouched');
  assert.equal(calls.filter((call) => call.endpoint === 'dshControl/applyEdit').length, 1);
});

test('a running apply offers one inert button and no cancel anywhere on the screen', async () => {
  let release: ((value: unknown) => void) | null = null;
  const ctx = {
    connection: {
      rpc: {
        call(_channel: string, endpoint: string) {
          if (endpoint === 'dshControl/overview') return Promise.resolve({ ok: true, value: { ok: true, value: model() } });
          if (endpoint === 'dshControl/edit') return Promise.resolve({ ok: true, value: { ok: true, value: { diff: null, idempotent: false } } });
          if (endpoint === 'dshControl/applyProgress') {
            return Promise.resolve({
              ok: true,
              value: { ok: true, value: { job: { stage: 'gate-schema', attempt: 1, attempts: 3, running: true } } },
            });
          }
          // The apply hangs until the test releases it: that is the state under test.
          return new Promise((resolve) => { release = resolve; });
        },
      },
    },
  };
  const runtime = new MiniRuntime();
  const { CapabilitiesSection } = Capabilities.createCapabilities(runtime.react, { overviewTimeoutMs: 500 });
  runtime.render(CapabilitiesSection, { ctx, t });
  runtime.commit();
  await sleep(20);
  runtime.commit();
  click(runtime, 'toggle-mcp');
  await sleep(50);
  runtime.commit();
  click(runtime, 'apply-edit');
  runtime.commit();
  click(runtime, 'confirm-edit');
  await sleep(300);
  runtime.commit();
  const screen = text(runtime.tree);
  assert.match(screen, /\[data-plan=applying\]/u);
  assert.doesNotMatch(screen, /data-action=reset-edit/u, 'cancel is gone while writing');
  assert.doesNotMatch(screen, /data-action=confirm-edit/u, 'the confirm step is gone too');
  const buttons = screen.match(/<button[^\n]*/gu) ?? [];
  const actions = buttons.filter((line) => /data-action=(apply-edit|reset-edit|confirm-edit)/u.test(line));
  assert.equal(actions.length, 1, `only the apply button remains: ${actions.join(' / ')}`);
  assert.match(actions[0] ?? '', /\[disabled\]/u);
  assert.match(screen, /\[data-edit-summary-row=on\]/u, 'the summary is still laid out in rows');

  // Let it settle, or the stage poller would keep this process alive.
  release?.({ ok: false, error: { code: 'gate-engine-quiet', message: 'движок не ответил', reasons: [] } });
  await sleep(120);
  runtime.commit();
});
