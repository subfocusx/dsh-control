import assert from 'node:assert/strict'
import test from 'node:test'
import { globToRegExp, matchesAny } from '../src/glob.ts'

test('* matches any run inside one path segment', () => {
  assert.equal(matchesAny('mcp__google-ads__ads_account', ['mcp__*']), true)
  assert.equal(matchesAny('tool-fs', ['tool-*']), true)
  assert.equal(matchesAny('tool-fs', ['*tool*']), true)
  assert.equal(matchesAny('tool-fs', ['tool-*x']), false)
})

test('* does not cross a slash, ** does', () => {
  assert.equal(matchesAny('a/b', ['a*b']), false)
  assert.equal(matchesAny('a/b', ['a**b']), true)
  assert.equal(matchesAny('a/b/c', ['a/**']), true)
})

test('a pattern is anchored and literal characters are escaped', () => {
  assert.equal(matchesAny('tool.fs', ['tool.fs']), true)
  assert.equal(matchesAny('toolXfs', ['tool.fs']), false)
  assert.equal(matchesAny('xtool-fs', ['tool-fs']), false)
  assert.equal(matchesAny('tool-fs-extra', ['tool-fs']), false)
  assert.equal(matchesAny('a+b(c)', ['a+b(c)']), true)
  assert.equal(matchesAny('aab(c)', ['a+b(c)']), false)
})

test('globToRegExp is anchored', () => {
  assert.equal(globToRegExp('abc').source, '^abc$')
  assert.equal(globToRegExp('*').source, '^[^/]*$')
  assert.equal(globToRegExp('**').source, '^.*$')
})

test('an empty pattern list matches nothing', () => {
  assert.equal(matchesAny('tool-fs', []), false)
})
