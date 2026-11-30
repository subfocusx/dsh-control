/**
 * The skill catalogue of one profile: every skill name the editor can offer,
 * with the state it has for each preset.
 *
 * The screen needs one list, not three: which skills exist at all, which are on
 * for this preset, which are masked, and which exist but are not reachable from
 * this preset's pools. Sources, in the order they are read:
 *
 *   - `$DSH_HOME/skills` and `~/.agents/skills` — the default roots every preset
 *     scans unless it turns `includeDefaultRoots` off;
 *   - `$DSH_HOME/skill-pools/<preset>` — the per-preset pools the controls write
 *     into;
 *   - `customSkillDirs` of the preset itself, plus the mask directory, which are
 *     already part of its own scan.
 *
 * A name can appear in several roots; the catalogue keeps one entry per name and
 * remembers every directory, because `customSkillDirs` order decides which copy
 * wins.
 *
 * @module dsh-control/skill-catalog
 */

import fs from 'node:fs';
import path from 'node:path';

import type { Env } from './paths.ts';
import { resolveDshHome } from './paths.ts';
import { scanSkillRoot } from './skills-scan.ts';
import type { ScannedSkill } from './skills-scan.ts';

/** Where one skill name lives on disk. */
export type SkillSourceDir = {
  /** Directory holding the skill (the one with `SKILL.md`). */
  dir: string;
  /** What the directory is: a shared pool, a preset pool, the user root, a mask. */
  kind: 'user' | 'agents' | 'pool' | 'custom' | 'mask';
};

/** State of one skill for one preset. */
export type SkillState = 'enabled' | 'masked' | 'unavailable';

/** One catalogue row. */
export type SkillCatalogEntry = {
  name: string;
  state: SkillState;
  /** Every directory this name was found in, nearest first. */
  dirs: SkillSourceDir[];
};

/** Tree-wide input: name → directories, gathered once per profile. */
export type SkillUniverse = Map<string, SkillSourceDir[]>;

/**
 * Read every skill root of the profile into one map.
 *
 * The scan is deliberately shallow and forgiving: a missing `skill-pools`
 * directory is normal on a fresh profile, and a skill without a readable
 * `SKILL.md` is reported by the per-root warnings of the preset scan, not here.
 * @param env - environment used to resolve `$DSH_HOME`.
 * @returns name → directories, without duplicates.
 */
export function collectSkillUniverse(env: Env): SkillUniverse {
  const universe: SkillUniverse = new Map();
  const home = resolveDshHome(env);
  const roots: { dir: string; kind: SkillSourceDir['kind'] }[] = [
    { dir: path.join(home, 'skills'), kind: 'user' },
    { dir: path.join(env.HOME ?? String(env['HOME'] ?? ''), '.agents', 'skills'), kind: 'agents' },
  ];
  const poolsDir = path.join(home, 'skill-pools');
  let pools: fs.Dirent[] = [];
  try {
    pools = fs.readdirSync(poolsDir, { withFileTypes: true });
  } catch {
    pools = [];
  }
  for (const entry of pools) {
    if (entry.isDirectory()) roots.push({ dir: path.join(poolsDir, entry.name), kind: 'pool' });
  }

  for (const root of roots) {
    let scanned: { skills: ScannedSkill[]; warnings: string[] } = { skills: [], warnings: [] };
    try {
      scanned = scanSkillRoot({ path: root.dir, source: root.kind === 'agents' ? 'user-agents' : 'user-dsh' });
    } catch {
      scanned = { skills: [], warnings: [] };
    }
    for (const skill of scanned.skills) {
      const dirs = universe.get(skill.name) ?? [];
      if (!dirs.some((item) => item.dir === skill.root)) dirs.push({ dir: skill.root, kind: root.kind });
      universe.set(skill.name, dirs);
    }
  }
  return universe;
}

/**
 * Project the universe onto one preset.
 *
 * `assigned` and `hostProvided` are on, `hiddenByPolicy` are masked, and every
 * other name exists but is outside this preset's pools — the editor shows those
 * as "нет в пулах" and can enable them by writing a mask-free pool entry.
 * @param universe - tree-wide catalogue.
 * @param state - the preset's own scan results.
 * @param extraDirs - directories this preset scans itself (`customSkillDirs`, the mask dir).
 * @returns catalogue rows sorted by name.
 */
export function catalogForPreset(
  universe: SkillUniverse,
  state: { assigned: string[]; hostProvided: string[]; hiddenByPolicy: string[] },
  options: { maskRoot?: string | null } = {},
): SkillCatalogEntry[] {
  const enabled = new Set([...state.assigned, ...state.hostProvided]);
  const masked = new Set(state.hiddenByPolicy);
  const rows = new Map<string, SkillSourceDir[]>();

  for (const [name, dirs] of universe) rows.set(name, [...dirs]);

  const maskRoot = options.maskRoot ?? null;
  for (const name of masked) {
    // A mask can hide a name that exists nowhere else: the stub is the only
    // trace, and the editor must still offer it (to lift the mask).
    const dirs = rows.get(name) ?? [];
    if (maskRoot !== null) {
      const stub = path.join(maskRoot, name);
      if (!dirs.some((item) => item.dir === stub)) dirs.push({ dir: stub, kind: 'mask' });
    }
    rows.set(name, dirs);
  }

  const entries: SkillCatalogEntry[] = [];
  for (const [name, dirs] of rows) {
    const isMasked = masked.has(name);
    const isEnabled = enabled.has(name) && !isMasked;
    entries.push({ name, state: isEnabled ? 'enabled' : isMasked ? 'masked' : 'unavailable', dirs });
  }
  return entries.sort((left, right) => left.name.localeCompare(right.name));
}
