// npm run test:http. Generate validators and exercise synthetic, loopback-only suites.
// Records the exact declared/observed response pairs in an independent artifacts directory.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = join(import.meta.dirname, '..');
const dir = join(root, 'architecture/contracts');
const env = Object.fromEntries(
  ['PATH', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE']
    .filter((k) => process.env[k])
    .map((k) => [k, process.env[k]])
);
function run(...args) {
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    env,
    windowsHide: true,
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 8388608,
  });
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.stdout.write(result.stdout);
    throw Error('HTTP suite failed: ' + args.join(' '));
  }
  return result.stdout.trim();
}
const generated = JSON.parse(run('scripts/check-app-contracts.mjs', '--generate'));
console.log(generated);
const reports = new Map();
for (const args of [
  ...['master', 'changes', 'orders', 'process-editor', 'organization', 'warehouse'].map((name) => [
    'architecture/contracts/verify-' + name + '.mjs',
  ]),
  ['apps/data-map-service/verify-workspace.mjs', '--contracts'],
  ['--test', 'architecture/contracts/verify-change-catalog.mjs'],
  ['architecture/contracts/verify-actions.mjs'],
  ['apps/process-review-service/verify-workspace.mjs', '--contracts'],
]) {
  const output = run(...args);
  for (const line of output.split(/\r?\n/)) {
    const match = /^PASS HTTP contracts ([\w-]+) (.+)$/.exec(line);
    if (!match) {
      console.log(line);
      continue;
    }
    const [, id, json] = match;
    assert(!reports.has(id), 'Duplicate HTTP report ' + id);
    reports.set(id, JSON.parse(json));
  }
}
const results = [];
for (const file of readdirSync(dir).filter((name) => name.endsWith('.openapi.json'))) {
  const spec = JSON.parse(readFileSync(join(dir, file), 'utf8'));
  const id = spec.info.title;
  if (generated.schemaOnly.includes(id)) {
    assert(!reports.has(id));
    continue;
  }
  const report = reports.get(id);
  assert(report, 'Missing HTTP report ' + id);
  const ops = Object.values(spec.paths).flatMap((path) => Object.values(path));
  const expected = ops
    .flatMap((op) => Object.keys(op.responses).map((code) => op.operationId + ':' + code))
    .sort();
  assert.deepEqual(report.covered, expected, id + ' declared response coverage');
  assert.equal(report.operations, ops.length);
  assert.equal(report.responses, expected.length);
  assert.equal(
    report.successful,
    ops.filter((op) => Object.keys(op.responses).some((code) => code.startsWith('2'))).length
  );
  console.log('PASS HTTP', id, report.operations, report.successful, report.responses);
  results.push({ id, ...report });
}
assert.equal(results.length, reports.size);
assert.equal(results.length + generated.schemaOnly.length, generated.documents);
const totals = Object.fromEntries(
  ['operations', 'successful', 'responses'].map((k) => [k, results.reduce((sum, item) => sum + item[k], 0)])
);
assert.equal(totals.operations, generated.checked);
const parent = join(root, 'artifacts/quality');
mkdirSync(parent, { recursive: true });
const file = join(mkdtempSync(join(parent, 'http-')), 'coverage.json');
writeFileSync(file, JSON.stringify({ scope: 'isolated-http', generated, totals, results }, null, 2) + '\n');
console.log('HTTP coverage', JSON.stringify(totals), file);
