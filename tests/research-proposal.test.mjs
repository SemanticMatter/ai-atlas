import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { parseProposal } from '../scripts/validate-research-proposal.mjs';
import { applyOperations, samePublication } from '../scripts/apply-research-update.mjs';
import { verifySubmissionDiff } from '../scripts/process-research-queue.mjs';

const input = () => JSON.parse(fs.readFileSync(new URL('../research/examples/example.json', import.meta.url)));
const validated = proposal => parseProposal(JSON.stringify(proposal));
const catalog = () => new Map([
  ['topic-085', { id: 'topic-085', context: 'A provenance record links an artifact to the inputs and steps that produced it.',
    refs: [{ title: 'Original source', kind: 'documentation', url: 'https://publisher.org/original' }] }],
  ['topic-084', { id: 'topic-084', refs: [] }],
]);

test('verified example adds only the intended reference, deterministically and at most once', () => {
  const proposal = validated(input());
  const first = catalog();
  const second = catalog();
  assert.deepEqual(applyOperations(proposal, first, new Map()), [
    { operation: 'cite-build-provenance', type: 'add-reference', target: 'topic-085' },
  ]);
  applyOperations(proposal, second, new Map());
  assert.deepEqual(first, second);
  const expected = catalog();
  expected.get('topic-085').refs.push(first.get('topic-085').refs.at(-1));
  assert.deepEqual(first, expected);
  assert.deepEqual(applyOperations(proposal, first, new Map()), []);
});

for (const [name, modify] of Object.entries({
  'unknown schema version': p => { p.schema_version = 2; },
  'arbitrary paths': p => { p.operations[0].path = '../../package.json'; },
  'empty operations': p => { p.operations = []; },
  'unsupported operation': p => { p.operations[0].type = 'run'; },
  'duplicate operation': p => { p.operations.push(p.operations[0]); },
  'conflicting operation': p => { p.operations.push({ ...p.operations[0], id: 'different' }); },
  'missing evidence': p => { p.operations[0].evidence = []; },
  'unknown evidence': p => { p.operations[0].evidence[0].source = 'other'; },
  'invalid date': p => { p.coverage.from = '2025-02-29'; },
  'HTML injection': p => { p.summary = '<img src=x onerror=alert(1)>'; },
  'shell substitution': p => { p.summary = '$(exit 8)'; },
  'non-public URL': p => { p.sources[0].url = 'https://127.0.0.1/source'; },
  'unsafe URL syntax': p => { p.sources[0].url = 'https://example.org:8080/a'; },
  'oversized proposal': p => { p.summary = 'a'.repeat(80_000); },
})) {
  test('rejects ' + name, () => {
    const proposal = input();
    modify(proposal);
    assert.throws(() => validated(proposal));
  });
}

test('rejects unknown records and preserves a concurrent human edit', () => {
  const proposal = input();
  const prior = catalog().get('topic-085').context;
  proposal.operations = [{
    id: 'extend', type: 'replace-topic', topic: 'topic-085', field: 'context', expected: prior,
    value: prior + ' Build attestations help readers trace an artifact.',
    rationale: 'Clarify scope.', evidence: proposal.operations[0].evidence,
  }];
  const current = catalog();
  const edited = current.get('topic-085');
  edited.context += ' Human edit.';
  const before = structuredClone(edited);
  assert.throws(() => applyOperations(validated(proposal), current, new Map()), /Stale content/);
  assert.deepEqual(edited, before);
  proposal.operations[0].topic = 'topic-999';
  assert.throws(() => applyOperations(validated(proposal), current, new Map()), /Unknown/);
});

test('publication matching uses DOI, arXiv revision identity and canonical URL, never the title alone', () => {
  const first = { url: 'https://arxiv.org/pdf/2401.01234v7.pdf', title: 'A benchmark' };
  assert.ok(samePublication(first, { url: 'https://arxiv.org/abs/2401.01234v2' }));
  assert.ok(!samePublication(first, { title: first.title, url: 'https://arxiv.org/abs/2401.01235' }));
  assert.ok(samePublication({ url: 'https://doi.org/10.1000/Sample' },
    { doi: '10.1000/sample', url: 'https://publisher.org/paper' }));
  assert.ok(samePublication({ url: 'https://publisher.org/paper?utm_source=email#title' },
    { url: 'https://publisher.org/paper' }));
  assert.ok(!samePublication({ url: 'https://publisher.org/paper', doi: '10.1000/a' },
    { url: 'https://publisher.org/paper', doi: '10.1000/b' }));
});

test('inbox diff permits one added proposal path', () => {
  assert.doesNotThrow(() => verifySubmissionDiff('A\0research/incoming/example.json\0', 'example'));
  for (const diff of ['A\0research/incoming/example.json\0M\0scripts/content.mjs\0',
    'A\0research/incoming/../example.json\0', 'M\0research/incoming/example.json\0']) {
    assert.throws(() => verifySubmissionDiff(diff, 'example'));
  }
});
