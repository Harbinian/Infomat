// Run from the repository root. Results are isolated per run, never promoted to a release.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { verifyLock } from './contracts/version.mjs';
import { exerciseOrders } from './exercise.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const path = 'apps/data-platform/';
const base = join(repo, 'artifacts/data-platform/qualification');
mkdirSync(base, { recursive: true });
const dir = mkdtempSync(join(base, 'orders-'));
console.log(dir);
function run(cmd, args, name) {
  const result = spawnSync(cmd, args, {
    cwd: repo,
    env: { ...process.env, PYTHONUTF8: '1' },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 180000,
    maxBuffer: 8000000,
  });
  writeFileSync(join(dir, name), result.stdout ?? '', { flag: 'wx' });
  assert.equal(result.status, 0, name);
  return readFileSync(join(dir, name), 'utf8');
}
const { version } = verifyLock();
const exercise = await exerciseOrders(dir);
const validation = JSON.parse(
  run('python', [path + 'orders/contracts/validate.py', join(dir, 'wire.json')], 'validation.json')
);
assert.ok(
  validation.ok &&
    validation.success.length === 3 &&
    validation.errors.length === 8 &&
    validation.rejected.length >= 17
);
let coverage = null;
if (process.argv[2] !== '--contracts') {
  const tests = readdirSync(join(repo, path, 'test')).filter((x) => /^orders-.*\.test\.mjs$/.test(x));
  for (const part of ['book', 'feed', 'api', 'client', 'pilot', 'check'])
    assert.ok(tests.includes('orders-' + part + '.test.mjs'));
  const report = run(
    process.execPath,
    [
      '--experimental-test-coverage',
      '--test-coverage-lines=80',
      '--test-coverage-include=' + path + 'orders/*.mjs',
      '--test-coverage-include=' + path + 'orders/contracts/*.mjs',
      '--test',
      '--test-concurrency=1',
      '--test-reporter=spec',
      ...tests.map((f) => path + 'test/' + f),
    ],
    'coverage.txt'
  );
  const files = Object.fromEntries(
    [...report.matchAll(/(\w+\.mjs)\s*\|\s*([\d.]+)/g)].map((m) => [m[1], Number(m[2])])
  );
  for (const file of ['book', 'feed', 'api', 'client', 'pilot', 'reconcile', 'version'])
    assert.ok(files[file + '.mjs'] >= 80, file);
  const passed = Number(report.match(/pass (\d+)/)?.[1]);
  const lines = Number(report.match(/all files\s*\|\s*([\d.]+)/)?.[1]);
  assert.ok(passed && lines >= 80 && /skipped 0\b/.test(report));
  coverage = { passed, lines, files };
}
const result = { version, exercise, validation, coverage, production: false, availability: 'unmeasured' };
writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
console.log(
  JSON.stringify({
    passed: coverage?.passed,
    lines: coverage?.lines,
    records: validation.records,
    p95Ms: exercise.history.p95Ms,
    visibleMs: exercise.visibleMs,
    audit: exercise.audited,
  })
);
