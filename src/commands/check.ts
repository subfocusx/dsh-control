/**
 * `dsh-control check` — read-only diagnostics of one DSH profile.
 *
 * v0 skeleton: resolves the profile layer and reports the stable JSON/table
 * schema. It never writes to disk: no temp files, no backups, no patch edits,
 * and it never touches the live profile outside $DSH_HOME.
 *
 * Implemented now: environment/path resolution, existence checks, report
 * rendering, readOnly guarantee. Not implemented yet: YAML parsing, tool
 * attribution, skill visibility, token estimation (presets stays empty).
 */

import process from 'node:process';

import {
  PathError,
  assertProfileExists,
  fileState,
  resolveProfilePatchPath,
  type Env,
} from '../lib/paths.ts';
import { formatReport, type CheckReport, type Format } from '../lib/report.ts';

export type CheckOptions = {
  profile: string;
  format: Format;
  env?: Env;
  /** Injectable clock, keeps output deterministic in tests. */
  now?: () => Date;
};

/** Build the v0 report (no YAML parsing yet, so presets is always empty). */
export function buildReport(
  profile: string,
  now: () => Date = () => new Date(),
): CheckReport {
  return {
    profile,
    generatedAt: now().toISOString(),
    presets: [],
    meta: { readOnly: true },
  };
}

/**
 * Run `check`: prints the report to stdout, diagnostics to stderr.
 * Returns the process exit code (0 on success, 1 on a readable path error).
 * Throws only for unexpected programming errors.
 */
export function runCheck(options: CheckOptions): number {
  const env = options.env ?? process.env;
  const now = options.now ?? (() => new Date());

  try {
    assertProfileExists(options.profile, env);
    const patch = fileState(resolveProfilePatchPath(options.profile, env));

    // Diagnostics go to stderr so that --format json keeps stdout machine-clean.
    if (patch.exists) {
      process.stderr.write(
        `note: patch ${patch.path} найден${patch.bytes === null ? '' : ` (${patch.bytes} байт)`}, разбор YAML в v0 не реализован\n`,
      );
    } else {
      process.stderr.write(`warning: patch не найден: ${patch.path}\n`);
    }
    process.stderr.write('note: readOnly=true, на диск ничего не записано\n');

    const report = buildReport(options.profile, now);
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
