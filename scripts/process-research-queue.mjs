import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadContent, referenceURLs, root } from './content.mjs';
import { maxProposalBytes, parseProposal } from './validate-research-proposal.mjs';
import { applyProposal } from './apply-research-update.mjs';

const inbox = 'refs/heads/research/inbox/';
const editorial = 'refs/heads/research/editorial/';
const shaPattern = /^[a-f0-9]{40}$/;
const idPattern = /^[a-z0-9][a-z0-9-]{0,62}$/;
const defaults = { cwd: root, maxBuffer: 8 * 1024 * 1024 };

function git(args, options = {}) {
  return execFileSync('git', args, { ...defaults, encoding: 'utf8', ...options }).trimEnd();
}

function remoteGit(...args) {
  const token = process.env.GH_TOKEN;
  if (!token || !process.env.GITHUB_SERVER_URL) throw new Error('GitHub workflow authentication is missing');
  const auth = Buffer.from('x-access-token:' + token).toString('base64');
  return git(args, { env: {
    ...process.env, GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.' + process.env.GITHUB_SERVER_URL + '/.extraheader',
    GIT_CONFIG_VALUE_0: 'AUTHORIZATION: basic ' + auth,
  } });
}

function github(...args) {
  return execFileSync('gh', args, { ...defaults, encoding: 'utf8' }).trim();
}

function pullRequests(repository, owner, head) {
  const args = ['api', '--paginate', '--slurp', '-X', 'GET', 'repos/' + repository + '/pulls',
    '-f', head ? 'state=all' : 'state=open', '-f', 'per_page=100'];
  if (head) args.push('-f', 'head=' + owner + ':' + head);
  return JSON.parse(github(...args)).flat();
}

function remoteRefs(...patterns) {
  const output = remoteGit('ls-remote', '--refs', 'origin', ...patterns);
  return new Map(output.split('\n').filter(Boolean).map(line => {
    const [sha, ref] = line.split('\t');
    return [ref, sha];
  }));
}

export function verifySubmissionDiff(diff, id) {
  if (!idPattern.test(id) || diff !== 'A\0research/incoming/' + id + '.json\0') {
    throw new Error('Submission must add exactly its single proposal file');
  }
}

export function loadSubmission({ id, sha, base }) {
  if (!idPattern.test(id) || !shaPattern.test(sha) || !shaPattern.test(base)) {
    throw new Error('Invalid submission identity');
  }
  const filename = 'research/incoming/' + id + '.json';
  const treeEntry = git(['ls-tree', sha, '--', filename]);
  if (!/^100644 blob [a-f0-9]{40}\t/.test(treeEntry)) throw new Error('Submission must be a regular JSON blob');
  const object = sha + ':' + filename;
  if (+git(['cat-file', '-s', object]) > maxProposalBytes) throw new Error('Submission exceeds size limit');
  const raw = execFileSync('git', ['show', object], defaults);
  const proposal = parseProposal(raw);
  if (proposal.id !== id) throw new Error('Proposal identifier differs from branch');
  // A connector may create several commits. Each commit must stay on one linear proposal path.
  git(['merge-base', '--is-ancestor', proposal.base_commit, base]);
  const commits = git(['rev-list', '--max-count=21', '--reverse', proposal.base_commit + '..' + sha]).split('\n');
  if (!commits[0] || commits.length > 20) throw new Error('Submission history exceeds limit');
  let parent = proposal.base_commit;
  for (const commit of commits) {
    if (git(['show', '-s', '--format=%P', commit]) !== parent) throw new Error('Submission history is not linear');
    verifySubmissionDiff(git(['diff', '--name-status', '--no-renames', '-z', proposal.base_commit, commit]), id);
    parent = commit;
  }
  return { raw, proposal };
}

function verifiedInbox(id, sha, base) {
  if (!idPattern.test(id) || !shaPattern.test(sha)) throw new Error('Malformed inbox branch');
  const ref = inbox + id;
  remoteGit('fetch', '--no-tags', 'origin', ref);
  if (git(['rev-parse', 'FETCH_HEAD']) !== sha) throw new Error('Inbox moved during discovery');
  return loadSubmission({ id, sha, base });
}

function candidateTree(id) {
  const allowed = new Set([
    'content/enrichment-a.json', 'content/enrichment-b.json', 'content/enrichment-c.json',
    'content/learning.json', 'content/link-checks.json', 'content/enriched-tree.html',
    'dist/link-checks.json', 'dist/data.js', 'dist/figures/tree.html', 'dist/figures/history.html',
    'research/archive/' + id + '.json',
  ]);
  const files = git(['status', '--porcelain=v1', '-z', '--untracked-files=all']).split('\0').filter(Boolean);
  if (!files.length) throw new Error('Empty candidate');
  const paths = files.map(entry => {
    const name = entry.slice(3);
    if (!/^( M|\?\?) /.test(entry) || !allowed.has(name)) throw new Error('Unexpected candidate change');
    const file = fs.lstatSync(path.join(root, name));
    if (!file.isFile() || file.mode & 0o111) throw new Error('Candidate contains a non-regular or executable file');
    return name;
  });
  if (!paths.includes('research/archive/' + id + '.json')) throw new Error('Candidate lacks provenance archive');
  git(['add', '--', ...paths]);
  return git(['write-tree']);
}

