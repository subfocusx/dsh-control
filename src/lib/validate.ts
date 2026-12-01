/**
 * Validation gate (docs/v0-plan.md, B4).
 *
 * The candidate patch is installed into a throwaway *mirror* of the profile
 * directory (never the target copy, never the live profile) and the engine's own
 * two boot-free dumps are run against it:
 *
 *   `--dump-config`          composes every layer; a parse/compose error is fatal;
 *   `--dump-config-schema`   builds the profile's JSON Schema and reports
 *                            diagnostics per config path.
 *
 * The live profile already produces pre-existing schema diagnostics (for
 * example every agent-preset row is reported as an "unrecognized Loader tree
 * carrier"). Rejecting those would make any change impossible, so the gate runs
 * the schema dump for the *current* patch as a baseline too and blocks only on
 * NEW error diagnostics. The baseline counts are printed, never hidden.
 *
 * Any failure means: exit code 2, file untouched, diff not applied.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ComposeError,
  buildProfileMirror,
  defaultRunEngine,
  resolveEnginePath,
  type EngineRun,
  type EngineRunResult,
  type Row,
} from './compose.ts';
import { PATCH_FILENAME, type Env } from './paths.ts';
import { checkKnownFieldTypes } from './field-types.ts';
import { parseCordisDocument, parseCordisYaml } from './yaml.ts';

export type GateStatus = 'ok' | 'fail';

export type GateReport = {
  dumpConfig: GateStatus;
  dumpConfigSchema: GateStatus;
  /** Top-level rows of the composed tree after the change, or null on failure. */
  treeRows: number | null;
};

export type SchemaDiagnostic = {
  level: string;
  path?: string;
  message: string;
};

export type ValidationResult = {
  ok: boolean;
  gate: GateReport;
  /** Parsed composed tree before / after the change (null when unavailable). */
  treeBefore: Row[] | null;
  treeAfter: Row[] | null;
  engine: string | null;
  /** Full engine output for every failure; the CLI prints these verbatim. */
  errors: string[];
  /** Short facts for the report (baseline counts, source of the tree). */
  diagnostics: string[];
  baseline: {
    treeRows: number | null;
    schemaErrors: number;
    schemaComplete: boolean | null;
  };
  /** Schema error diagnostics introduced by the candidate patch. */
  newSchemaErrors: SchemaDiagnostic[];
  /** How the engine behaved: calls made, retries after transient failures. */
  engineCalls: { label: string; attempts: number; seconds: number; transient: string | null }[];
  /** True when the retry budget ran out before a call could succeed. */
  exhausted: boolean;
};

export type ValidateOptions = {
  profile: string;
  /** Directory of the profile copy whose patch is being changed. */
  profileDir: string;
  /** Candidate patch text. */
  patchText: string;
  env?: Env;
  /** Explicit engine path; otherwise auto-detected. */
  enginePath?: string | null;
  /** Test seam. */
  runEngine?: EngineRun;
  timeoutMs?: number;
  /** Attempts per engine call when the failure looks transient (default 3). */
  attempts?: number;
  /** Pause between attempts, milliseconds (default 2000). */
  pauseMs?: number;
  /** Total budget of the gate in milliseconds (default 240_000). */
  budgetMs?: number;
  /** Temp directory for the two mirrors (defaults to `os.tmpdir()`). */
  tmpDir?: string;
  /** Reports every engine call before it starts, for a live stage display. */
  onStage?: (stage: { label: 'config' | 'schema'; attempt: number; attempts: number }) => void;
};

type DumpOutcome = {
  ok: boolean;
  tree: Row[] | null;
  stderr: string;
  errors: string[];
  treeRows: number | null;
};

type SchemaOutcome = {
  ok: boolean;
  complete: boolean | null;
  errors: SchemaDiagnostic[];
  stderr: string;
};

function childEnvironment(env: Env, root: string): Record<string, string> {
  const childEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries({ ...process.env, ...env })) {
    if (typeof value === 'string' && !key.startsWith('DSH_CONTROL_')) childEnv[key] = value;
  }
  childEnv.DSH_HOME = root;
  return childEnv;
}

/**
 * Whether an engine failure is worth another attempt.
 *
 * Two families are transient in practice and both were seen on an unchanged
 * profile: a `spawnSync … ETIMEDOUT` (the engine needs longer than the budget
 * for this machine) and `unrecognized Loader tree carrier` (a bundle-loading
 * race that goes away on the next run). A real schema error is never retried:
 * the candidate is broken, and waiting does not fix it.
 * @param result - one engine run.
 * @returns a short reason when the run should be repeated, else null.
 */
