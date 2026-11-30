/**
 * Skill-directory scanning with the engine's discovery and policy rules.
 *
 * Mirrors `@deepseek-ai/dsh-skill-filesystem` (0.2.2-rc.5):
 *   - discovery is ONE level deep: a child directory containing `SKILL.md`, or a
 *     `*.md` file directly in the root (`discoverRoot`, src/index.ts:723-760);
 *   - frontmatter is YAML between `---` fences and must carry `name` and
 *     `description` (`parseSkillFile`, src/index.ts:811-854);
 *   - the name must be kebab-case (`isSkillName`, dsh-skill/src/index.ts:35);
 *   - `disable-model-invocation: true` hides the skill from the model and
 *     `user-invocable: false` hides it from the user (src/index.ts:1016-1022).
 *
 * Scanning reads files only. Nothing here evaluates `!!js` or mounts plugins.
 */

import fs from 'node:fs';
import path from 'node:path';

import { parseCordisYaml, isJsExpr } from './yaml.ts';

/** Public kebab-case skill-name grammar. */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Origin bucket of a skill root. */
export type SkillSource = 'custom' | 'user-dsh' | 'user-agents' | 'project-dsh' | 'project-agents';

/** One directory that may contain skills. */
export type SkillScanRoot = {
  path: string;
  source: SkillSource;
  /** `user-dsh` roots skip the `.system` directory, like the engine does. */
  skipSystem?: boolean;
};

/** One discovered skill. */
export type ScannedSkill = {
  name: string;
  description: string;
  /** Visible to the model (not `disable-model-invocation: true`). */
  modelInvocable: boolean;
  /** Visible to the user (not `user-invocable: false`). */
  userInvocable: boolean;
  /** Instruction file that was parsed. */
  file: string;
  source: SkillSource;
  /** Root this skill came from. */
  root: string;
};

/** Per-root outcome, so a missing pool is visible instead of silent. */
export type RootScanSummary = {
  path: string;
  source: SkillSource;
  exists: boolean;
  skills: number;
};

export type ScanResult = {
  skills: ScannedSkill[];
  roots: RootScanSummary[];
  warnings: string[];
};

type Frontmatter = { data: Record<string, unknown>; body: string };

function firstLineOf(raw: string): { lineEnd: number; line: string } | null {
  const index = raw.indexOf('\n');
  if (index < 0) return null;
  return { lineEnd: index, line: raw.slice(0, index).replace(/\r$/, '') };
}

function findClosingFence(raw: string, start: number): { start: number; bodyStart: number } | null {
  let lineStart = start;
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf('\n', lineStart);
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline;
    const line = raw.slice(lineStart, lineEnd).replace(/\r$/, '');
    if (line === '---') {
      return { start: lineStart, bodyStart: nextNewline < 0 ? raw.length : nextNewline + 1 };
    }
    if (nextNewline < 0) return null;
    lineStart = nextNewline + 1;
  }
  return null;
}

/**
 * Parse the YAML frontmatter the way the engine does.
 * @returns the frontmatter map and body, or null when there is no block.
 */
