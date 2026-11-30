#!/usr/bin/env node
/**
 * dsh-control — CLI for managing capabilities of DeepSeek Harness agent presets.
 *
 * Command router. v0 ships `check` (read-only diagnostics, no writes);
 * plan/apply/diff/rollback are placeholders that report "not implemented".
 *
 * Exit codes:
 *   0 success
 *   1 runtime error (e.g. profile not found)
 *   2 usage error (unknown command / unknown option / bad value)
 *   3 command not implemented yet
 */

import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { runCheck } from './commands/check.ts';
import { DEFAULT_PROFILE } from './lib/paths.ts';
import type { Format } from './lib/report.ts';

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;
export const EXIT_NOT_IMPLEMENTED = 3;

export const NOT_IMPLEMENTED_COMMANDS = ['plan', 'apply', 'diff', 'rollback'] as const;
export type NotImplementedCommand = (typeof NOT_IMPLEMENTED_COMMANDS)[number];
export type Command = 'check' | NotImplementedCommand;

const USAGE = `dsh-control — управление возможностями агентских пресетов DSH

Использование:
  dsh-control <command> [options]

Команды:
  check      read-only диагностика профиля: пресеты, скиллы, инструменты, модель
  plan       предложить изменения профильного cordis.patch.yml (не реализовано в v0)
  apply      применить изменения к копии профиля (не реализовано в v0)
  diff       показать дифф изменений (не реализовано в v0)
  rollback   откатить последнюю операцию (не реализовано в v0)

Опции:
  --profile <name>   имя профиля DSH (по умолчанию: ${DEFAULT_PROFILE})
  --format <fmt>     table | json (по умолчанию: table)
  -h, --help         эта справка
  -v, --version      версия

Переменные окружения:
  DSH_HOME   корень DSH (по умолчанию: ~/.dsh)

Коды возврата:
  0  успех
  1  ошибка выполнения
  2  ошибка использования
  3  команда ещё не реализована

Профиль не изменяется: v0 пишет только в stdout/stderr.`;

export type CliOptions = {
  command: Command | null;
  profile: string;
  format: Format;
  help: boolean;
  version: boolean;
  error: string | null;
};

function isFormat(value: string): value is Format {
  return value === 'table' || value === 'json';
}

function isCommand(value: string): value is Command {
  return value === 'check' || (NOT_IMPLEMENTED_COMMANDS as readonly string[]).includes(value);
}

/** Parse argv (without node and script path). Never throws; reports a usage error instead. */
export function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    command: null,
    profile: DEFAULT_PROFILE,
    format: 'table',
    help: false,
    version: false,
    error: null,
  };

  const positionals: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '-v' || arg === '--version') {
      options.version = true;
      continue;
    }
    if (arg === '--profile' || arg.startsWith('--profile=')) {
      const value = arg.startsWith('--profile=') ? arg.slice('--profile='.length) : argv[++index];
      if (value === undefined || value.startsWith('-')) {
        options.error = 'опция --profile требует значение';
        return options;
      }
      options.profile = value;
      continue;
    }
    if (arg === '--format' || arg.startsWith('--format=')) {
      const value = arg.startsWith('--format=') ? arg.slice('--format='.length) : argv[++index];
      if (value === undefined) {
        options.error = 'опция --format требует значение';
        return options;
      }
      if (!isFormat(value)) {
        options.error = `неизвестный формат: "${value}" (ожидается table или json)`;
        return options;
      }
      options.format = value;
      continue;
    }
    if (arg.startsWith('-')) {
      options.error = `неизвестная опция: ${arg}`;
      return options;
    }
    positionals.push(arg);
  }

  if (positionals.length > 1) {
    options.error = `лишний аргумент: "${positionals[1]}"`;
    return options;
  }
  if (positionals.length === 1) {
    if (!isCommand(positionals[0])) {
      options.error = `неизвестная команда: "${positionals[0]}"`;
      return options;
    }
    options.command = positionals[0];
  }

  return options;
}

/** Package version, read from package.json next to this file (no build step). */
export function readVersion(): string {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const raw = readFileSync(path.join(here, '..', 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Entry point: returns the exit code, prints everything itself. */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env): number {
  const options = parseArgs(argv);

  if (options.error !== null) {
    process.stderr.write(`error: ${options.error}\n\n${USAGE}\n`);
    return EXIT_USAGE;
  }
  if (options.version) {
    process.stdout.write(`${readVersion()}\n`);
    return EXIT_OK;
  }
  if (options.help || options.command === null) {
    if (options.command === null && !options.help) {
      process.stderr.write('error: команда не указана\n\n' + USAGE + '\n');
      return EXIT_USAGE;
    }
    process.stdout.write(`${USAGE}\n`);
    return EXIT_OK;
  }

  if (options.command === 'check') {
    return runCheck({ profile: options.profile, format: options.format, env });
  }

  process.stdout.write(
    `not implemented in v0 skeleton: ${options.command}\n`,
  );
  process.stderr.write(
    `note: команда "${options.command}" появится вместе с write-layer (см. docs/v0-plan.md, пакет B)\n`,
  );
  return EXIT_NOT_IMPLEMENTED;
}

/** Execute main() only when started directly, not when imported by tests. */
function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  const self = fileURLToPath(import.meta.url);
  const normalize = (value: string): string => {
    try {
      return realpathSync(value);
    } catch {
      return path.resolve(value);
    }
  };
  return normalize(entry) === normalize(self);
}

if (isDirectRun()) {
  process.exitCode = main(process.argv.slice(2));
}
