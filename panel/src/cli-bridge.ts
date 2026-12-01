/**
 * The panel's only data path: run the read-only `check` command of the CLI and
 * hand its JSON back.
 *
 * Deliberately narrow, because a web page must never become a second writer of
 * the harness configuration:
 *
 *   - only `check` is allowed; every write-layer command is refused here, before
 *     a process is started, whichever caller asks for it;
 *   - arguments are passed as an argv array with `spawn` (no shell), so a preset
 *     id or a path cannot turn into a command;
 *   - a non-zero exit, a timeout or unparsable JSON is an error with the code,
 *     the CLI's stderr and the command that was run — never an empty success,
 *     because "no rows" and "the CLI broke" look identical on screen otherwise.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** Wall-clock budget of one `check` run. */
export const CHECK_TIMEOUT_MS = 30_000;

/** The single command this bridge is allowed to run. */
export const ALLOWED_COMMANDS = ['check'] as const;
export type AllowedCommand = (typeof ALLOWED_COMMANDS)[number];

/** What callers may ask for; nothing here can write. */
export type CliQuery = {
  command: string;
  /** `check --preset <id>`. */
  preset?: string | null;
  /** `check --ledger <path>`. */
  ledger?: string | null;
  /** `check --profile <name>`. */
  profile?: string | null;
};

/** One resolved CLI invocation. */
export type CliInvocation = {
  /** Absolute path of `src/cli.ts`. */
  cli: string;
  /** Full argv, without the node binary. */
  argv: string[];
  /** Human-readable command, for diagnostics. */
  command: string;
};

export type BridgeSuccess = {
  ok: true;
  /** Parsed JSON document the CLI printed on stdout. */
  report: unknown;
  invocation: CliInvocation;
  /** Diagnostics the CLI wrote to stderr; kept, never fatal. */
  stderr: string;
};

export type BridgeFailure = {
  ok: false;
  error: {
    code: string;
    message: string;
    /** The CLI's stderr, when a process actually ran. */
    stderr?: string;
    /** The command that was run (or would have been run). */
    command?: string;
    exitCode?: number | null;
    /** The CLI's own reasons, when it reported a structured failure. */
    reasons?: string[];
    /** Whether the CLI says anything was written; null when it did not say. */
    written?: boolean;
  };
};

export type BridgeResult = BridgeSuccess | BridgeFailure;

/** Injection points; the defaults are what the host uses. */
export type BridgeDeps = {
  env?: NodeJS.ProcessEnv;
  /** Package root of the panel (holds `src/` and is a sibling of the CLI). */
  packageDir?: string;
  /** Test seam: replace the process runner. */
  spawnFn?: typeof spawn;
  /** Every non-empty stderr line, as it arrives: the stage display reads these. */
  onStderrLine?: (line: string) => void;
  timeoutMs?: number;
};

/** Package root of the panel, derived from this file's location. */
export function defaultPackageDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..');
}

/**
 * Locate the CLI: `DSH_CONTROL_CLI` wins, then the repository layout
 * (`<repo>/panel/../src/cli.ts`).
 *
 * A missing CLI is an explicit error: silently answering "no presets" would look
 * like a working panel with an empty configuration.
 */
export function resolveCliPath(deps: BridgeDeps = {}): { ok: true; cli: string } | BridgeFailure {
  const env = deps.env ?? process.env;
  const explicit = env.DSH_CONTROL_CLI?.trim();
  const candidates = [
    ...(explicit !== undefined && explicit.length > 0 ? [explicit] : []),
    path.join(deps.packageDir ?? defaultPackageDir(), '..', 'src', 'cli.ts'),
  ];
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (fs.existsSync(resolved)) return { ok: true, cli: resolved };
  }
  return {
    ok: false,
    error: {
      code: 'cli-not-found',
      message:
        'CLI dsh-control не найден: задайте DSH_CONTROL_CLI или положите пакет панели рядом с src/cli.ts. ' +
        `Проверены пути: ${candidates.map((entry) => path.resolve(entry)).join(', ')}`,
    },
  };
}