function transientReason(result: EngineRunResult): string | null {
  if (result.error !== undefined && /ETIMEDOUT|EAGAIN|ENOMEM|ECONNRESET/u.test(result.error)) {
    return result.error;
  }
  if (result.status !== 0 && /unrecognized Loader tree carrier/u.test(result.stderr)) {
    return 'движок не собрал дерево загрузки (race)';
  }
  return null;
}

/** Sleep synchronously: the gate is one blocking call by design. */
function pause(ms: number): void {
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // A platform without Atomics simply does not pause.
  }
}

function runDump(options: {
  run: EngineRun;
  engine: string;
  profile: string;
  root: string;
  env: Env;
  timeoutMs: number;
  label: string;
}): DumpOutcome {
  const result: EngineRunResult = options.run({
    engine: options.engine,
    args: ['--profile', options.profile, '--dump-config'],
    env: childEnvironment(options.env, options.root),
    cwd: options.root,
    timeoutMs: options.timeoutMs,
  });
  const errors: string[] = [];
  if (result.error !== undefined) {
    return {
      ok: false,
      tree: null,
      stderr: result.stderr,
      errors: [`${options.label}: движок не запустился: ${result.error}`],
      treeRows: null,
    };
  }
  if (result.status !== 0) {
    return {
      ok: false,
      tree: null,
      stderr: result.stderr,
      errors: [
        `${options.label}: --dump-config завершился с кодом ${String(result.status)}`,
        result.stderr.trim(),
      ].filter((line) => line.length > 0),
      treeRows: null,
    };
  }
  try {
    const parsed = parseCordisYaml(result.stdout, { label: `${options.label}: --dump-config` });
    if (!Array.isArray(parsed.value)) throw new ComposeError('DUMP_NOT_A_LIST', 'дерево не массив');
    return {
      ok: true,
      tree: parsed.value as Row[],
      stderr: result.stderr,
      errors,
      treeRows: (parsed.value as Row[]).length,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      tree: null,
      stderr: result.stderr,
      errors: [`${options.label}: не удалось разобрать --dump-config: ${message}`],
      treeRows: null,
    };
  }
}

