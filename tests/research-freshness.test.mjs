import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { researchUpdates } from '../scripts/content.mjs';

const snapshot = '2026-10-21';
const today = '2026-12-11';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-freshness-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const archive = path.join(root, 'archive');
  fs.mkdirSync(archive);
  return {
    add(id, from, through, directory = 'archive') {
      const proposal = { id, created_at: today + 'T12:00:00Z', coverage: { from, through }, summary: id };
      const changes = [{ target: 'topic-003' }, { target: 'topic-003' }];
      const destination = path.join(root, directory);
      fs.mkdirSync(destination, { recursive: true });
      fs.writeFileSync(path.join(destination, id + '.json'), JSON.stringify(
        directory === 'archive' ? { proposal, changes } : proposal));
    },
    load: (reviewDate = snapshot) => researchUpdates(archive, reviewDate, today),
  };
}

test('freshness falls back to the October snapshot for pending, rejected and declined proposals', t => {
  const state = fixture(t);
  assert.deepEqual(state.load(), []);
  for (const status of ['pending', 'rejected', 'declined']) {
    state.add(status, '2026-11-28', today, 'incoming');
  }
  assert.deepEqual(state.load(), []);
  assert.equal(state.load()[0]?.coverageThrough ?? snapshot, '2026-10-21');
});

test('freshness uses the latest accepted coverage and stays reproducible independently of snapshot', t => {
  const state = fixture(t);
  state.add('rdf-sparql', '2026-11-28', today);
  state.add('older', '2026-11-18', '2026-11-27');
  const updates = state.load();
  assert.deepEqual(updates.map(update => update.id), ['rdf-sparql', 'older']);
  assert.equal(updates[0].coverageThrough, today);
  assert.equal(updates[0].coverageFrom, '2026-11-28');
  assert.deepEqual(updates[0].targets, ['topic-003']);
  assert.deepEqual(state.load(), updates);
  assert.equal(snapshot, '2026-10-21');
});

test('invalid dates, inverted intervals and future calendar dates are rejected', t => {
  const state = fixture(t);
  assert.throws(() => state.load('2026-02-30'), /snapshot date/);
  assert.throws(() => state.load('2026-12-12'), /future/);
  state.add('invalid', '2026-11-31', today);
  assert.throws(() => state.load(), /coverage start/);
  state.add('invalid', today, '2026-12-12');
  assert.throws(() => state.load(), /future/);
  state.add('invalid', today, '2026-12-10');
  assert.throws(() => state.load(), /coverage interval/);
});