/** Build the argv for one query, refusing anything that is not `check`. */
export function buildInvocation(
  query: CliQuery,
  deps: BridgeDeps = {},
): { ok: true; invocation: CliInvocation } | BridgeFailure {
  if (query.command !== 'check') {
    return {
      ok: false,
      error: {
        code: 'command-not-allowed',
        message: `панель read-only: разрешена только команда check, получена "${query.command}"`,
        command: query.command,
      },
    };
  }
  const located = resolveCliPath(deps);
  if (!located.ok) return located;

  const args = ['check', '--format', 'json'];
  if (query.preset !== undefined && query.preset !== null && query.preset.length > 0) {
    args.push('--preset', query.preset);
  }
  if (query.ledger !== undefined && query.ledger !== null && query.ledger.length > 0) {
    args.push('--ledger', query.ledger);
  }
  if (query.profile !== undefined && query.profile !== null && query.profile.length > 0) {
    args.push('--profile', query.profile);
  }
  return {
    ok: true,
    invocation: {
      cli: located.cli,
      argv: args,
      command: `node ${located.cli} ${args.join(' ')}`,
    },
  };
}

/** Run one resolved invocation and parse its JSON answer. */
export function runInvocation(
  invocation: CliInvocation,
  label: string,
  timeoutMs: number,
  deps: BridgeDeps = {},
): Promise<BridgeResult> {
  const spawnFn = deps.spawnFn ?? spawn;
  const env = deps.env ?? process.env;

  return new Promise<BridgeResult>((resolve) => {
    let settled = false;
    let child: ReturnType<typeof spawn> | undefined;
    const finish = (result: BridgeResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      try {
        child?.kill('SIGKILL');
      } catch {
        // The process may already be gone; the timeout result stands either way.
      }
      finish({
        ok: false,
        error: {
          code: 'timeout',
          // Killed mid-write: the honest answer is "unknown", not "failed". The
          // screen says so and offers a re-read, not a silent retry.
          message:
            `${label} не ответил за ${String(Math.round(timeoutMs / 1000))} с и был прерван: ` +
            'чем закончилась запись — неизвестно. Прочитайте профиль заново (`check`) или откатитесь к бэкапу',
          stderr,
          command: invocation.command,
        },
      });
    }, timeoutMs);

    try {
      child = spawnFn(process.execPath, [invocation.cli, ...invocation.argv], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      });
    } catch (error) {
      finish({
        ok: false,
        error: {
          code: 'spawn-failed',
          message: `не удалось запустить ${label}: ${(error as Error).message}`,
          command: invocation.command,
        },
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let pending = '';
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
      if (deps.onStderrLine === undefined) return;
      // A chunk is not a line: keep the remainder until its newline arrives, or
      // a stage line would be reported twice or half-read.
      pending += chunk;
      const parts = pending.split('\n');
      pending = parts.pop() ?? '';
      for (const line of parts) {
        const text = line.trim();
        if (text.length > 0) deps.onStderrLine(text);
      }
    });
    child.on('error', (error: Error) => {
      finish({
        ok: false,
        error: {
          code: 'spawn-failed',
          message: `не удалось запустить ${label}: ${error.message}`,
          stderr,
          command: invocation.command,
        },
      });
    });
    child.on('close', (code: number | null) => {
      if (code !== 0) {
        // The CLI answers a failure with a JSON document of its own when it was
        // asked for JSON: that document knows *why* it failed (`gate-engine-quiet`,
        // `gate-failed`), which a bare exit code cannot say. Fall back to the exit
        // code when there is no such document.
        const reported = readFailureDocument(stdout);
        finish({
          ok: false,
          error: {
            code: reported?.code ?? 'cli-exit',
            message: reported?.message ?? `${label}: код ${code === null ? 'null' : String(code)}`,
            stderr,
            command: reported?.command ?? invocation.command,
            exitCode: code,
            ...(reported === null ? {} : { reasons: reported.reasons, written: reported.written }),
          },
        });
        return;
      }
      let report: unknown;
      try {
        report = JSON.parse(stdout);
      } catch (error) {
        finish({
          ok: false,
          error: {
            code: 'invalid-json',
            message: `${label} напечатал не JSON: ${(error as Error).message}`,
            stderr,
            command: invocation.command,
            exitCode: code,
          },
        });
        return;
      }
      finish({ ok: true, report, invocation, stderr });
    });
  });
}

/** Run the CLI and parse its JSON answer. */
export function runCli(query: CliQuery, deps: BridgeDeps = {}): Promise<BridgeResult> {
  const built = buildInvocation(query, deps);
  if (!built.ok) return Promise.resolve(built);
  return runInvocation(built.invocation, 'check', deps.timeoutMs ?? CHECK_TIMEOUT_MS, deps);
}

