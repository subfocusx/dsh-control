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
