import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import Ajv from 'ajv';
import { root } from './content.mjs';

export const maxProposalBytes = 64 * 1024;
const schema = JSON.parse(fs.readFileSync(new URL('../research/proposal.schema.json', import.meta.url)));
const validator = new Ajv({ strict: true });
const validate = validator.compile(schema);

function checkDate(value) {
  const timestamp = value.length === 10 ? value + 'T00:00:00Z' : value;
  const date = new Date(timestamp);
  if (!Number.isFinite(+date) || date.toISOString().replace('.000Z', 'Z') !== timestamp) {
    throw new Error('Invalid calendar date');
  }
}

export function primaryURL(value) {
  const url = new URL(value);
  if (!/^https:\/\/[a-z0-9.-]+(?::443)?(?:[/?#]|$)/i.test(value) ||
      url.username || url.password || url.port || /[\s\\]/u.test(value) ||
      !url.hostname.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) ||
      /\.(?:localhost|local|internal|test|invalid|example)$/i.test(url.hostname)) {
    throw new Error('Source requires a public HTTPS hostname and standard port');
  }
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (key.startsWith('utm_')) url.searchParams.delete(key);
  }
  return url.href;
}

function validateStrings(value) {
  if (typeof value === 'string' && (value.trim() !== value ||
      /[<>\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]|`|\$\(|\$\{/u.test(value))) {
    throw new Error('Unsafe or untrimmed proposal text');
  }
  if (value && typeof value === 'object') Object.values(value).forEach(validateStrings);
}

export function parseProposal(input) {
  if (Buffer.byteLength(input) > maxProposalBytes) throw new Error('Proposal exceeds size limit');
  const proposal = JSON.parse(input);
  if (!validate(proposal)) throw new Error('Invalid proposal: ' + validator.errorsText(validate.errors));
  validateStrings(proposal);
  const { created_at, coverage, sources, operations } = proposal;
  [created_at, coverage.from, coverage.through].forEach(checkDate);
  if (coverage.from > coverage.through || coverage.through > created_at.slice(0, 10)) {
    throw new Error('Invalid coverage interval');
  }
  const sourceIDs = new Set();
  for (const source of sources) {
    if (sourceIDs.has(source.id)) throw new Error('Duplicate source ID');
    sourceIDs.add(source.id);
    primaryURL(source.url);
    for (const date of [source.published_at, source.revised_at].filter(Boolean)) {
      checkDate(date);
      if (date > created_at.slice(0, 10)) throw new Error('Source postdates proposal');
    }
    if (source.revised_at && source.published_at && source.revised_at < source.published_at) {
      throw new Error('Revision predates publication');
    }
  }
  const operationIDs = new Set();
  const fields = new Set();
  for (const operation of operations) {
    if (operationIDs.has(operation.id)) throw new Error('Duplicate operation ID');
    operationIDs.add(operation.id);
    const key = [operation.topic ?? operation.frontier, operation.field ?? operation.type,
      operation.source ?? operation.related].join('/');
    if (fields.has(key)) throw new Error('Conflicting editorial operations');
    fields.add(key);
    if (operation.evidence.some(({ source }) => !sourceIDs.has(source)) ||
        (operation.source && !operation.evidence.some(({ source }) => source === operation.source))) {
      throw new Error('Operation lacks supporting evidence');
    }
  }
  return proposal;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const proposal = parseProposal(fs.readFileSync(process.argv[2] ?? root + '/research/examples/example.json'));
  console.log(JSON.stringify({ id: proposal.id, operations: proposal.operations.length }));
}
