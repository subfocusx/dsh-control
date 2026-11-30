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

/** Run the CLI and parse its JSON answer. */
export function runCli(query: CliQuery, deps: BridgeDeps = {}): Promise<BridgeResult> {
  const built = buildInvocation(query, deps);
  if (!built.ok) return Promise.resolve(built);
  const { invocation } = built;
  const spawnFn = deps.spawnFn ?? spawn;
  const timeoutMs = deps.timeoutMs ?? CHECK_TIMEOUT_MS;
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
          message: `check не ответил за ${String(timeoutMs)} мс и был прерван`,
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
          message: `не удалось запустить check: ${(error as Error).message}`,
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
          message: `не удалось запустить check: ${error.message}`,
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
            message: `check завершился с кодом ${code === null ? 'null' : String(code)}`,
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
            message: `check напечатал не JSON: ${(error as Error).message}`,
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
