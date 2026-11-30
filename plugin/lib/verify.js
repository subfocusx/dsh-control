/**
 * Offline policy check: expand every preset policy against a saved tool-name
 * dump and report the concrete deny/allow names plus the patterns that matched
 * nothing. No agent, harness or profile is started.
 *
 * @module dsh-tool-visibility/verify
 */

import { expandPolicy, partitionPolicies } from './policy.js'
                                                                                   

/** Names the tool registry had for one preset, as saved from a live session. */
                                               

/** One preset's line in the verification report. */
                               
                
               
                            
                 
                
                     
                                                                       
                           
 

/** The whole report. */
                               
                         
                                                           
                          
                                                         
                           
           
                   
                    
                
                 
                     
   
 

/**
 * Accept either a bare `{ preset: string[] }` map or a dump with a `presets`
 * wrapper. Arrays and other shapes are rejected loudly: a silently empty dump
 * would make every policy look unmatched.
 * @param value - parsed JSON.
 * @returns preset → names.
 */
export function readNameDump(value         )           {
  const source = value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value                           
    : undefined
  if (source === undefined) throw new Error('name dump must be an object')
  const presets = source.presets ?? source
  if (presets === null || typeof presets !== 'object' || Array.isArray(presets)) {
    throw new Error('name dump must contain a preset map')
  }
  const dump           = {}
  for (const [preset, names] of Object.entries(presets                           )) {
    if (!Array.isArray(names) || !names.every(item => typeof item === 'string')) {
      throw new Error(`name dump for preset "${preset}" must be a list of tool names`)
    }
    dump[preset] = [...new Set(names            )]
  }
  if (Object.keys(dump).length === 0) throw new Error('name dump has no presets')
  return dump
}

/**
 * Accept either the plugin config (`{ policies: { ... } }`) or a bare
 * `{ preset: policy }` map as the policy file.
 * @param value - parsed policy file.
 * @returns the preset → policy map.
 */
export function readPolicies(value         )                         {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('policy file must be an object')
  }
  const source = value                           
  const wrapped = source.policies
  if (wrapped === undefined) return source                          
  if (wrapped === null || typeof wrapped !== 'object' || Array.isArray(wrapped)) {
    throw new Error('policy file "policies" must be an object')
  }
  return wrapped                          
}

/**
 * Expand every policy against the dump.
 * @param dump - names per preset.
 * @param policies - configured masks.
 * @param options - `onUnknown` affects reporting only; every unmatched pattern is listed.
 * @returns per-preset expansion and the aggregate totals.
 */
export function verifyPolicies(
  dump          ,
  policies                        ,
  options                            = {},
)               {
  const { valid, problems } = partitionPolicies(policies)
  const rows                 = []
  for (const [preset, names] of Object.entries(dump)) {
    const policy = valid[preset]
    if (policy === undefined) {
      rows.push({ preset, tools: names.length, policy: undefined, allow: [], deny: [], unmatched: [], aliases: [] })
      continue
    }
    const expansion = expandPolicy(policy, names)
    rows.push({
      preset,
      tools: names.length,
      policy,
      allow: expansion.allow,
      deny: expansion.deny,
      unmatched: expansion.unmatched,
      aliases: expansion.aliases,
    })
  }
  const missingPresets = Object.keys(valid).filter(preset => !(preset in dump))
  return {
    presets: rows,
    missingPresets,
    problems,
    totals: {
      presets: rows.length,
      policies: Object.keys(valid).length,
      deny: rows.reduce((sum, row) => sum + row.deny.length, 0),
      allow: rows.reduce((sum, row) => sum + row.allow.length, 0),
      unmatched: rows.reduce((sum, row) => sum + row.unmatched.length, 0),
    },
  }
}

/** Render one policy list as `pattern → count`. */
function renderPatterns(policy                    )         {
  if (policy === undefined) return '—'
  const parts           = []
  for (const pattern of policy.deny ?? []) parts.push(`deny ${pattern}`)
  for (const pattern of policy.allow ?? []) parts.push(`allow ${pattern}`)
  return parts.join(', ') || '—'
}