function npm(...args) {
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  execFileSync('npm', args, { ...defaults, env, stdio: 'inherit' });
}

function requireNewReferenceObservations(baseline) {
  const candidate = loadContent();
  const unchecked = referenceURLs(candidate).filter(url => !baseline.has(url) &&
    candidate.linkChecks[url]?.state !== 'reachable');
  if (unchecked.length) throw new Error(unchecked.length + ' new reference(s) need a reachable observation before publication');
}

function qualityGate(id) {
  npm('run', 'prepare:data');
  npm('run', 'validate');
  npm('test');
  const tree = candidateTree(id);
  npm('run', 'prepare:data');
  if (git(['status', '--porcelain', '--untracked-files=all']).split('\n').some(line => line && line[1] !== ' ')) {
    throw new Error('Generation is not reproducible');
  }
  return tree;
}

function state(repository, owner, id) {
  if (git(['ls-tree', 'HEAD', '--', 'research/archive/' + id + '.json'])) return 'MERGED';
  const previous = pullRequests(repository, owner, 'research/editorial/' + id);
  return previous.length ? (previous[0].state === 'open' ? 'PR_OPEN' : 'CLOSED') : 'SUBMITTED';
}

function openEditorial(repository, owner) {
  return pullRequests(repository, owner).some(pr =>
    pr.head.repo?.full_name === repository && ('refs/heads/' + pr.head.ref).startsWith(editorial));
}

function prepare({ repository, owner, base, directory }) {
  if (openEditorial(repository, owner)) return;
  const baseline = new Set(referenceURLs(loadContent()));
  const refs = [...remoteRefs(inbox + '*')].sort(([a], [b]) => a.localeCompare(b, 'en'));
  const pending = [];
  for (const [ref, sha] of refs) {
    const id = ref.slice(inbox.length);
    if (!idPattern.test(id) || state(repository, owner, id) !== 'SUBMITTED') continue;
    try {
      const { raw, proposal } = verifiedInbox(id, sha, base);
      pending.push({ id, sha, raw, created: proposal.created_at });
    } catch {
      console.log('REJECTED ' + id + ' (input or branch verification failed)');
    }
  }
  pending.sort((a, b) => a.created.localeCompare(b.created, 'en') || a.id.localeCompare(b.id, 'en'));
  let blocked = false;
  for (const { id, sha, raw } of pending) {
    try {
      applyProposal(raw, { sha });
    } catch {
      console.log('REJECTED ' + id + ' (stale, invalid, or no substantive change)');
      blocked = true;
      continue;
    }
    // An interrupted publication may already hold the validated tree and its original observations.
    const existing = remoteRefs(editorial + id).get(editorial + id);
    const candidateAudit = path.join(root, 'content/link-checks.json');
    if (existing) {
      remoteGit('fetch', '--no-tags', 'origin', editorial + id);
      if (git(['rev-parse', 'FETCH_HEAD']) !== existing ||
          git(['show', '-s', '--format=%P', existing]) !== base) {
        throw new Error('Interrupted editorial branch has a different baseline; maintainer review required');
      }
      fs.writeFileSync(candidateAudit, git(['show', existing + ':content/link-checks.json']) + '\n');
    } else {
      npm('run', 'check:links', '--', '--incremental');
    }
    requireNewReferenceObservations(baseline);
    const tree = qualityGate(id);
    if (existing && tree !== git(['rev-parse', existing + '^{tree}'])) {
      throw new Error('Interrupted editorial branch differs from regenerated candidate');
    }
    const audit = fs.readFileSync(candidateAudit);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'audit.json'), audit);
    fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({
      id, sha, base, tree, audit: createHash('sha256').update(audit).digest('hex'),
      run: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT,
    }));
    fs.appendFileSync(process.env.GITHUB_OUTPUT, 'candidate=true\n');
    return;
  }
  if (blocked) throw new Error('Queued proposals failed editorial application');
}

function markdownText(value) {
  return value.replaceAll('@', '＠').replaceAll('|', '¦');
}

