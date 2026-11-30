#!/usr/bin/env node
/**
 * dsh-control — CLI for managing capabilities of DeepSeek Harness agent presets.
 *
 * Command router: `check` (read-only diagnostics) and the write-layer commands
 * `plan`, `apply`, `diff`, `rollback`. Writes require an explicit profile copy
 * (`--target-copy`); the live profile is refused without `--i-know`.
 *
 * Exit codes:
 *   0 success
 *   1 runtime error (I/O, unreadable profile)
 *   2 usage / intent / gate error (nothing was written)
 */

import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { runCheck } from './commands/check.ts';
import { runApplyDeploy, runPlanDeploy } from './commands/deploy.ts';
import { runMaskSkills } from './commands/mask.ts';
import { runApply, runDiff, runPlan, runRollback } from './commands/write.ts';
import { DEFAULT_PROFILE } from './lib/paths.ts';
import type { Format } from './lib/report.ts';

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

export const COMMANDS = ['check', 'plan', 'apply', 'diff', 'rollback', 'mask'] as const;
export type Command = (typeof COMMANDS)[number];

const USAGE = `dsh-control — управление возможностями агентских пресетов DSH

Использование:
  dsh-control <command> [options]

Команды:
  check      read-only диагностика профиля: пресеты, скиллы, инструменты, модель
  plan       показать диффы (файл + собранное дерево), ничего не записывая
  plan deploy  read-only план полного деплоя маски: установка плагина, хост-строка
             политик, маски скиллов четырёх пресетов, ожидаемый эффект и откат
  apply deploy полный деплой по этому плану: установка пакета, гейт, бэкап, запись
  apply      план + гейт валидации + атомарная запись с бэкапом
  diff       сравнить текущий патч с последним бэкапом
  rollback   восстановить бэкап побайтово (--last или --to <file>)
  mask skills  маски скиллов пресета данными: заглушки SKILL.md + каталог первым
             в customSkillDirs (plan по умолчанию, запись только с --apply)

Опции:
  --profile <name>     имя профиля DSH (по умолчанию: ${DEFAULT_PROFILE})
  --target-copy <dir>  копия профиля — единственная цель записи (для plan deploy
                       не нужен: план читает живой профиль и ничего не пишет)
  --intent <file>      JSON-интент для plan/apply
  --i-know             разрешить запись в живой профиль (по умолчанию отказ)
  --last               для rollback: последний бэкап; для diff: последний бэкап
  --to <file>          для rollback: конкретный файл бэкапа
  --preset <id>        для check: отчёт только по этому пресету;
                       для mask skills: пресет, для которого строится маска
  --ledger <path>      для check: журнал замеров (по умолчанию
                       <repo>/evidence/measured-latest.json, если файл есть)
  --allow <a,b,c>      для mask skills: разрешённые имена скиллов (остальные скрываются)
  --allow-none         для mask skills: скрыть всё (пустой allow) — требуется явно
  --pnpm-flag <flag>   для plan/apply deploy: repeatable, каждый флаг добавляется
                       после пути пакета в «dsh plugin --profile <p> add <pkg>»
                       (например --pnpm-flag=--store-dir=/path/store,
                       --pnpm-flag=--package-import-method=copy)
  --apply              для mask skills: записать заглушки и правку customSkillDirs
  --dry-run            для mask skills: только план (по умолчанию и так план)
  --format <fmt>       table | json (по умолчанию: table)
  -h, --help           эта справка
  -v, --version        версия

Переменные окружения:
  DSH_HOME   корень DSH (по умолчанию: ~/.dsh)

Коды возврата:
  0  успех
  1  ошибка выполнения (I/O)
  2  ошибка использования, интента или гейта: файл не изменён

Запись по умолчанию разрешена только в копию профиля.
plan deploy — read-only и работает с живым профилем по умолчанию.`;

export type MaskSubcommand = 'skills';
/** Subcommands of `plan` / `apply`; null means the intent-driven base command. */
export type PlanSubcommand = 'deploy';

export type CliOptions = {
  command: Command | null;
  /** `mask` / `plan` / `apply` subcommand; null for the base command. */
  subcommand: MaskSubcommand | PlanSubcommand | null;
  profile: string;
  format: Format;
  intent: string | null;
  targetCopy: string | null;
  iKnow: boolean;
  last: boolean;
  to: string | null;
  /** `check`: filter to one preset; `mask skills`: preset id. */
  preset: string | null;
  /** `check`: measured-journal path. */
  ledger: string | null;
  /** `mask skills`: raw `--allow` value. */
  allow: string | null;
  /** `mask skills`: explicit "hide everything". */
  allowNone: boolean;
  /** `mask skills`: write instead of plan. */
  apply: boolean;
  /** `mask skills`: `--dry-run` was passed explicitly. */
  dryRun: boolean;
  /** `plan/apply deploy`: pnpm flags appended to `dsh plugin add`, in argv order. */
  pnpmFlags: string[];
  help: boolean;
  version: boolean;
  error: string | null;
};

function isFormat(value: string): value is Format {
  return value === 'table' || value === 'json';
}

