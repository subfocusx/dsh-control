#!/usr/bin/env node
/**
 * Offline policy check for dsh-tool-visibility.
 *
 * Usage:
 *   dsh-tool-visibility-verify --names <dump.json> --policies <policies.{json,yml}>
 *   dsh-tool-visibility-verify --names <dump.json> --dump-config <composed.yml>
 *   dsh-tool-visibility-verify --names <dump.json> --policies <p.yml> --verbose --strict
 *
 * Exit codes: 0 = report printed; 1 = bad input / --strict found problems;
 * 2 = usage error.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  formatReport,
  policiesFromComposedTree,
  readNameDump,
  readPolicies,
  verifyPolicies,
} from '../lib/verify.js'

const USAGE = `Usage: verify.mjs --names <dump.json> (--policies <file> | --dump-config <file>) [options]

  --names <file>        JSON tool-name dump: {preset: [name, ...]} or {"presets": {...}}
  --policies <file>     policy file: JSON, or YAML with the plugin's config ({policies: ...})
  --dump-config <file>  composed \`dsh --dump-config\` output; policies are read from the
                        mounted dsh-tool-visibility row instead of a separate file
  --verbose             list every concrete deny name per preset
  --strict              exit 1 when a pattern matched nothing or a policy preset is missing
  --json                print the machine-readable report instead of the table
  -h, --help            this help
`

function parseArgs(argv) {
  const options = { verbose: false, strict: false, json: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '-h' || arg === '--help') return { help: true }
    if (arg === '--verbose') { options.verbose = true; continue }
    if (arg === '--strict') { options.strict = true; continue }
    if (arg === '--json') { options.json = true; continue }
    if (arg === '--names' || arg === '--policies' || arg === '--dump-config') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) throw new UsageError(`${arg} needs a file path`)
      options[arg.slice(2)] = value
      index += 1
      continue
    }
    throw new UsageError(`unknown argument: ${arg}`)
  }
  if (options.names === undefined) throw new UsageError('--names is required')
  if ((options.policies === undefined) === (options['dump-config'] === undefined)) {
    throw new UsageError('pass exactly one of --policies or --dump-config')
  }
  return options
}

class UsageError extends Error {}

async function parseYaml(text) {
  try {
    const module = await import('yaml')
    // `!!js` rows in a composed tree are expected; unresolved-tag warnings are noise here.
    return module.parse(text, { logLevel: 'silent' })
  } catch (error) {
    throw new Error(`YAML input needs the optional "yaml" package: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function parseStructured(file) {
  const text = await readFile(file, 'utf8')
  const extension = path.extname(file).toLowerCase()
  if (extension === '.yml' || extension === '.yaml') return parseYaml(text)
  try {
    return JSON.parse(text)
  } catch {
    return parseYaml(text)
  }
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`verify: ${error.message}\n\n${USAGE}`)
      process.exit(2)
    }
    throw error
  }
  if (options.help === true) {
    console.log(USAGE)
    return 0
  }

  const dump = readNameDump(await parseStructured(options.names))
  const policies = options['dump-config'] !== undefined
    ? policiesFromComposedTree(await parseStructured(options['dump-config']))
    : readPolicies(await parseStructured(options.policies))

  const report = verifyPolicies(dump, policies)
  console.log(`names:    ${options.names} (${Object.keys(dump).length} preset(s))`)
  console.log(`policies: ${options['dump-config'] ?? options.policies}`)
  console.log('')
  console.log(options.json ? JSON.stringify(report, null, 2) : formatReport(report, {
    verbose: options.verbose,
    onUnknown: 'match',
  }))

  const strictFailure = options.strict
    && (report.totals.unmatched > 0 || report.missingPresets.length > 0 || report.problems.length > 0)
  return strictFailure ? 1 : 0
}

main().then(code => { process.exitCode = code }, (error) => {
  console.error(`verify: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
