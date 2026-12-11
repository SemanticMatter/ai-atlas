import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadContent, read, root } from './content.mjs';
import { validatePlain } from './plain-content.mjs';
import { parseProposal, primaryURL } from './validate-research-proposal.mjs';

function identities(reference) {
  const url = new URL(primaryURL(reference.url));
  const doi = reference.doi ?? (['doi.org', 'dx.doi.org'].includes(url.hostname) ? url.pathname.slice(1) : null);
  const arxiv = reference.arxiv_id ?? (url.hostname === 'arxiv.org'
    ? url.pathname.match(/^\/(?:abs|pdf)\/(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?$/)?.[1] : null);
  return { doi: doi?.toLowerCase(), arxiv: arxiv?.replace(/v\d+$/, ''), url: url.href };
}

export function samePublication(a, b) {
  const first = identities(a);
  const second = identities(b);
  for (const field of ['doi', 'arxiv']) {
    if (first[field] && second[field]) return first[field] === second[field];
  }
  return first.url === second.url;
}

export function applyOperations(proposal, topics, frontiers, declaredBase = topics) {
  const sources = new Map(proposal.sources.map(source => [source.id, source]));
  const changes = [];
  for (const op of [...proposal.operations].sort((a, b) => a.id.localeCompare(b.id, 'en'))) {
    const target = op.topic ?? op.frontier;
    const record = (op.topic ? topics : frontiers).get(target);
    if (!record) throw new Error('Unknown content identifier: ' + target);
    if (op.type === 'add-reference') {
      const { title, url, source_type, review_status, published_at, revised_at, doi, arxiv_id } = sources.get(op.source);
      const reference = { title, url, kind: source_type, review_status, published_at, revised_at, doi, arxiv_id };
      if (record.refs.some(existing => samePublication(reference, existing))) continue;
      record.refs.push(reference);
    } else if (op.type === 'add-related') {
      if (!declaredBase.has(op.related) || op.related === target) throw new Error('Invalid related topic');
      if (record.related.includes(op.related)) continue;
      record.related.push(op.related);
    } else {
      if (record[op.field] !== op.expected) throw new Error('Stale content: ' + target + '/' + op.field);
      if (op.value === op.expected) continue;
      if (op.field !== 'plain' && op.value.length <= 50) throw new Error('Replacement is too short');
      record[op.field] = op.value;
      if (op.field === 'plain') validatePlain(record);
    }
    changes.push({ operation: op.id, type: op.type, target });
  }
  return changes;
}

export function applyProposal(input, submission = null) {
  const proposal = parseProposal(input);
  const canonical = loadContent();
  const enrichment = fs.readdirSync(path.join(root, 'content'))
    .filter(name => /^enrichment-[abc]\.json$/.test(name)).sort();
  const files = new Map(enrichment.map(name => [name, read(name)]));
  const learning = read('learning.json');
  const topics = new Map([...files.values()].flat().map(record => [record.id, record]));
  const frontiers = new Map(learning.frontiers.map(record => [record.id, record]));
  const changes = applyOperations(proposal, topics, frontiers, new Map(canonical.topics.map(t => [t.id, t])));
  if (!changes.length) throw new Error('Proposal makes no substantive change');
  const archive = path.join(root, 'research/archive', proposal.id + '.json');
  if (fs.existsSync(archive)) throw new Error('Proposal is already archived');
  const changed = new Set(changes.map(change => change.target));
  for (const [name, records] of files) {
    if (records.some(record => changed.has(record.id))) writeJSON(path.join(root, 'content', name), records);
  }
  if (learning.frontiers.some(record => changed.has(record.id))) writeJSON(path.join(root, 'content/learning.json'), learning);
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  writeJSON(archive, { proposal, submission, changes });
  return changes;
}

function writeJSON(filename, data) {
  fs.writeFileSync(filename, JSON.stringify(data, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(applyProposal(fs.readFileSync(process.argv[2]))));
}
