/**
 * The single apply slot and the stage vocabulary.
 *
 * Two guarantees live here: a second apply is refused while one runs (the client's
 * disabled button is a courtesy, this is the rule), and the stage the screen shows
 * is the CLI's own, parsed from `stage: gate-schema 2/3`.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { ApplyRegistry, parseStageLine } from '../src/apply-job.ts';

test('a stage line is read the way the CLI writes it', () => {
  assert.deepEqual(parseStageLine('stage: writing'), { stage: 'writing', attempt: 1, attempts: 1 });
  assert.deepEqual(parseStageLine('stage: gate-schema 2/3'), { stage: 'gate-schema', attempt: 2, attempts: 3 });
  assert.deepEqual(parseStageLine('stage: gate-config 1/3'), { stage: 'gate-config', attempt: 1, attempts: 3 });
  assert.equal(parseStageLine('gate: новая ошибка схемы: кандидат: …'), null);
  assert.equal(parseStageLine('note: --dump-config: собрано строк дерева: 218'), null);
  assert.equal(parseStageLine(''), null);
});

test('one apply at a time: the second begin is refused while the first runs', () => {
  const registry = new ApplyRegistry();
  const first = registry.begin();
  assert.ok(first !== null);
  assert.equal(registry.busy(), true);
  assert.equal(registry.begin(), null, 'a second writer is refused, not queued');

  registry.end('done');
  assert.equal(registry.busy(), false);
  const second = registry.begin();
  assert.ok(second !== null);
  assert.notEqual(second.id, first.id, 'a new job gets its own id');
});

test('the stage follows the CLI, and the last job stays readable after it ends', () => {
  const registry = new ApplyRegistry();
  const job = registry.begin();
  assert.ok(job !== null);
  registry.stage('stage: writing');
  assert.equal(registry.current()?.stage, 'writing');
  registry.stage('note: something the gate said');
  assert.equal(registry.current()?.stage, 'writing', 'a non-stage line does not move the stage');
  registry.stage('stage: gate-schema 3/3');
  const running = registry.current();
  assert.deepEqual(
    { stage: running?.stage, attempt: running?.attempt, attempts: running?.attempts, running: running?.running },
    { stage: 'gate-schema', attempt: 3, attempts: 3, running: true },
  );
  registry.end('failed');
  const ended = registry.current();
  assert.equal(ended?.running, false);
  assert.equal(ended?.stage, 'failed', 'the screen can stop polling and still describe the end');
  // A stage for a finished job changes nothing.
  registry.stage('stage: verify');
  assert.equal(registry.current()?.stage, 'failed');
});
