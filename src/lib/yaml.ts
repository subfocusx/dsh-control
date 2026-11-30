/**
 * Cordis-dialect YAML parsing.
 *
 * DSH profile patches and their composed dump are YAML documents that may carry
 * custom tags: `!!js` holds a JavaScript expression that the loader evaluates at
 * boot. Those values are data for nobody but the engine, so this module never
 * evaluates them: every `!!js` node becomes a {@link JsExpr} marker carrying the
 * raw source text, and any other unknown tag is kept as its raw scalar value.
 *
 * Requirements this module satisfies:
 *   - unknown tags must not break parsing (`unknownTags: 'keep'`, the default);
 *   - `unknownTags: 'error'` turns the first unknown tag into a readable error;
 *   - a syntax error becomes a {@link YamlError} with a line/column number.
 */

import { LineCounter, parseDocument, visit, type Document } from 'yaml';

/** Tags this dialect understands; everything else counts as unknown. */
export const KNOWN_CORDIS_TAGS: readonly string[] = ['tag:yaml.org,2002:js'];

/** Raw `!!js` expression: preserved verbatim, never executed. */
export class JsExpr {
  readonly tag: string;
  readonly source: string;

  constructor(tag: string, source: string) {
    this.tag = tag;
    this.source = source;
  }

  toString(): string {
    return this.source;
  }

  toJSON(): { __js: string } {
    return { __js: this.source };
  }
}

/** Type guard for {@link JsExpr} markers. */
export function isJsExpr(value: unknown): value is JsExpr {
  return value instanceof JsExpr;
}

/** Machine-readable parse failure. */
export class YamlError extends Error {
  readonly code = 'YAML_PARSE_ERROR';
  readonly line: number | null;
  readonly column: number | null;

  constructor(message: string, line: number | null, column: number | null) {
    super(message);
    this.name = 'YamlError';
    this.line = line;
    this.column = column;
  }
}

/** One tag the parser saw but does not understand. */
export type UnknownTag = {
  tag: string;
  line: number | null;
  column: number | null;
};

/** Parsed document plus the tags that were kept verbatim. */
export type ParsedYaml = {
  value: unknown;
  unknownTags: UnknownTag[];
};

/** How to treat tags outside {@link KNOWN_CORDIS_TAGS}. */
export type UnknownTagMode = 'keep' | 'error';

export type ParseYamlOptions = {
  /** `keep` (default) preserves the raw scalar, `error` rejects the document. */
  unknownTags?: UnknownTagMode;
  /** Label used in error messages, typically the file path. */
  label?: string;
};

type PositionedError = Error & {
  linePos?: [{ line: number; col: number }, { line: number; col: number }];
  pos?: [number, number];
};

function describe(error: unknown): { message: string; line: number | null; column: number | null } {
  if (typeof error !== 'object' || error === null) {
    return { message: String(error), line: null, column: null };
  }
  const positioned = error as PositionedError;
  const first = positioned.linePos?.[0];
  const line = typeof first?.line === 'number' ? first.line : null;
  const column = typeof first?.col === 'number' ? first.col : null;
  const raw = typeof positioned.message === 'string' ? positioned.message : String(error);
  // yaml appends "at line N, column M:" and a source frame; keep the sentence only.
  const firstLine = raw.split('\n')[0] ?? raw;
  const message = firstLine.replace(/ at line \d+, column \d+:?$/, '').trim();
  return { message, line, column };
}

function positionOf(lineCounter: LineCounter, offset: number | undefined): { line: number | null; column: number | null } {
  if (typeof offset !== 'number') return { line: null, column: null };
  const pos = lineCounter.linePos(offset);
  return { line: pos.line, column: pos.col };
}

function collectUnknownTags(doc: Document.Parsed, lineCounter: LineCounter): UnknownTag[] {
  const found: UnknownTag[] = [];
  visit(doc, {
    Node(_key, node) {
      const tag = typeof node.tag === 'string' ? node.tag : undefined;
      if (tag === undefined || tag.length === 0) return;
      if (KNOWN_CORDIS_TAGS.includes(tag)) return;
      const offset = node.range?.[0];
      found.push({ tag, ...positionOf(lineCounter, offset) });
    },
  });
  return found;
}

/** Render a tag the way it is written in the file (`tag:yaml.org,2002:js` -> `!!js`). */
export function displayTag(tag: string): string {
  if (tag.startsWith('!')) return tag;
  const prefix = 'tag:yaml.org,2002:';
  return tag.startsWith(prefix) ? `!!${tag.slice(prefix.length)}` : `!<${tag}>`;
}

/**
 * Parse a Cordis-dialect YAML text into a mutable `yaml` Document.
 *
 * This is the write-layer entry point: it keeps comments, blank lines and the
 * original quoting style, because `Document#toString()` reproduces the source
 * byte for byte until a node is actually changed. `!!js` values become
 * {@link JsExpr} markers, so serializing puts the expression source back.
 *
 * @throws {YamlError} on a syntax error.
 */
export function parseCordisDocument(text: string, options: { label?: string } = {}): Document.Parsed {
  const label = options.label ?? 'YAML';
  const doc = parseDocument(text, {
    logLevel: 'silent',
    prettyErrors: true,
    customTags: [
      {
        tag: 'tag:yaml.org,2002:js',
        resolve: (value: string | null) => new JsExpr('tag:yaml.org,2002:js', value ?? ''),
      },
    ],
  });
  if (doc.errors.length > 0) {
    const described = describe(doc.errors[0]);
    const where = described.line === null ? '' : ` (строка ${described.line}, столбец ${described.column ?? 1})`;
    throw new YamlError(`${label}: ошибка разбора YAML: ${described.message}${where}`, described.line, described.column);
  }
  return doc;
}

/**
 * Parse a Cordis-dialect YAML document.
 *
 * Never throws for unknown tags in `keep` mode; throws {@link YamlError} for
 * syntax errors and, in `error` mode, for the first unknown tag.
 */
export function parseCordisYaml(text: string, options: ParseYamlOptions = {}): ParsedYaml {
  const mode = options.unknownTags ?? 'keep';
  const label = options.label ?? 'YAML';
  const lineCounter = new LineCounter();

  const doc = parseDocument(text, {
    lineCounter,
    logLevel: 'silent',
    prettyErrors: true,
    customTags: [
      {
        tag: 'tag:yaml.org,2002:js',
        resolve: (value: string | null) => new JsExpr('tag:yaml.org,2002:js', value ?? ''),
      },
    ],
  });

  if (doc.errors.length > 0) {
    const first = doc.errors[0];
    const described = describe(first);
    const where = described.line === null ? '' : ` (строка ${described.line}, столбец ${described.column ?? 1})`;
    throw new YamlError(`${label}: ошибка разбора YAML: ${described.message}${where}`, described.line, described.column);
  }

  const unknownTags = collectUnknownTags(doc, lineCounter);
  if (mode === 'error' && unknownTags.length > 0) {
    const first = unknownTags[0];
    const where = first.line === null ? '' : ` (строка ${first.line}, столбец ${first.column ?? 1})`;
    throw new YamlError(
      `${label}: неизвестный YAML-тег ${displayTag(first.tag)}${where}; поддержаны только ${KNOWN_CORDIS_TAGS.map(displayTag).join(', ')}`,
      first.line,
      first.column,
    );
  }

  return { value: doc.toJS({ maxAliasCount: 1000 }), unknownTags };
}