export function parseFrontmatter(raw: string): Frontmatter | null {
  const first = firstLineOf(raw);
  if (first === null || first.line !== '---') return null;
  const start = first.lineEnd + 1;
  const closing = findClosingFence(raw, start);
  if (closing === null) return null;
  const yamlText = raw.slice(start, closing.start);
  let parsed: unknown;
  try {
    parsed = parseCordisYaml(yamlText, { label: 'frontmatter' }).value;
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  return { data: parsed as Record<string, unknown>, body: raw.slice(closing.bodyStart) };
}

/** Boolean frontmatter field: true/false, 1/0, yes/no, on/off are accepted. */
export function frontmatterBoolean(data: Record<string, unknown>, key: string): boolean | undefined {
  if (!Object.hasOwn(data, key)) return undefined;
  const value = data[key];
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1') return true;
  if (value === 0 || value === '0') return false;
  if (typeof value === 'string') {
    switch (value.toLowerCase()) {
      case 'true':
      case 'yes':
      case 'on':
        return true;
      case 'false':
      case 'no':
      case 'off':
        return false;
    }
  }
  throw new TypeError(`frontmatter field "${key}" must be a boolean`);
}

export const LEGACY_INVOCATION_KEYS: Record<string, string> = {
  disableModelInvocation: 'disable-model-invocation',
  modelInvocable: 'disable-model-invocation',
  userInvocable: 'user-invocable',
};

/** Apply the engine's invocation policy rules to parsed frontmatter. */
export function parseInvocationPolicy(data: Record<string, unknown>): {
  modelInvocable: boolean;
  userInvocable: boolean;
} {
  for (const legacy of Object.keys(LEGACY_INVOCATION_KEYS)) {
    if (Object.hasOwn(data, legacy)) {
      throw new TypeError(
        `frontmatter field "${legacy}" is unsupported; use "${LEGACY_INVOCATION_KEYS[legacy]}"`,
      );
    }
  }
  const disableModelInvocation = frontmatterBoolean(data, 'disable-model-invocation');
  const userInvocable = frontmatterBoolean(data, 'user-invocable');
  return {
    modelInvocable: disableModelInvocation !== true,
    userInvocable: userInvocable !== false,
  };
}

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function isDirectory(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

function stringField(data: Record<string, unknown>, key: string): string | undefined {
  const value = data[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function parseSkillFile(file: string, source: SkillSource, root: string): ScannedSkill | string {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return `skill file ${file} ignored: ${error instanceof Error ? error.message : String(error)}`;
  }
  const frontmatter = parseFrontmatter(raw);
  if (frontmatter === null) return `skill file ${file} ignored: missing or invalid YAML frontmatter`;
  const name = stringField(frontmatter.data, 'name');
  const description = stringField(frontmatter.data, 'description');
  if (name === undefined || description === undefined) {
    return `skill file ${file} ignored: frontmatter requires name and description`;
  }
  if (!SKILL_NAME.test(name)) return `skill file ${file} ignored: invalid skill name "${name}"`;
  let invocation: { modelInvocable: boolean; userInvocable: boolean };
  try {
    invocation = parseInvocationPolicy(frontmatter.data);
  } catch (error) {
    return `skill file ${file} ignored: ${error instanceof Error ? error.message : String(error)}`;
  }
  return {
    name,
    description,
    modelInvocable: invocation.modelInvocable,
    userInvocable: invocation.userInvocable,
    file,
    source,
    root,
  };
}

/**
 * Discover skills in one root directory, one level deep.
 * @returns skills in stable name order plus warnings for skipped entries.
 */
export function scanSkillRoot(root: SkillScanRoot): { skills: ScannedSkill[]; warnings: string[] } {
  const skills: ScannedSkill[] = [];
  const warnings: string[] = [];
  if (!isDirectory(root.path)) return { skills, warnings };

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root.path, { withFileTypes: true });
  } catch (error) {
    warnings.push(`каталог скиллов ${root.path} не прочитан: ${error instanceof Error ? error.message : String(error)}`);
    return { skills, warnings };
  }

  // The engine marks every `user-dsh` root with skipSystem (dsh-skill-filesystem roots()).
  const skipSystem = root.skipSystem ?? root.source === 'user-dsh';
  const sorted = [...entries].sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of sorted) {
    if (skipSystem && entry.name === '.system') continue;
    const fullPath = path.join(root.path, entry.name);
    let file: string | null = null;
    if (isDirectory(fullPath)) {
      const candidate = path.join(fullPath, 'SKILL.md');
      if (isFile(candidate)) file = candidate;
    } else if (entry.name.endsWith('.md') && isFile(fullPath)) {
      file = fullPath;
    }
    if (file === null) continue;
    const parsed = parseSkillFile(file, root.source, root.path);
    if (typeof parsed === 'string') warnings.push(parsed);
    else skills.push(parsed);
  }
  return { skills, warnings };
}

/** Discover skills across several roots; duplicates stay, tagged by source. */
export function scanSkillRoots(roots: SkillScanRoot[]): ScanResult {
  const skills: ScannedSkill[] = [];
  const summaries: RootScanSummary[] = [];
  const warnings: string[] = [];
  for (const root of roots) {
    const scanned = scanSkillRoot(root);
    skills.push(...scanned.skills);
    warnings.push(...scanned.warnings);
    summaries.push({
      path: root.path,
      source: root.source,
      exists: isDirectory(root.path),
      skills: scanned.skills.length,
    });
  }
  return { skills, roots: summaries, warnings };
}

/** Root paths a preset's skill-filesystem row contributes. */
export type DeclaredSkillRoots = {
  /** `customSkillDirs` values, verbatim. */
  custom: string[];
  /** `customSkillDirs` entries that were `!!js` expressions (not resolvable statically). */
  unresolved: string[];
  /** `includeDefaultRoots` (engine default: true). */
  includeDefaultRoots: boolean;
};

/**
 * Normalize `customSkillDirs` from a parsed row config.
 * `!!js` entries are reported separately: their value is only known at boot.
 */
export function declaredSkillRoots(config: Record<string, unknown> | undefined): DeclaredSkillRoots {
  const dirs = config?.['customSkillDirs'];
  const custom: string[] = [];
  const unresolved: string[] = [];
  if (Array.isArray(dirs)) {
    for (const entry of dirs) {
      if (typeof entry === 'string' && entry.length > 0) custom.push(entry);
      else if (isJsExpr(entry)) unresolved.push(entry.source);
      else if (entry !== null && typeof entry === 'object') unresolved.push(JSON.stringify(entry));
    }
  } else if (isJsExpr(dirs)) {
    unresolved.push(dirs.source);
  }
  const includeDefaultRoots = config?.['includeDefaultRoots'];
  return {
    custom,
    unresolved,
    includeDefaultRoots: includeDefaultRoots !== false,
  };
}
