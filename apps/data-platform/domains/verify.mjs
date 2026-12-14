// Shared release exercise for scoped, local read models. The adapter supplies independent expectations.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { verifyJournal } from '../gateway.mjs';
import assert from 'node:assert/strict';

const repo = fileURLToPath(new URL('../../../', import.meta.url)),
  path = 'apps/data-platform/';
function run(root, command, args, filename) {
  const result = spawnSync(command, args, {
    cwd: repo,
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 8000000,
    windowsHide: true,
  });
  writeFileSync(join(root, filename), result.stdout ?? '', { flag: 'wx' });
  assert.equal(result.status, 0, filename);
  return result.stdout;
}

export async function verifyDomain({ domain, create, probe, exercise, core = ['model', 'service'] }) {
  const base = join(repo, 'artifacts/data-platform/qualification');
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, domain + '-'));
  console.log(root);
  const save = (name, value) =>
    writeFileSync(join(root, name), JSON.stringify(value, null, 2), { flag: 'wx' });
  const pilot = await create(root),
    wireRecords = [];
  let requests = 0,
    results;
  try {
    const key = randomBytes(32).toString('hex'),
      quota = randomBytes(32).toString('hex');
    const client = pilot.connect({ app: 'reader', limit: 10000, key });
    pilot.connect({ app: 'quota', limit: 1, key: quota });
    const query = async (...args) => {
      requests++;
      return client.query(...args);
    };
    const wire = async (
      op,
      params,
      status = 200,
      { method = 'GET', credential = key, headers = {} } = {}
    ) => {
      const route = '/api/' + domain + '/v1/' + op,
        traceId = randomUUID();
      const query = Object.fromEntries(new URLSearchParams(params));
      const response = await fetch(pilot.origin + route + '?' + new URLSearchParams(query), {
        method,
        redirect: 'error',
        headers: { 'X-API-Key': credential, 'Trace-ID': traceId, ...headers },
      });
      const body = await response.json();
      assert.equal(response.status, status);
      assert.equal(response.headers.get('trace-id'), traceId);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      wireRecords.push({ path: route, status, traceId, body, query });
      return body;
    };
    const { op, q } = probe;
    await wire(op, q, 503);
    const benchmark = async (operation, params, inspect, concurrency = 6, rounds = 40) => {
      const samples = [];
      for (let i = 0; i < rounds; i++)
        await Promise.all(
          Array.from({ length: concurrency }, async () => {
            const start = performance.now();
            const body = await query(operation, params);
            samples.push(performance.now() - start);
            inspect(body);
          })
        );
      samples.sort((a, b) => a - b);
      const p95Ms = samples[Math.ceil(samples.length * 0.95) - 1];
      assert.ok(samples.length >= 100 && p95Ms < 500);
      return { count: samples.length, concurrency, p95Ms };
    };
    const scenario = await exercise({ pilot, root, wire, query, benchmark });
    assert.ok(scenario.reconciled.pass && scenario.reconciled.fields.length >= 2);
    await wire(op, { ...q, undeclared: 'x' }, 400);
    await wire(op, q, 401, { credential: 'invalid' });
    await wire(op, q, 403, { headers: { Origin: 'http://localhost' } });
    await wire(op, { ...q, ledger: 'NO_ACCESS' }, 404);
    await wire(op, q, 405, { method: 'POST' });
    await wire(op, { ...q, minPosition: pilot.state().position + 1 }, 409);
    await wire(op, q, 200, { credential: quota });
    await wire(op, q, 429, { credential: quota });
    pilot.heartbeat(false);
    assert.equal((await wire(op, q)).meta.mode, 'snapshot');
    pilot.heartbeat(true);
    assert.equal((await wire(op, q)).meta.mode, 'current');
    client.stop();
    await wire(op, q, 401);
    const { apiFile, apiHead, opsFile, opsHead, position, revision } = pilot.state();
    const audit = verifyJournal(apiFile, apiHead),
      operations = verifyJournal(opsFile, opsHead);
    const expected = wireRecords.length + requests;
    assert.equal(audit.length, expected);
    assert.equal(new Set(audit.map((e) => e.traceId)).size, expected);
    assert.ok(
      audit.every(
        (e) =>
          e.inputDigest?.length === 64 &&
          e.durationMs >= 0 &&
          e.status &&
          e.traceId &&
          (e.app === 'reader' || e.app === 'quota' || e.status === 401)
      )
    );
    for (const r of wireRecords)
      assert.ok(audit.some((e) => e.traceId === r.traceId && e.status === r.status));
    assert.ok(operations.some((e) => e.kind === 'check' && e.pass));
    save('wire.json', wireRecords);
    results = {
      scenario,
      audited: audit.length,
      expected,
      apiHead,
      opsHead,
      position,
      revision,
      restored: true,
    };
  } finally {
    await pilot.close();
  }
  const validation = JSON.parse(
    run(
      root,
      'python',
      ['-X', 'utf8', path + 'domains/validate.py', path + domain + '/contracts', join(root, 'wire.json')],
      'validation.json'
    )
  );
  assert.ok(validation.ok && validation.errors.length === 8 && validation.rejected.length);
  let coverage = null;
  if (process.argv[2] !== '--contracts') {
    const tests = readdirSync(join(repo, path, 'test')).filter(
      (f) => f.endsWith('.test.mjs') && (f.startsWith(domain + '-') || f.startsWith('domain-'))
    );
    assert.ok(tests.includes('domain-stream.test.mjs') && tests.some((f) => f.startsWith(domain + '-')));
    const report = run(
      root,
      process.execPath,
      [
        '--experimental-test-coverage',
        '--test-coverage-lines=80',
        '--test-coverage-include=' + path + domain + '/*.mjs',
        '--test-coverage-include=' + path + 'domains/*.mjs',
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
    const passed = Number(report.match(/pass (\d+)/)?.[1]);
    const lines = Number(report.match(/all files\s*\|\s*([\d.]+)/)?.[1]);
    assert.ok(passed && lines >= 80 && /skipped 0\b/.test(report));
    for (const name of [...core, 'stream', 'host']) assert.ok(files[name + '.mjs'] >= 80, name);
    coverage = { passed, lines, files };
  }
  save('result.json', { domain, scope: 'isolated', production: false, ...results, validation, coverage });
  console.log(
    JSON.stringify({
      domain,
      audit: results.audited,
      metrics: results.scenario.metrics,
      contracts: validation.records,
      passed: coverage?.passed,
      lines: coverage?.lines,
    })
  );
}