/** Run `check` for the panel: the only entry point the Remote exposes. */
export function runCheckQuery(
  options: { preset?: string | null; ledger?: string | null; profile?: string | null } = {},
  deps: BridgeDeps = {},
): Promise<BridgeResult> {
  return runCli(
    {
      command: 'check',
      preset: options.preset ?? null,
      ledger: options.ledger ?? null,
      profile: options.profile ?? null,
    },
    deps,
  );
}

/* ------------------------------------------------------------------ plans */

/**
 * Actions the panel may plan, and nothing else.
 *
 * The client never builds an argv: it sends `(preset, action, value)` and the
 * table below decides which CLI arguments those three strings become. A new
 * action is therefore a deliberate edit here, not a payload the page can invent.
 */
export const PLAN_ACTIONS = [
  'mcp-hidden',
  'mcp-available',
  'skill-grant',
  'skill-revoke',
  'skill-catalog',
] as const;
export type PlanAction = (typeof PLAN_ACTIONS)[number];

/** Flags that turn a plan into a write; a plan request may never carry one. */
export const WRITE_FLAGS = [
  '--apply',
  '--i-know',
  '--force',
  '--write',
  '--commit',
  '--yes',
] as const;

/** Preset ids are simple identifiers; anything else cannot name a preset. */
const PRESET_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

export type PlanRequest = {
  /** Preset id, as `check` reports it. */
  preset: string;
  /** One of {@link PLAN_ACTIONS}. */
  action: string;
  /** Skill name, directory or empty string, depending on the action. */
  value: string;
};

/**
 * Refuse a plan request that tries to write.
 *
 * Two things can carry a flag into the plan: the action string and the value
 * string, because both end up in argv. Both are checked here, before a process
 * exists, so the answer is `write-forbidden` and not a half-run command.
 * @param request - the three wire strings.
 * @returns an error, or `null` when the request is a pure plan.
 */
export function refuseWriteAttempt(request: {
  preset: string;
  action: string;
  value: string;
}): { code: string; message: string } | null {
  for (const field of ['preset', 'action', 'value'] as const) {
    const text = String(request[field] ?? '');
    for (const flag of WRITE_FLAGS) {
      if (text.includes(flag)) {
        return {
          code: 'write-forbidden',
          message:
            `панель планирует, но не пишет: поле "${field}" содержит write-флаг "${flag}". ` +
            'Применение с бэкапом и откатом появится отдельным шагом, вместе с собственной проверкой прав',
        };
      }
    }
  }
  return null;
}

/**
 * Map `(preset, action, value)` onto a plan-only argv.
 *
 * The result always carries `--format json` and never `--apply`, so the CLI
 * answers the plan document the page draws.
 */
export function buildPlanInvocation(
  request: PlanRequest,
  deps: BridgeDeps = {},
): { ok: true; invocation: CliInvocation } | BridgeFailure {
  const refused = refuseWriteAttempt(request);
  if (refused !== null) {
    return {
      ok: false,
      error: { code: refused.code, message: refused.message, command: `plan ${request.action}` },
    };
  }
  const preset = String(request.preset ?? '').trim();
  if (!PRESET_PATTERN.test(preset)) {
    return {
      ok: false,
      error: {
        code: 'bad-preset',
        message: `идентификатор пресета содержит недопустимые символы: "${preset}"`,
        command: `plan ${request.action}`,
      },
    };
  }
  const action = String(request.action ?? '').trim();
  if (!(PLAN_ACTIONS as readonly string[]).includes(action)) {
    return {
      ok: false,
      error: {
        code: 'action-not-allowed',
        message: `панель умеет планировать только: ${PLAN_ACTIONS.join(', ')}; получено "${action}"`,
        command: `plan ${action}`,
      },
    };
  }
  const value = String(request.value ?? '').trim();
  const needsValue = action === 'skill-grant' || action === 'skill-revoke' || action === 'skill-catalog';
  if (needsValue && value.length === 0) {
    return {
      ok: false,
      error: {
        code: 'value-required',
        message:
          action === 'skill-catalog'
            ? 'для плана каталога нужен путь каталога'
            : 'для плана скилла нужно имя скилла',
        command: `plan ${action}`,
      },
    };
  }

  const located = resolveCliPath(deps);
  if (!located.ok) return located;

  const args: string[] = [];
  if (action === 'mcp-hidden' || action === 'mcp-available') {
    args.push('mcp', 'set', '--preset', preset, '--state', action === 'mcp-hidden' ? 'hidden' : 'available');
  } else if (action === 'skill-catalog') {
    args.push('skills', 'catalog', '--preset', preset, '--add', value);
  } else if (action === 'skill-grant') {
    args.push('skills', 'grant', '--preset', preset, '--skill', value);
  } else {
    args.push('skills', 'revoke', '--preset', preset, '--skill', value);
  }
  args.push('--format', 'json');

  return {
    ok: true,
    invocation: {
      cli: located.cli,
      argv: args,
      command: `node ${located.cli} ${args.join(' ')}`,
    },
  };
}

