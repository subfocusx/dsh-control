/**
 * The one apply that may be running right now.
 *
 * An apply takes tens of seconds: the gate spawns the engine twice, each call may
 * be retried, and the write plus the read-back come after that. Two things follow:
 *
 *   - the screen has to say *what* is happening, from the CLI's own stderr stages
 *     rather than from a spinner with no words;
 *   - a second press must be impossible. Disabling a button in the client is a
 *     courtesy; this registry is the guarantee. The host refuses a second job
 *     while one is running, so a double click or a stale tab cannot write twice.
 *
 * The stage vocabulary is the CLI's: `writing`, `gate-config k/n`,
 * `gate-schema k/n`, `verify`. Anything unrecognised is kept as it is.
 */

/** One apply in flight, as the screen may describe it. */
export type ApplyJob = {
  /** Monotonic id, so a poll can tell two jobs apart. */
  id: number;
  /** `writing` | `gate-config` | `gate-schema` | `verify` | `done` ... */
  stage: string;
  /** Attempt of the current stage, 1-based; 1 when the stage is not retried. */
  attempt: number;
  /** How many attempts this stage allows (the CLI's `attempts`). */
  attempts: number;
  /** Wall-clock start, in milliseconds. */
  startedAt: number;
  /** Whether the process is still running. */
  running: boolean;
};

/** What the CLI writes to stderr: `stage: <name> [k/n]`. */
const STAGE_LINE = /^stage:\s*([a-z-]+)(?:\s+(\d+)\/(\d+))?$/u;

/**
 * Parse one stage line.
 * @param line - a trimmed stderr line.
 * @returns the stage, or null when the line is not a stage.
 */
export function parseStageLine(line: string): { stage: string; attempt: number; attempts: number } | null {
  const match = STAGE_LINE.exec(line);
  if (match === null) return null;
  const attempt = match[2] === undefined ? 1 : Number(match[2]);
  const attempts = match[3] === undefined ? 1 : Number(match[3]);
  return { stage: match[1], attempt: Number.isFinite(attempt) ? attempt : 1, attempts: Number.isFinite(attempts) ? attempts : 1 };
}

/** The registry: a single slot, because a profile has a single writer. */
export class ApplyRegistry {
  private job: ApplyJob | null = null;

  private nextId = 1;

  /**
   * Take the slot.
   * @returns the new job, or null when one is already running.
   */
  begin(): ApplyJob | null {
    if (this.job !== null && this.job.running) return null;
    this.job = { id: this.nextId, stage: 'starting', attempt: 1, attempts: 1, startedAt: Date.now(), running: true };
    this.nextId += 1;
    return this.job;
  }

  /**
   * Record a stage line for the running job.
   * @param line - a stderr line; non-stage lines are ignored.
   * @returns the job, for chaining.
   */
  stage(line: string): ApplyJob | null {
    if (this.job === null || !this.job.running) return this.job;
    const parsed = parseStageLine(line);
    if (parsed !== null) {
      this.job.stage = parsed.stage;
      this.job.attempt = parsed.attempt;
      this.job.attempts = parsed.attempts;
    }
    return this.job;
  }

  /**
   * Free the slot.
   * @param stage - the final stage name, `done` or `failed`.
   * @returns nothing.
   */
  end(stage: 'done' | 'failed'): void {
    if (this.job === null) return;
    this.job.stage = stage;
    this.job.running = false;
  }

  /** The current job, running or just finished, or null. */
  current(): ApplyJob | null {
    return this.job === null ? null : { ...this.job };
  }

  /** Whether an apply is running. */
  busy(): boolean {
    return this.job !== null && this.job.running;
  }
}