function runSchema(options: {
  run: EngineRun;
  engine: string;
  profile: string;
  root: string;
  env: Env;
  timeoutMs: number;
  label: string;
}): SchemaOutcome {
  const result: EngineRunResult = options.run({
    engine: options.engine,
    args: ['--profile', options.profile, '--dump-config-schema'],
    env: childEnvironment(options.env, options.root),
    cwd: options.root,
    timeoutMs: options.timeoutMs,
  });
  if (result.error !== undefined) {
    return {
      ok: false,
      complete: null,
      errors: [{ level: 'error', message: `${options.label}: движок не запустился: ${result.error}` }],
      stderr: result.stderr,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      complete: null,
      errors: [
        {
          level: 'error',
          message:
            `${options.label}: --dump-config-schema (код ${String(result.status)}) не вернул JSON: ${message}` +
            (result.stderr.trim().length > 0 ? `\n${result.stderr.trim()}` : ''),
        },
      ],
      stderr: result.stderr,
    };
  }
  const root = parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  const cordis = root['x-cordis'];
  const cordisMap = cordis !== null && typeof cordis === 'object' ? (cordis as Record<string, unknown>) : {};
  const rawDiagnostics = Array.isArray(cordisMap['diagnostics']) ? cordisMap['diagnostics'] : [];
  const errors: SchemaDiagnostic[] = [];
  for (const item of rawDiagnostics) {
    if (item === null || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (record['level'] !== 'error') continue;
    errors.push({
      level: 'error',
      ...(typeof record['path'] === 'string' ? { path: record['path'] } : {}),
      message: typeof record['message'] === 'string' ? record['message'] : JSON.stringify(item),
    });
  }
  return {
    ok: true,
    complete: cordisMap['complete'] === true ? true : cordisMap['complete'] === false ? false : null,
    errors,
    stderr: result.stderr,
  };
}

function countByMessage(errors: SchemaDiagnostic[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const error of errors) counts.set(error.message, (counts.get(error.message) ?? 0) + 1);
  return counts;
}

/** Error diagnostics present after the change but absent from the baseline. */
export function newSchemaErrors(
  baseline: SchemaDiagnostic[],
  after: SchemaDiagnostic[],
): SchemaDiagnostic[] {
  const counts = countByMessage(baseline);
  const fresh: SchemaDiagnostic[] = [];
  for (const error of after) {
    const left = counts.get(error.message) ?? 0;
    if (left > 0) counts.set(error.message, left - 1);
    else fresh.push(error);
  }
  return fresh;
}

/**
 * Run the gate for a candidate patch. Never writes to the profile copy.
 */
export function validatePatch(options: ValidateOptions): ValidationResult {
  const env = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? 90_000;
  const attempts = Math.max(1, options.attempts ?? 3);
  const pauseMs = Math.max(0, options.pauseMs ?? 2_000);
  const budgetMs = Math.max(timeoutMs, options.budgetMs ?? 240_000);
  const startedAt = Date.now();
  const calls: { label: string; attempts: number; seconds: number; transient: string | null }[] = [];
  let exhausted = false;
  const baseRun = options.runEngine ?? defaultRunEngine;
  // Every engine call goes through this: a transient failure is repeated with a
  // pause, and the whole gate stops when its budget is spent instead of waiting
  // for four timeouts in a row.
  const run: EngineRun = (request) => {
    const callStarted = Date.now();
    let last: EngineRunResult | null = null;
    let made = 0;
    let transient: string | null = null;
    const label = request.args.includes('--dump-config-schema') ? 'schema' : 'config';
    while (made < attempts) {
      if (Date.now() - startedAt > budgetMs && made > 0) {
        exhausted = true;
        break;
      }
      // Announced before the engine is spawned, so a stage display shows the
      // attempt that is actually running, not the one that just ended.
      if (options.onStage) options.onStage({ label, attempt: made + 1, attempts });
      last = baseRun(request);
      made += 1;
      transient = transientReason(last);
      if (transient === null) break;
      if (made < attempts) {
        if (Date.now() - startedAt + pauseMs >= budgetMs) {
          exhausted = true;
          break;
        }
        pause(pauseMs);
      }
    }
    calls.push({
      label: request.args.includes('--dump-config-schema') ? 'schema' : 'config',
      attempts: made,
      seconds: Math.round((Date.now() - callStarted) / 100) / 10,
      transient,
    });
    return last as EngineRunResult;
  };
  const engine = options.enginePath === undefined ? resolveEnginePath(env) : options.enginePath;
  const errors: string[] = [];
  const diagnostics: string[] = [];

  const empty: ValidationResult = {
    ok: false,
    gate: { dumpConfig: 'fail', dumpConfigSchema: 'fail', treeRows: null },
    treeBefore: null,
    treeAfter: null,
    engine,
    errors,
    diagnostics,
    baseline: { treeRows: null, schemaErrors: 0, schemaComplete: null },
    newSchemaErrors: [],
    engineCalls: calls,
    exhausted,
  };

  if (engine === null) {
    errors.push(
      'движок DSH не найден: гейт не может проверить патч (укажите DSH_CONTROL_ENGINE или установите @deepseek-ai/dsh)',
    );
    return empty;
  }

  const patchPath = path.join(options.profileDir, PATCH_FILENAME);
  const beforeText = fs.readFileSync(patchPath, 'utf8');
  if (beforeText === options.patchText) {
    diagnostics.push('кандидат совпадает с текущим патчем: гейт прогоняет одну версию');
  }

  // Local guard first: catches wrong field types the engine schema dump cannot
  // see inside a preset's config.plugins[] (for example `order: "не число"`).
  try {
    const candidate = parseCordisDocument(options.patchText, { label: 'кандидат' });
    const violations = checkKnownFieldTypes(candidate);
    if (violations.length > 0) {
      for (const violation of violations) {
        errors.push(`локальная проверка типов: ${violation.path}: ${violation.message}`);
      }
      diagnostics.push('движковые дампы не запускались: кандидат отклонён локальной проверкой типов');
      return { ...empty, errors, diagnostics };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(`кандидат не разбирается как YAML: ${message}`);
    return { ...empty, errors, diagnostics };
  }

  const mirrors: { cleanup: () => void }[] = [];
  try {
    const beforeMirror = buildProfileMirror(options.profile, env, options.tmpDir ?? os.tmpdir(), options.profileDir);
    mirrors.push(beforeMirror);
    const afterMirror = buildProfileMirror(options.profile, env, options.tmpDir ?? os.tmpdir(), options.profileDir);
    mirrors.push(afterMirror);
    fs.writeFileSync(path.join(afterMirror.profileDir, PATCH_FILENAME), options.patchText, 'utf8');

    const dumpBefore = runDump({
      run,
      engine,
      profile: options.profile,
      root: beforeMirror.root,
      env,
      timeoutMs,
      label: 'baseline',
    });
    const dumpAfter =
      beforeText === options.patchText
        ? dumpBefore
        : runDump({
            run,
            engine,
            profile: options.profile,
            root: afterMirror.root,
            env,
            timeoutMs,
            label: 'кандидат',
          });

    const schemaBefore = runSchema({
      run,
      engine,
      profile: options.profile,
      root: beforeMirror.root,
      env,
      timeoutMs,
      label: 'baseline',
    });
    const schemaAfter =
      beforeText === options.patchText
        ? schemaBefore
        : runSchema({
            run,
            engine,
            profile: options.profile,
            root: afterMirror.root,
            env,
            timeoutMs,
            label: 'кандидат',
          });

    errors.push(...dumpBefore.errors, ...dumpAfter.errors);
    const freshSchemaErrors = newSchemaErrors(schemaBefore.errors, schemaAfter.errors);

    // Schema gate: the dump must parse, and it must not introduce new errors.
    const dumpConfigOk = dumpAfter.ok;
    const dumpConfigSchemaOk = schemaAfter.ok && freshSchemaErrors.length === 0;

    if (dumpAfter.ok) {
      diagnostics.push(`--dump-config: собрано строк дерева: ${String(dumpAfter.treeRows ?? 0)}`);
    }
    if (schemaAfter.ok) {
      diagnostics.push(
        `--dump-config-schema: baseline error-диагностик ${String(schemaBefore.errors.length)}, ` +
          `после изменения ${String(schemaAfter.errors.length)}, новых ${String(freshSchemaErrors.length)}`,
      );
    }
    if (schemaBefore.errors.length > 0) {
      diagnostics.push(
        'пре-существующие error-диагностики схемы (baseline) не блокируют запись: они есть и у текущего патча',
      );
    }
    if (freshSchemaErrors.length > 0) {
      for (const error of freshSchemaErrors) {
        errors.push(
          `новая ошибка схемы${error.path === undefined ? '' : ` [${error.path}]`}: ${error.message}`,
        );
      }
    }
    if (freshSchemaErrors.length > 0 && dumpAfter.ok) {
      errors.push(
        'подсказка: если этих ошибок схемы нет у текущего патча, повторите запуск — движок иногда ' +
          'сообщает «unrecognized Loader tree carrier» на неизменённом профиле (гонка загрузки бандлов). ' +
          'Валидация при этом ничего не записала',
      );
    }
    if (!schemaAfter.ok) {
      errors.push(...schemaAfter.errors.map((error) => error.message));
      if (schemaAfter.stderr.trim().length > 0) errors.push(schemaAfter.stderr.trim());
    }
    // The engine itself went quiet: say how long that lasted and what was tried,
    // because the reader's next move (repeat vs. fix) depends on it.
    const quiet = calls.filter((call) => call.transient !== null);
    for (const call of calls) {
      diagnostics.push(
        `движок: ${call.label}, попыток ${String(call.attempts)}, ${String(call.seconds)} с` +
          (call.transient === null ? '' : ` (последняя ошибка: ${call.transient})`),
      );
    }
    if (quiet.length > 0) {
      errors.push(
        `движок не ответил за отведённое время (${quiet.map((call) => call.label).join(', ')}: ` +
          'это таймаут или гонка загрузки бандлов, а не ошибка вашего патча). Файл не изменён: ' +
          'повторите применение — повтор запускает гейт заново',
      );
    }
    if (exhausted) {
      errors.push(
        `бюджет гейта исчерпан (${String(Math.round(budgetMs / 1000))} с): проверка не завершилась, ` +
          'файл не изменён',
      );
    }
    if (!schemaBefore.ok && schemaAfter.ok) {
      diagnostics.push('baseline-прогон схемы завершился ошибкой, но кандидат собрался: сравнивать было не с чем');
    }

    return {
      ok: dumpConfigOk && dumpConfigSchemaOk,
      gate: {
        dumpConfig: dumpConfigOk ? 'ok' : 'fail',
        dumpConfigSchema: dumpConfigSchemaOk ? 'ok' : 'fail',
        treeRows: dumpAfter.treeRows,
      },
      treeBefore: dumpBefore.tree,
      treeAfter: dumpAfter.tree,
      engine,
      errors: [...new Set(errors)].filter((line) => line.length > 0),
      diagnostics,
      baseline: {
        treeRows: dumpBefore.treeRows,
        schemaErrors: schemaBefore.errors.length,
        schemaComplete: schemaBefore.complete,
      },
      newSchemaErrors: freshSchemaErrors,
      engineCalls: calls,
      exhausted,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(`гейт не выполнился: ${message}`);
    return { ...empty, errors };
  } finally {
    for (const mirror of mirrors.reverse()) mirror.cleanup();
  }
}