/** Wall-clock budget of one plan run: the CLI reads a profile, it does not gate. */
export const PLAN_TIMEOUT_MS = 20_000;

/** Run one plan and parse the plan document. */
export function runPlanQuery(request: PlanRequest, deps: BridgeDeps = {}): Promise<BridgeResult> {
  const built = buildPlanInvocation(request, deps);
  if (!built.ok) return Promise.resolve(built);
  return runInvocation(built.invocation, 'план', deps.timeoutMs ?? PLAN_TIMEOUT_MS, deps);
}

/* ------------------------------------------------------------------- edit */

/** One switch of the editor: a server or a skill, with the state it should have. */
export type EditSwitch = { name: string; value: boolean };

/**
 * A batch of switches for one preset, as the editor sends it.
 *
 * Nothing here is an argv: the bridge turns the request into flags itself, so a
 * new switch is a deliberate edit on this side too.
 */
export type EditRequest = {
  preset: string;
  /** `on` | `off` | null (leave MCP alone). */
  mcp?: string | null;
  servers?: EditSwitch[];
  skills?: EditSwitch[];
};

/** Names the editor may send: preset ids, server ids and skill names. */
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

function switchArgs(flag: string, switches: EditSwitch[] | undefined): { ok: true; args: string[] } | BridgeFailure {
  const args: string[] = [];
  for (const entry of switches ?? []) {
    const name = String(entry?.name ?? '').trim();
    if (!NAME_PATTERN.test(name)) {
      return {
        ok: false,
        error: { code: 'bad-name', message: `${flag}: недопустимое имя "${name}"`, command: `edit ${flag}` },
      };
    }
    if (typeof entry.value !== 'boolean') {
      return {
        ok: false,
        error: { code: 'bad-value', message: `${flag} ${name}: значение должно быть on или off`, command: `edit ${flag}` },
      };
    }
    args.push(flag, `${name}=${entry.value ? 'on' : 'off'}`);
  }
  return { ok: true, args };
}

/**
 * Parse `name=on,name2=off` into switches.
 *
 * The wire carries strings because the typert gateway refuses object parameters;
 * this is the one place where the compact form becomes typed data again, and it
 * rejects anything it does not understand instead of guessing.
 * @param raw - the wire string, empty for "no switches".
 * @returns the switches, or the reason the string is not one.
 */
export function parseSwitchList(raw: string): { ok: true; switches: EditSwitch[] } | { ok: false; message: string } {
  const text = String(raw ?? '').trim();
  if (text.length === 0) return { ok: true, switches: [] };
  const switches: EditSwitch[] = [];
  for (const part of text.split(',')) {
    const item = part.trim();
    if (item.length === 0) continue;
    const equal = item.indexOf('=');
    if (equal <= 0) return { ok: false, message: `ожидается name=on|off, получено "${item}"` };
    const name = item.slice(0, equal).trim();
    const state = item.slice(equal + 1).trim().toLowerCase();
    if (!NAME_PATTERN.test(name)) return { ok: false, message: `недопустимое имя "${name}"` };
    if (state !== 'on' && state !== 'off') return { ok: false, message: `для "${name}" ожидается on|off, получено "${state}"` };
    switches.push({ name, value: state === 'on' });
  }
  return { ok: true, switches };
}

/**
 * Build the argv of one batch edit.
 *
 * `apply` is the only difference between planning and writing: a plan gets
 * `--format json` and nothing else, a write adds `--apply` and — when the profile
 * is the live one — `--i-know`, because the CLI's copy-only guard exists for
 * exactly this caller. The wire payload can never smuggle a flag: every argument
 * here is built from a validated name and a boolean.
 * @param request - the editor's batch.
 * @param deps - bridge overrides; `apply` decides plan vs write.
 * @returns the invocation, or the refusal.
 */