/**
 * Format a {@link VerifyReport} for a terminal.
 * @param report - result of {@link verifyPolicies}.
 * @param options - `verbose` lists every concrete name under its preset.
 * @returns the text block to print.
 */
export function formatReport(report              , options                                               = {})         {
  const lines           = []
  lines.push('tool-visibility verify')
  lines.push('')
  lines.push('preset       tools  policy  deny  allow  unmatched  patterns')
  lines.push('-----------  -----  ------  ----  -----  ---------  --------')
  for (const row of report.presets) {
    lines.push([
      row.preset.padEnd(11),
      String(row.tools).padStart(5),
      (row.policy === undefined ? 'no' : 'yes').padEnd(6),
      String(row.deny.length).padStart(4),
      String(row.allow.length).padStart(5),
      String(row.unmatched.length).padStart(9),
      renderPatterns(row.policy),
    ].join('  '))
  }
  lines.push('')
  lines.push(`totals: presets=${report.totals.presets} policies=${report.totals.policies} deny=${report.totals.deny} allow=${report.totals.allow} unmatched=${report.totals.unmatched}`)

  const aliasRows = report.presets.filter(row => row.aliases.length > 0)
  if (aliasRows.length > 0) {
    lines.push('')
    lines.push('aliases (expanded to patterns before matching):')
    for (const row of aliasRows) {
      for (const entry of row.aliases) {
        lines.push(`  ${row.preset}: ${entry.alias} -> ${entry.patterns.join(', ')}`)
      }
    }
  }

  const unmatchedRows = report.presets.filter(row => row.unmatched.length > 0)
  if (unmatchedRows.length > 0) {
    lines.push('')
    lines.push('unmatched patterns (no visible tool matched):')
    for (const row of unmatchedRows) {
      for (const pattern of row.unmatched) {
        const mode = options.onUnknown ?? 'match'
        lines.push(`  ${row.preset}: ${pattern} (onUnknown=${mode})`)
      }
    }
  }
  if (report.missingPresets.length > 0) {
    lines.push('')
    lines.push(`policy presets absent from the name dump: ${report.missingPresets.join(', ')}`)
  }
  if (report.problems.length > 0) {
    lines.push('')
    lines.push('rejected policies:')
    for (const problem of report.problems) lines.push(`  ${problem.preset}: ${problem.message}`)
  }
  if (options.verbose === true) {
    for (const row of report.presets) {
      if (row.policy === undefined) continue
      lines.push('')
      lines.push(`${row.preset}: ${row.deny.length} denied, ${row.allow.length} allowed`)
      for (const name of row.deny) lines.push(`  - ${name}`)
    }
  }
  return lines.join('\n')
}

/**
 * Extract tool-visibility policies from a composed `--dump-config` tree, so a
 * reviewer can verify what the profile actually mounted instead of the file
 * that was meant to be mounted.
 * @param tree - parsed top-level array of the dump.
 * @returns policies from every matching row (later rows win, like the loader).
 */
export function policiesFromComposedTree(tree         )                         {
  if (!Array.isArray(tree)) throw new Error('composed tree must be a top-level array')
  let policies                         = {}
  let found = false
  const visit = (node         )       => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item)
      return
    }
    if (node === null || typeof node !== 'object') return
    const row = node                           
    const isPluginRow = row.name === 'dsh-tool-visibility' || row.id === 'tool-visibility'
    if (isPluginRow && row.config !== null && typeof row.config === 'object') {
      const config = row.config                           
      if (config.policies !== null && typeof config.policies === 'object' && !Array.isArray(config.policies)) {
        found = true
        policies = { ...policies, ...config.policies                           }
      }
    }
    for (const value of Object.values(row)) visit(value)
  }
  visit(tree)
  if (!found) throw new Error('composed tree has no dsh-tool-visibility row with policies')
  return policies
}
