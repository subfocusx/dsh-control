#!/usr/bin/env node
/**
 * Build lib/ with Node's own type stripper — no compiler dependency.
 *
 * `module.stripTypeScriptTypes` erases TypeScript syntax (the plugin uses only
 * erasable features). Relative `.ts` import specifiers are rewritten to `.js`
 * so the emitted modules resolve against the emitted modules, and the public
 * type declarations are copied from types/index.d.ts.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = path.join(root, 'src')
const libDir = path.join(root, 'lib')
const typesDir = path.join(root, 'types')

rmSync(libDir, { recursive: true, force: true })
mkdirSync(libDir, { recursive: true })

for (const file of readdirSync(srcDir).filter(name => name.endsWith('.ts')).sort()) {
  const source = readFileSync(path.join(srcDir, file), 'utf8')
  const stripped = stripTypeScriptTypes(source, { mode: 'strip' })
  const output = stripped.replace(/(from\s+|import\()(['"])(\.{1,2}\/[^'"]+)\.ts\2/g, '$1$2$3.js$2')
  writeFileSync(path.join(libDir, file.replace(/\.ts$/, '.js')), output, 'utf8')
}

const declarations = readFileSync(path.join(typesDir, 'index.d.ts'), 'utf8')
writeFileSync(path.join(libDir, 'index.d.ts'), declarations, 'utf8')

console.log(`built ${readdirSync(libDir).length} file(s) into ${path.relative(process.cwd(), libDir)}`)
