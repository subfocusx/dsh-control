/**
 * Minimal line-based unified diff.
 *
 * The write-layer never rewrites a file wholesale: it edits YAML nodes, so the
 * only useful review artefact is a line diff of the exact text. This is a
 * plain LCS diff with unified hunks and no third-party dependency.
 */

export type DiffHunk = {
  aStart: number;
  aLines: number;
  bStart: number;
  bLines: number;
  lines: { type: ' ' | '-' | '+'; text: string }[];
};

export type DiffOptions = {
  /** File name for the `---` header. */
  fromFile?: string;
  /** File name for the `+++` header. */
  toFile?: string;
  /** Unchanged lines shown around a change (default 3). */
  context?: number;
};

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

type Step = { type: ' ' | '-' | '+'; text: string; aIndex: number; bIndex: number };

/** Build the edit script from an LCS table. */
function editScript(a: string[], b: string[]): Step[] {
  const n = a.length;
  const m = b.length;
  // dp[i][j] = LCS length of a[i..] and b[j..]
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const next = dp[i + 1];
    for (let j = m - 1; j >= 0; j -= 1) {
      row[j] = a[i] === b[j] ? next[j + 1] + 1 : Math.max(next[j], row[j + 1]);
    }
  }

  const steps: Step[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      steps.push({ type: ' ', text: a[i], aIndex: i, bIndex: j });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      steps.push({ type: '-', text: a[i], aIndex: i, bIndex: j });
      i += 1;
    } else {
      steps.push({ type: '+', text: b[j], aIndex: i, bIndex: j });
      j += 1;
    }
  }
  while (i < n) {
    steps.push({ type: '-', text: a[i], aIndex: i, bIndex: j });
    i += 1;
  }
  while (j < m) {
    steps.push({ type: '+', text: b[j], aIndex: i, bIndex: j });
    j += 1;
  }
  return steps;
}

/** Group an edit script into hunks with `context` unchanged lines around changes. */
export function diffHunks(a: string[], b: string[], context = 3): DiffHunk[] {
  const steps = editScript(a, b);
  const changed = steps.map((step) => step.type !== ' ');
  const hunks: DiffHunk[] = [];

  let index = 0;
  while (index < steps.length) {
    if (!changed[index]) {
      index += 1;
      continue;
    }
    let start = Math.max(0, index - context);
    let end = index;
    // Extend the hunk while another change falls inside the context window.
    while (end < steps.length) {
      if (changed[end]) {
        end += 1;
        continue;
      }
      const nextChange = changed.indexOf(true, end);
      if (nextChange >= 0 && nextChange - end <= context * 2) {
        end = nextChange + 1;
        continue;
      }
      break;
    }
    const stop = Math.min(steps.length, end + context);
    const slice = steps.slice(start, stop);

    const aStart = slice.find((step) => step.type !== '+')?.aIndex ?? slice[0]?.aIndex ?? 0;
    const bStart = slice.find((step) => step.type !== '-')?.bIndex ?? slice[0]?.bIndex ?? 0;
    const aLines = slice.filter((step) => step.type !== '+').length;
    const bLines = slice.filter((step) => step.type !== '-').length;

    hunks.push({
      aStart,
      aLines,
      bStart,
      bLines,
      lines: slice.map((step) => ({ type: step.type, text: step.text })),
    });
    index = stop;
    start = stop;
  }
  return hunks;
}

function range(start: number, count: number): string {
  // Unified diff ranges are 1-based; an empty side points at the line before it.
  if (count === 0) return `${String(start)}`;
  return `${String(start + 1)},${String(count)}`;
}

/** Render a unified diff; returns an empty string when the texts are equal. */
export function unifiedDiff(oldText: string, newText: string, options: DiffOptions = {}): string {
  if (oldText === newText) return '';
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const hunks = diffHunks(a, b, options.context ?? 3);
  const lines: string[] = [];
  lines.push(`--- ${options.fromFile ?? 'a'}`);
  lines.push(`+++ ${options.toFile ?? 'b'}`);
  for (const hunk of hunks) {
    lines.push(`@@ -${range(hunk.aStart, hunk.aLines)} +${range(hunk.bStart, hunk.bLines)} @@`);
    for (const line of hunk.lines) lines.push(`${line.type}${line.text}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Number of changed (added + removed) lines, for compact summaries. */
export function countChangedLines(oldText: string, newText: string): number {
  if (oldText === newText) return 0;
  const steps = editScript(splitLines(oldText), splitLines(newText));
  return steps.filter((step) => step.type !== ' ').length;
}
