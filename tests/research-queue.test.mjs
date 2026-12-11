import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { root } from '../scripts/content.mjs';

test('local queue rejects untrusted changes, recovers after push, verifies integrity and avoids duplicate PRs', { timeout: 120_000 }, t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-queue-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const repo = path.join(temp, 'checkout');
  const remote = path.join(temp, 'remote.git');
  const bin = path.join(temp, 'bin');
  const candidate = path.join(temp, 'candidate');
  const output = path.join(temp, 'output');
  const pr = path.join(temp, 'pr.json');
  const env = {
    ...process.env,
    PATH: bin + path.delimiter + process.env.PATH,
    MOCK_PR: pr,
    DEFAULT_BRANCH: 'main',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_REPOSITORY: 'owner/atlas',
    GITHUB_OUTPUT: output,
    GITHUB_RUN_ID: '123',
    GITHUB_RUN_ATTEMPT: '1',
    GH_TOKEN: 'offline-fixture-token',
    PYTHONDONTWRITEBYTECODE: '1',
  };

  delete env.NODE_TEST_CONTEXT;

  fs.mkdirSync(repo);
  fs.mkdirSync(bin);
  for (const name of ['content', 'dist', 'templates', 'scripts', 'docs', 'research', 'tests',
    'CHANGELOG.md', 'LICENSE.md', 'package.json', 'package-lock.json', '.gitignore']) {
    fs.cpSync(path.join(root, name), path.join(repo, name), { recursive: true });
  }
  fs.rmSync(path.join(repo, 'tests', 'research-queue.test.mjs'));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(repo, 'node_modules'), 'dir');

  const stub = (name, code) => fs.writeFileSync(path.join(bin, name),
    '#!/usr/bin/env node\n' + code, { mode: 0o755 });
  stub('gh', `
const fs = require('node:fs');
const args = process.argv.slice(2), filename = process.env.MOCK_PR;
const previous = fs.existsSync(filename) ? JSON.parse(fs.readFileSync(filename)) : null;
if(args[0] === 'api') {
  const head = args.find(arg => arg.startsWith('head='));
  const visible = previous && (head ? head === 'head=owner:' + previous.head.ref : previous.state === 'open');
  console.log(JSON.stringify([visible ? [previous] : []]));
} else {
  if(process.env.MOCK_INTERRUPT === '1' || previous) process.exit(72);
  const head = args[args.indexOf('--head')+1];
  fs.writeFileSync(filename, JSON.stringify({state:'open',head:{ref:head,repo:{full_name:'owner/atlas'}}}));
  console.log('https://example.org/pr/1');
}`);
  stub('getent', "console.log('93.184.216.34 STREAM offline');");
  stub('curl', `
const fs = require('node:fs');
const args = process.argv;
const code = process.env.MOCK_MISSING === '1' && args.at(-1).includes('offline-queue-fixture') ? 404 : 200;
fs.writeFileSync(args[args.indexOf('--dump-header')+1], 'HTTP/1.1 '+code+' Test\\nContent-Type: text/plain\\n\\n');
fs.writeFileSync(args[args.indexOf('--output')+1], 'Offline fixture');
process.stdout.write(String(code));`);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const baselineAudit = path.join(repo, 'content/link-checks.json');
  const seeded = JSON.parse(fs.readFileSync(baselineAudit));
  const stamp = new Date().toISOString();
  seeded.schema_version = 2;
  seeded.started_at = stamp;
  seeded.finished_at = stamp;
  seeded.refreshed_urls = [];
  for (const r of seeded.results) {
    Object.assign(r, { state:'reachable', http_status:200, checked_at:stamp, final_url:r.url,
      attempts:[{ method:'GET', checked_at:stamp, http_status:200 }] });
  }
  seeded.counts = { reachable: seeded.results.length };
  fs.writeFileSync(baselineAudit, JSON.stringify(seeded));
  git('init', '-q', '-b', 'main');
  git('init', '-q', '--bare', remote);
  git('config', 'user.name', 'Queue fixture');
  git('config', 'user.email', 'test@example.org');
  git('remote', 'add', 'origin', remote);
  execFileSync(process.execPath, ['scripts/prepare-data.mjs'], { cwd: repo });
  git('add', '.');
  git('commit', '-qm', 'Baseline');
  const base = git('rev-parse', 'HEAD');
  git('push', 'origin', 'main');

  const example = JSON.parse(fs.readFileSync(path.join(repo, 'research/examples/example.json')));
  example.sources[0].url = 'https://publisher.org/offline-queue-fixture';
  const id = 'offline-queue-integration';
  for (const branch of ['bad-mode', 'bad-script', id]) {
    git('switch', '-qc', 'research/inbox/' + branch, base);
    const rel = 'research/incoming/' + branch + '.json';
    const file = path.join(repo, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (branch === 'bad-mode') fs.symlinkSync('../examples/example.json', file);
    else fs.writeFileSync(file, JSON.stringify({ ...example, id: branch, base_commit: base }));
    if (branch === 'bad-script') fs.appendFileSync(path.join(repo, 'scripts/content.mjs'), '// unexpected\n');
    git('add', '.');
    git('commit', '-qm', 'Submit ' + branch);
    git('push', 'origin', 'HEAD');
  }

  const reset = () => {
    git('reset', '--hard', base);
    git('clean', '-fd', '--', 'research/archive');
  };
  git('switch', 'main');
  const run = (mode, overrides = {}) => spawnSync(process.execPath, ['scripts/process-research-queue.mjs', mode, candidate],
    { cwd: repo, env: { ...env, ...overrides }, encoding: 'utf8', timeout: 50_000 });
  const passed = result => assert.equal(result.status, 0, result.error?.message ?? result.stderr + result.stdout);
  const failed = result => assert.equal(result.status, 1, result.error?.message ?? result.stderr + result.stdout);
  const editorial = 'refs/heads/research/editorial/' + id;
  const ref = () => git('ls-remote', 'origin', editorial);
  const missing = run('prepare', { MOCK_MISSING: '1' });
  failed(missing);
  assert.match(missing.stdout, /REJECTED bad-mode/);
  assert.match(missing.stdout, /REJECTED bad-script/);
  assert.match(missing.stdout, /not_found/);
  assert.equal(ref(), '');
  reset();

  const first = run('prepare');
  passed(first);
  assert.equal(fs.readFileSync(output, 'utf8'), 'candidate=true\n');
  reset();
  const auditPath = path.join(candidate, 'audit.json');
  const audit = fs.readFileSync(auditPath);
  fs.appendFileSync(auditPath, ' ');
  const tampered = run('publish');
  failed(tampered);
  assert.match(tampered.stderr, /Audit artifact integrity mismatch/);
  assert.equal(ref(), '');
  fs.writeFileSync(auditPath, audit);

  const interrupted = run('publish', { MOCK_INTERRUPT: '1' });
  failed(interrupted);
  assert.ok(!fs.existsSync(pr));
  const original = ref();
  assert.ok(original);
  reset();

  passed(run('prepare', { GITHUB_RUN_ATTEMPT: '2' }));
  reset();
  passed(run('publish', { GITHUB_RUN_ATTEMPT: '2' }));
  assert.ok(fs.existsSync(pr));
  assert.equal(ref(), original);
  reset();
  passed(run('prepare'));
  fs.writeFileSync(pr, JSON.stringify({ ...JSON.parse(fs.readFileSync(pr)), state: 'closed' }));
  passed(run('prepare'));
  assert.equal(ref(), original);
  assert.equal(git('ls-remote', 'origin', 'refs/heads/main').split('\t')[0], base);
});
