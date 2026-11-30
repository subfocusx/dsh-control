/**
 * One shape for the machine-readable plan of a write command.
 *
 * The panel does not run the CLI's human output: it asks for `--format json` and
 * draws what it gets. So the plan shape is a contract, and this module is its
 * single producer:
 *
 *   readOnly      always `true` — this document describes a plan, nothing was
 *                 written. `false` only ever appears in the `--apply` answer;
 *   changes       the human-sized list of what will happen, one line each;
 *   diff          the unified diff of the profile patch, `null` when empty;
 *   wouldWrite    exactly what appears on disk plus how many patch lines move,
 *                 so the page can state the size of the change instead of
 *                 guessing it from the diff;
 *   idempotent    `true` when nothing changes; then `diff` is empty too, and the
 *                 page shows "Изменений нет" rather than an empty editor;
 *   notes         informational lines;
 *   warnings      lines that matter: an entry will be replaced, a mask will be
 *                 lifted, a directory outside the target is being ignored.
 */

import { unifiedDiff, type DiffOptions } from './diff.ts';

/** One human-sized statement about the plan. */
export type PlanChange = {
  /** `patch` edits the profile patch, `file`/`dir` appear on disk. */
  kind: 'patch' | 'file' | 'dir';
  summary: string;
};

/** What a plan would leave behind on disk. */
export type PlanWouldWrite = {
  /** Absolute paths of files that would be created. */
  files: string[];
  /** Absolute paths of directories that would be created. */
  dirs: string[];
  /** Changed lines in the patch (added + removed, diff headers excluded). */
  patchLines: number;
  /** Added lines only. */
  added: number;
  /** Removed lines only. */
  removed: number;
};

/** The machine-readable plan. */
export type PlanReport = {
  command: string;
  readOnly: true;
  profile: string;
  patchPath: string;
  live: boolean;
  target: Record<string, unknown>;
  changes: PlanChange[];
  diff: string | null;
  notes: string[];
  warnings: string[];
  ops: unknown[];
  wouldWrite: PlanWouldWrite;
  idempotent: boolean;
  sha256Before: string | null;
  sha256After: string | null;
};

/** Count the real (non-header) added and removed lines of a unified diff. */
export function diffStats(diff: string): { added: number; removed: number; patchLines: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added += 1;
    else if (line.startsWith('-')) removed += 1;
  }
  return { added, removed, patchLines: added + removed };
}

/** Build the plan document; an absent diff means an empty change set. */
export function planReport(options: {
  command: string;
  profile: string;
  patchPath: string;
  live: boolean;
  target: Record<string, unknown>;
  changes: PlanChange[];
  diff: string;
  notes: string[];
  warnings: string[];
  ops: unknown[];
  files?: string[];
  dirs?: string[];
  changed: boolean;
  sha256Before: string | null;
  sha256After: string | null;
}): PlanReport {
  const stats = diffStats(options.diff);
  const idempotent = !options.changed && options.diff.trim().length === 0;
  return {
    command: options.command,
    readOnly: true,
    profile: options.profile,
    patchPath: options.patchPath,
    live: options.live,
    target: options.target,
    changes: idempotent ? [] : options.changes,
    diff: options.diff.trim().length === 0 ? null : options.diff,
    notes: [...options.notes],
    warnings: [...options.warnings],
    ops: [...options.ops],
    wouldWrite: {
      files: idempotent ? [] : [...(options.files ?? [])],
      dirs: idempotent ? [] : [...(options.dirs ?? [])],
      patchLines: stats.patchLines,
      added: stats.added,
      removed: stats.removed,
    },
    idempotent,
    sha256Before: options.sha256Before,
    sha256After: options.sha256After,
  };
}

/** The unified diff used in every plan, so the panel sees one format. */
export function planDiff(before: string, after: string, targetPath: string): string {
  const options: DiffOptions = {
    fromFile: `${targetPath} (current)`,
    toFile: `${targetPath} (planned)`,
  };
  return unifiedDiff(before, after, options);
}

/** The CLI command that reproduces a plan by hand, shown by the panel's copy button. */
export function planCommandLine(options: {
  command: string;
  preset: string;
  action: string;
  value?: string | null;
}): string {
  const base = 'dsh-control';
  if (options.action === 'mcp-hidden' || options.action === 'mcp-available') {
    return `${base} mcp set --preset ${options.preset} --state ${options.action === 'mcp-hidden' ? 'hidden' : 'available'}`;
  }
  if (options.action === 'skill-catalog') {
    return `${base} skills catalog --preset ${options.preset} --add ${options.value ?? '<dir>'}`;
  }
  if (options.action === 'skill-grant') {
    return `${base} skills grant --preset ${options.preset} --skill ${options.value ?? '<skill>'}`;
  }
  if (options.action === 'skill-revoke') {
    return `${base} skills revoke --preset ${options.preset} --skill ${options.value ?? '<skill>'}`;
  }
  return `${base} ${options.command}`;
}
