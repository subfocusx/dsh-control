/**
 * `dsh-control check` — read-only capability diagnostics for one DSH profile.
 *
 * What it does:
 *   1. composes the profile tree with the engine's own `--dump-config` (on a
 *      mirror of the profile directory), or falls back to the profile layer and
 *      says `source: "profile-only"`;
 *   2. extracts the presets declared by the profile layer and reports, per
 *      preset, the declared skills/tools/model/isolation;
 *   3. states explicit enforcement levels: `declared` / `visible` are
 *      configuration facts, `unverified` marks what only a runtime could settle.
 *
 * What it never does: write to disk, evaluate `!!js`, boot an app profile,
 * restart a service, or invent a number. `tools.count` is always `null` because
 * the real tool set is a runtime fact.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import process from 'node:process';

import {
  PathError,
  assertProfileExists,
  resolveProfilePatchPath,
  type Env,
} from '../lib/paths.ts';
import { composeProfile, type ComposeOptions, type ComposeResult } from '../lib/compose.ts';
import { buildPresetReports } from '../lib/presets.ts';
import { readLedger, resolveLedgerPath, type Ledger } from '../lib/ledger.ts';
import { formatReport, type CheckReport, type Format } from '../lib/report.ts';

export type CheckOptions = {
  profile: string;
  format: Format;
  /** Only report this preset id; `null` reports every managed preset. */
  preset?: string | null;
  /** Journal path; `null`/absent falls back to `<repo>/evidence/measured-latest.json`. */
  ledger?: string | null;
  env?: Env;
  /** Injectable clock, keeps output deterministic in tests. */
  now?: () => Date;
  /** Test seam: composition options (engine runner, engine path, temp dir). */
  compose?: Omit<ComposeOptions, 'profile' | 'env'>;
};

/** sha256 of a file, or null when it cannot be read. */
export function sha256File(filePath: string): string | null {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch {
    return null;
  }
}

/** Assemble the report from a composition result. */
export function buildReport(options: {
  profile: string;
  composition: ComposeResult;
  env?: Env;
  now?: () => Date;
  /** Parsed journal, or `null` when there is none. */
  ledger?: Ledger | null;
  /** Absolute journal path, for `meta.ledger`. */
  ledgerPath?: string | null;
}): CheckReport {
  const env = options.env ?? process.env;
  const composition = options.composition;
  const ledger = options.ledger ?? null;
  const { presets, skipped, missing } = buildPresetReports(composition.tree, {
    managedPresetIds: composition.managedPresetIds,
    env,
    profile: options.profile,
    enginePath: composition.engine,
    ledger,
  });

  const metaNotes: string[] = [];
  metaNotes.push(
    composition.source === 'composed'
      ? 'source=composed: дерево получено из --dump-config движка на зеркале профиля; !!js не вычислялся'
      : 'source=profile-only: движок недоступен, дерево собрано упрощённым алгоритмом (не полное дерево движка)',
  );
  metaNotes.push('tools.count=null: фактический набор инструментов не выводится из конфигурации, требуется runtime');
  if (ledger !== null) {
    metaNotes.push(
      `measured: из журнала ${options.ledgerPath ?? '?'} (generatedAt=${ledger.generatedAt ?? '?'}); ` +
        `записей: ${String(ledger.presets.length)}`,
    );
  } else {
    metaNotes.push(
      `measured=null: журнала замеров нет по пути ${options.ledgerPath ?? '?'} — числа не подставляются`,
    );
  }
  metaNotes.push('enforcement: declared/visible — из конфигурации; verified в этой версии не выставляется');
  if (composition.unknownTags.length > 0) {
    const tags = [...new Set(composition.unknownTags.map((tag) => tag.tag))].join(', ');
    metaNotes.push(`неизвестные YAML-теги сохранены как сырые значения: ${tags}`);
  }
  if (skipped.length > 0) {
    metaNotes.push(
      `поставленные бандлом пресеты, которых не касается профильный слой, в отчёт не включены: ${skipped.join(', ')}`,
    );
  }
  if (missing.length > 0) {
    metaNotes.push(`профильный слой объявляет пресеты, которых нет в дереве: ${missing.join(', ')}`);
  }
  metaNotes.push(...composition.notes);

  return {
    profile: options.profile,
    generatedAt: (options.now ?? (() => new Date()))().toISOString(),
    source: composition.source,
    presets,
    meta: {
      readOnly: true,
      ledger:
        options.ledgerPath === undefined || options.ledgerPath === null
          ? null
          : { path: options.ledgerPath, generatedAt: ledger?.generatedAt ?? null },
      notes: metaNotes,
    },
  };
}

/**
 * Run `check`: prints the report to stdout, diagnostics to stderr.
 * @returns the process exit code (0 on success, 1 on a readable path error).
 */
export function runCheck(options: CheckOptions): number {
  const env = options.env ?? process.env;
  const now = options.now ?? (() => new Date());
  const patchPath = resolveProfilePatchPath(options.profile, env);
  const requestedPreset = options.preset?.trim();
  const presetFilter =
    requestedPreset !== undefined && requestedPreset.length > 0 ? requestedPreset : null;

  try {
    assertProfileExists(options.profile, env);
    const hashBefore = sha256File(patchPath);

    const composition = composeProfile({
      ...options.compose,
      profile: options.profile,
      env,
    });

    const ledgerPath = resolveLedgerPath(options.ledger);
    const ledgerRead = readLedger(ledgerPath);
    if (!ledgerRead.ok) {
      process.stderr.write(`warning: ${ledgerRead.error} (${ledgerRead.path}); measured=null\n`);
    }
    const ledger = ledgerRead.ok ? ledgerRead.ledger : null;

    const report = buildReport({
      profile: options.profile,
      composition,
      env,
      now,
      ledger,
      ledgerPath,
    });
    if (!ledgerRead.ok) {
      report.meta.notes.push(`журнал замеров не прочитан: ${ledgerRead.error} (${ledgerRead.path})`);
    }

    if (presetFilter !== null) {
      const selected = report.presets.filter((preset) => preset.id === presetFilter);
      if (selected.length === 0) {
        process.stderr.write(
          `error: пресет "${presetFilter}" не найден в отчёте; есть: ${
            report.presets.map((preset) => preset.id).join(', ') || '—'
          }\n`,
        );
        return 2;
      }
      report.presets = selected;
      report.meta.notes.push(`фильтр --preset ${presetFilter}: показан только этот пресет`);
    }

    for (const line of composition.diagnostics) process.stderr.write(`note: ${line}\n`);
    if (composition.engine === null) {
      process.stderr.write('warning: движок DSH не найден, отчёт помечен source=profile-only\n');
    }

    const hashAfter = sha256File(patchPath);
    if (hashBefore !== hashAfter) {
      process.stderr.write(
        `error: профильный патч изменился во время проверки (${hashBefore ?? 'нет'} → ${hashAfter ?? 'нет'})\n`,
      );
      return 1;
    }
    process.stderr.write(
      `note: readOnly=true, sha256 профильного патча до/после совпадает: ${hashAfter ?? 'файл отсутствует'}\n`,
    );

    // Diagnostics stay on stderr so that --format json keeps stdout machine-clean.
    process.stdout.write(`${formatReport(report, options.format)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof PathError) {
      process.stderr.write(`error: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}
