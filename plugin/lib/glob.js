/**
 * Tool-name globs. Tool names contain no `/`, so `*` and `**` coincide for
 * real names; the split is kept so a pattern can address a path-like name.
 *
 * @module dsh-tool-visibility/glob
 */

const REGEXP_SPECIAL = /[\\^$.|+(){}[\]]/g

/**
 * Compile one glob into an anchored RegExp.
 *
 * `*` matches any run of characters except `/`, `**` matches any run (also
 * across `/`). Every other character is literal. There is no `?`/`[...]`
 * syntax: tool names are plain identifiers, and a pattern that looks like a
 * regexp must not silently become one.
 * @param pattern - glob as written in the policy.
 * @returns the anchored regular expression.
 */
export function globToRegExp(pattern        )         {
  let source = '^'
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index]          
    if (character === '*') {
      if (pattern[index + 1] === '*') {
        source += '.*'
        index += 1
      } else {
        source += '[^/]*'
      }
    } else {
      source += character.replace(REGEXP_SPECIAL, '\\$&')
    }
  }
  return new RegExp(`${source}$`)
}

/**
 * Whether a tool name matches at least one glob.
 * @param name - tool name as registered.
 * @param patterns - globs from one policy list.
 * @returns true when any pattern matches.
 */
export function matchesAny(name        , patterns                   )          {
  return patterns.some(pattern => globToRegExp(pattern).test(name))
}