function isCommand(value: string): value is Command {
  return (COMMANDS as readonly string[]).includes(value);
}

/** Parse argv (without node and script path). Never throws; reports a usage error instead. */
export function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    command: null,
    subcommand: null,
    profile: DEFAULT_PROFILE,
    format: 'table',
    intent: null,
    targetCopy: null,
    iKnow: false,
    last: false,
    to: null,
    preset: null,
    ledger: null,
    allow: null,
    allowNone: false,
    apply: false,
    dryRun: false,
    pnpmFlags: [],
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
    if (arg === '--i-know') {
      options.iKnow = true;
      continue;
    }
    if (arg === '--last') {
      options.last = true;
      continue;
    }
    if (arg === '--allow-none') {
      options.allowNone = true;
      continue;
    }
    if (arg === '--apply') {
      options.apply = true;
      continue;
    }
    if (arg === '--dry-run') {
      options.apply = false;
      options.dryRun = true;
      continue;
    }
    if (arg === '--pnpm-flag' || arg.startsWith('--pnpm-flag=')) {
      // The value is a pnpm flag and starts with `-`, so it is taken verbatim.
      const value = arg.startsWith('--pnpm-flag=') ? arg.slice('--pnpm-flag='.length) : argv[++index];
      if (value === undefined || value.trim().length === 0) {
        options.error = 'опция --pnpm-flag требует значение';
        return options;
      }
      options.pnpmFlags.push(value);
      continue;
    }
    const valued: [string, 'intent' | 'targetCopy' | 'to' | 'preset' | 'ledger' | 'allow'][] = [
      ['--intent', 'intent'],
      ['--target-copy', 'targetCopy'],
      ['--to', 'to'],
      ['--preset', 'preset'],
      ['--ledger', 'ledger'],
      ['--allow', 'allow'],
    ];
    const matched = valued.find(([flag]) => arg === flag || arg.startsWith(`${flag}=`));
    if (matched !== undefined) {
      const [flag, key] = matched;
      const value = arg.startsWith(`${flag}=`) ? arg.slice(flag.length + 1) : argv[++index];
      if (value === undefined || value.length === 0) {
        options.error = `опция ${flag} требует значение`;
        return options;
      }
      options[key] = value;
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

  if (options.apply && options.dryRun) {
    options.error = 'выберите одно: --apply или --dry-run';
    return options;
  }
  if (positionals.length > 0 && positionals[0] === 'mask') {
    options.command = 'mask';
    const sub = positionals[1];
    if (sub === undefined) {
      options.error = 'команда mask требует подкоманду: mask skills';
      return options;
    }
    if (sub !== 'skills') {
      options.error = `неизвестная подкоманда mask: "${sub}" (ожидается skills)`;
      return options;
    }
    options.subcommand = 'skills';
    if (positionals.length > 2) {
      options.error = `лишний аргумент: "${positionals[2]}"`;
      return options;
    }
    return rejectPnpmFlags(options);
  }
  if (positionals.length > 0 && (positionals[0] === 'plan' || positionals[0] === 'apply')) {
    const head = positionals[0];
    if (positionals[1] === undefined) {
      options.command = head;
      return rejectPnpmFlags(options);
    }
    if (positionals[1] !== 'deploy') {
      options.error = `неизвестная подкоманда ${head}: "${positionals[1]}" (ожидается deploy)`;
      return options;
    }
    if (positionals.length > 2) {
      options.error = `лишний аргумент: "${positionals[2]}"`;
      return options;
    }
    options.command = head;
    options.subcommand = 'deploy';
    return options;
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

  return rejectPnpmFlags(options);
}

/** `--pnpm-flag` belongs to the deploy subcommands only; reject it elsewhere. */
function rejectPnpmFlags(options: CliOptions): CliOptions {
  if (options.pnpmFlags.length > 0) {
    options.error = 'опция --pnpm-flag применима только к plan deploy / apply deploy';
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

  const writeOptions = {
    profile: options.profile,
    targetCopy: options.targetCopy,
    intent: options.intent,
    iKnow: options.iKnow,
    last: options.last,
    to: options.to,
    format: options.format,
    pnpmFlags: options.pnpmFlags,
    env,
  };

  switch (options.command) {
    case 'check':
      return runCheck({
        profile: options.profile,
        format: options.format,
        preset: options.preset,
        ledger: options.ledger,
        env,
      });
    case 'plan':
      return options.subcommand === 'deploy'
        ? runPlanDeploy({ ...writeOptions, env })
        : runPlan(writeOptions);
    case 'apply':
      return options.subcommand === 'deploy'
        ? runApplyDeploy({ ...writeOptions, env })
        : runApply(writeOptions);
    case 'diff':
      return runDiff(writeOptions);
    case 'rollback':
      return runRollback(writeOptions);
    case 'mask':
      return runMaskSkills({
        profile: options.profile,
        preset: options.preset,
        allow: options.allow,
        allowNone: options.allowNone,
        targetCopy: options.targetCopy,
        iKnow: options.iKnow,
        apply: options.apply,
        format: options.format,
        env,
      });
  }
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
