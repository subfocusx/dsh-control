/**
 * The measured ledger: the last real observation of what a preset actually saw.
 *
 * Declared facts come from configuration; a tool count, a token count and a
 * presence of MCP tools come from a running session header. The two are never
 * mixed in this repository: the ledger is the only place a measured number may
 * enter a report, it is always dated and always names its source.
 *
 * The file is read-only input. `check` never writes it — the single writer of
 * `$DSH_HOME` stays the CLI's write layer, and this module never touches disk
 * outside a plain read.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { LedgerPresetRecord, LedgerSource, MeasuredReport } from './report.ts';

/** Journal format version this reader understands. */
export const LEDGER_KIND = 'session-header';

/** Repository-relative default journal path (`<repo>/evidence/measured-latest.json`). */
export function defaultLedgerPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, '..', '..', 'evidence', 'measured-latest.json');
}

/** One ledger file, as parsed and validated. */
export type Ledger = {
  generatedAt: string | null;
  source: LedgerSource | null;
  presets: LedgerPresetRecord[];
};

/** Result of reading a ledger: absent is not an error, a broken file is. */
export type LedgerRead =
  | { ok: true; path: string; ledger: Ledger | null }
  | { ok: false; path: string; error: string };

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parse a ledger document.
 *
 * Only the fields the report shows are read; an unknown extra key is ignored so
 * a newer journal keeps working, and a missing one stays `null` instead of being
 * filled with a guess.
 */
export function parseLedger(value: unknown): Ledger {
  if (!isRecord(value)) throw new Error('журнал замера должен быть JSON-объектом');
  const rawPresets = value['presets'];
  if (!Array.isArray(rawPresets)) throw new Error('в журнале замера нет массива presets');

  const presets: LedgerPresetRecord[] = [];
  for (const entry of rawPresets) {
    if (!isRecord(entry)) continue;
    const id = asString(entry['id']);
    if (id === null) continue;
    const skills = Array.isArray(entry['skills'])
      ? entry['skills'].filter((name): name is string => typeof name === 'string')
      : [];
    const sections = isRecord(entry['sections']) ? entry['sections'] : undefined;
    const mcpResourceServers = sections === undefined ? null : sections['mcpResourceServers'] === true
      ? true
      : sections['mcpResourceServers'] === false
        ? false
        : null;
    presets.push({
      id,
      tools: asNumber(entry['tools']),
      mcp: asNumber(entry['mcp']),
      tokens: asNumber(entry['tokens']),
      skills: skills.length === 0 ? [] : skills,
      sections: { mcpResourceServers },
    });
  }

  const rawSource = value['source'];
  const source: LedgerSource | null = isRecord(rawSource)
    ? {
        kind: asString(rawSource['kind']) ?? LEDGER_KIND,
        method: asString(rawSource['method']),
        host: asString(rawSource['host']),
      }
    : null;

  return { generatedAt: asString(value['generatedAt']), source, presets };
}

/**
 * Read a ledger file.
 *
 * An absent file is success with `ledger: null`: "no measurement yet" is a fact,
 * not a failure. A present but unreadable or malformed file is an error the
 * caller reports — silently rendering an empty ledger would hide a broken run.
 */
export function readLedger(filePath: string): LedgerRead {
  if (!fs.existsSync(filePath)) return { ok: true, path: filePath, ledger: null };
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    return { ok: false, path: filePath, error: `не удалось прочитать журнал: ${(error as Error).message}` };
  }
  try {
    return { ok: true, path: filePath, ledger: parseLedger(JSON.parse(raw)) };
  } catch (error) {
    return { ok: false, path: filePath, error: `журнал не разобран: ${(error as Error).message}` };
  }
}

/** Resolve the ledger path to use: an explicit `--ledger`, else the repo default. */
export function resolveLedgerPath(explicit: string | null | undefined): string {
  const trimmed = explicit?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? path.resolve(trimmed) : defaultLedgerPath();
}

/**
 * Measured facts for one preset, or `null` when the journal has no record.
 *
 * Every number is copied verbatim; a field the journal omits stays `null`. The
 * skill list is turned into its count because that is what a screen can compare
 * with a declared pool — the names themselves are not part of the report.
 */
export function measuredFor(presetId: string, ledger: Ledger | null): MeasuredReport | null {
  if (ledger === null) return null;
  const record = ledger.presets.find((entry) => entry.id === presetId);
  if (record === undefined) return null;
  return {
    tools: record.tools,
    mcp: record.mcp,
    tokens: record.tokens,
    skills: record.skills.length,
    sections: { mcpResourceServers: record.sections.mcpResourceServers },
    generatedAt: ledger.generatedAt,
    source: ledger.source,
  };
}
