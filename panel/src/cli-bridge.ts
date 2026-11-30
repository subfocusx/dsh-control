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
          message: `${label} не ответил за ${String(timeoutMs)} мс и был прерван`,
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
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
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
        finish({
          ok: false,
          error: {
            code: 'cli-exit',
            message: `${label} завершился с кодом ${code === null ? 'null' : String(code)}`,
            stderr,
            command: invocation.command,
            exitCode: code,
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