function pullRequestBody(proposal, candidate, audit, repository) {
  const facts = proposal.operations.flatMap(op => [
    op.id + ' → ' + (op.topic ?? op.frontier) + ' (' + op.type + ')',
    op.rationale,
    ...op.evidence.map(e => e.source + ' · ' + e.claim + ' · ' + e.assessment),
  ]);
  const sources = proposal.sources.flatMap(s => [
    s.id + ' · ' + s.title + ' · ' + s.authors.join(', '),
    s.url + ' · ' + s.review_status + ' · ' + s.evidence_locator,
    s.limitations,
  ]);
  const affected = JSON.parse(fs.readFileSync(path.join(root, 'research/archive', proposal.id + '.json')));
  return [
    'Proposal `' + candidate.id + '` from commit `' + candidate.sha + '`.',
    'Coverage ' + proposal.coverage.from + ' through ' + proposal.coverage.through + '.',
    'Applied operations: ' + affected.changes.map(c => c.operation + ' → ' + c.target).join(', '),
    '', '```text', markdownText([proposal.summary, '', 'Sources', ...sources, '', 'Editorial evidence',
      ...facts, '', 'Excluded candidates', ...proposal.excluded, '', 'Limitations', proposal.limitations].join('\n')),
    '```', '', 'Reference audit: ' + JSON.stringify(audit.counts),
    'Build, validation, regression tests and deterministic regeneration passed.',
    'Workflow: ' + process.env.GITHUB_SERVER_URL + '/' + repository + '/actions/runs/' + candidate.run,
  ].join('\n');
}

function publish({ repository, owner, base, directory, defaultRef }) {
  const candidate = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json')));
  const { id, sha, tree, run, attempt } = candidate;
  if (!idPattern.test(id) || !shaPattern.test(sha) || !shaPattern.test(tree) || candidate.base !== base ||
      run !== process.env.GITHUB_RUN_ID || attempt !== process.env.GITHUB_RUN_ATTEMPT) {
    throw new Error('Candidate identity mismatch');
  }
  if (state(repository, owner, id) !== 'SUBMITTED' || openEditorial(repository, owner)) return;
  const auditBytes = fs.readFileSync(path.join(directory, 'audit.json'));
  if (auditBytes.length > 4 * 1024 * 1024 ||
      createHash('sha256').update(auditBytes).digest('hex') !== candidate.audit) {
    throw new Error('Audit artifact integrity mismatch');
  }
  const audit = JSON.parse(auditBytes);
  const { raw, proposal } = verifiedInbox(id, sha, base);
  const baseline = new Set(referenceURLs(loadContent()));
  applyProposal(raw, { sha });
  fs.writeFileSync(path.join(root, 'content/link-checks.json'), auditBytes);
  requireNewReferenceObservations(baseline);
  if (qualityGate(id) !== tree) throw new Error('Candidate tree integrity mismatch');
  const verifyMain = () => {
    if (remoteRefs(defaultRef).get(defaultRef) !== base) throw new Error('Default branch advanced; retry from current default');
  };
  verifyMain();
  const branch = editorial + id;
  const existing = remoteRefs(branch).get(branch);
  if (existing) {
    remoteGit('fetch', '--no-tags', 'origin', branch);
    if (git(['rev-parse', 'FETCH_HEAD']) !== existing ||
        git(['show', '-s', '--format=%P %T', existing]) !== base + ' ' + tree) {
      throw new Error('Existing editorial branch differs from validated candidate');
    }
  } else {
    const commit = git(['-c', 'user.name=AI Atlas research', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
      'commit-tree', tree, '-p', base, '-m', 'Apply research proposal ' + id]);
    remoteGit('push', '--force-with-lease=' + branch + ':', 'origin', commit + ':' + branch);
  }
  if (state(repository, owner, id) !== 'SUBMITTED' || openEditorial(repository, owner)) return;
  verifyMain();
  const body = path.join(directory, 'pull-request.md');
  fs.writeFileSync(body, pullRequestBody(proposal, candidate, audit, repository));
  console.log(github('pr', 'create', '--repo', repository, '--base', defaultRef.slice(11),
    '--head', branch.slice(11), '--title', 'Research update ' + id, '--body-file', body));
}

function main() {
  const [mode, directory] = process.argv.slice(2);
  const repository = process.env.GITHUB_REPOSITORY;
  const defaultRef = 'refs/heads/' + process.env.DEFAULT_BRANCH;
  const base = git(['rev-parse', 'HEAD']);
  if (!repository || !directory || !['prepare', 'publish'].includes(mode) ||
      process.env.GITHUB_REF !== defaultRef || remoteRefs(defaultRef).get(defaultRef) !== base ||
      git(['status', '--porcelain'])) throw new Error('Requires a clean, current default-branch checkout');
  const parameters = { repository, owner: repository.split('/')[0], base, directory, defaultRef };
  if (mode === 'prepare') prepare(parameters);
  else publish(parameters);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