export function buildEditInvocation(
  request: EditRequest,
  deps: BridgeDeps & { apply?: boolean; iKnow?: boolean; targetCopy?: string } = {},
): { ok: true; invocation: CliInvocation } | BridgeFailure {
  const preset = String(request.preset ?? '').trim();
  if (!PRESET_PATTERN.test(preset)) {
    return {
      ok: false,
      error: { code: 'bad-preset', message: `идентификатор пресета содержит недопустимые символы: "${preset}"`, command: 'edit' },
    };
  }
  const mcp = request.mcp === undefined || request.mcp === null ? null : String(request.mcp).trim();
  if (mcp !== null && mcp !== 'on' && mcp !== 'off') {
    return {
      ok: false,
      error: { code: 'bad-mcp', message: `--mcp: ожидается on или off, получено "${mcp}"`, command: 'edit' },
    };
  }
  const servers = switchArgs('--server', request.servers);
  if (!servers.ok) return servers;
  const skills = switchArgs('--skill', request.skills);
  if (!skills.ok) return skills;

  const located = resolveCliPath(deps);
  if (!located.ok) return located;

  const args = [deps.apply === true ? 'apply' : 'plan', 'edit', '--preset', preset];
  if (mcp !== null) args.push('--mcp', mcp);
  args.push(...servers.args, ...skills.args, '--format', 'json');
  if (deps.apply === true) {
    args.push('--apply');
    if (deps.iKnow === true) args.push('--i-know');
    // A named copy wins over `--i-know`: the CLI refuses a write without one of
    // the two, and a rehearsal must never land in the live profile.
    const copy = String(deps.targetCopy ?? '').trim();
    if (copy.length > 0) args.push('--target-copy', copy);
  }

  return {
    ok: true,
    invocation: {
      cli: located.cli,
      argv: args,
      command: `node ${located.cli} ${args.join(' ')}`,
    },
  };
}

/**
 * Wall-clock budget of a batch edit.
 *
 * A plan only reads. An apply runs the validation gate first (two engine
 * `--dump-config*` runs, up to 90 s each with one retry and a 240 s budget of its
 * own), so the process budget has to sit *above* the gate budget: the CLI's own
 * report is always better than the bridge cutting the process off mid-write.
 */
export const EDIT_TIMEOUT_MS = 20_000;
export const EDIT_APPLY_TIMEOUT_MS = 300_000;

/**
 * Run one batch edit and parse its JSON answer.
 * @param request - the editor's batch.
 * @param deps - bridge overrides; `apply` turns the plan into a write.
 * @returns the bridge result with the edit document.
 */
export function runEditQuery(
  request: EditRequest,
  deps: BridgeDeps & { apply?: boolean; iKnow?: boolean; targetCopy?: string } = {},
): Promise<BridgeResult> {
  const built = buildEditInvocation(request, deps);
  if (!built.ok) return Promise.resolve(built);
  const timeout = deps.timeoutMs ?? (deps.apply === true ? EDIT_APPLY_TIMEOUT_MS : EDIT_TIMEOUT_MS);
  return runInvocation(built.invocation, deps.apply === true ? 'применение' : 'план', timeout, deps);
}

/**
 * Read the CLI's own failure document.
 *
 * `edit --format json` prints `{ok: false, error: {code, message, reasons,
 * command}}` on stdout and exits non-zero. The bridge prefers that document over
 * the exit code, so the screen can tell a silent engine from a broken patch and
 * can offer the right next move.
 * @param stdout - what the CLI printed.
 * @returns the lifted fields, or null when there is no such document.
 */
function readFailureDocument(
  stdout: string,
): { code: string; message: string; command?: string; reasons?: string[]; written?: boolean } | null {
  const text = stdout.trim();
  if (text.length === 0 || text.charAt(0) !== '{') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const error = (parsed as Record<string, unknown>)['error'];
  if (error === null || typeof error !== 'object') return null;
  const record = error as Record<string, unknown>;
  if (typeof record['code'] !== 'string' || typeof record['message'] !== 'string') return null;
  const reasons = Array.isArray(record['reasons'])
    ? record['reasons'].filter((line): line is string => typeof line === 'string')
    : undefined;
  return {
    code: record['code'],
    message: record['message'],
    ...(typeof record['command'] === 'string' ? { command: record['command'] } : {}),
    ...(reasons === undefined ? {} : { reasons }),
    ...(typeof (parsed as Record<string, unknown>)['written'] === 'boolean'
      ? { written: (parsed as Record<string, unknown>)['written'] as boolean }
      : {}),
  };
}
