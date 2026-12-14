import assert from 'node:assert/strict';
import { readFile, readdir, mkdir, writeFile, mkdtemp, lstat, copyFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { once } from 'node:events';
import { join, dirname } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { batchQuantityKinds } from '../quantity-review.mjs';
import { createResultMaintenance } from '../result-maintenance.mjs';
import { createOrderServer } from '../server.mjs';
import { commands, fixture, hash, seedPublishedViews } from './isolated-orders.mjs';

async function waitForWorker(f) {
  for (let i = 0; i < 50; i++) {
    const data = await (await f.get('/ops/api/results')).json();
    if (data.operation?.status !== 'running') return data;
    await delay(100);
  }
  throw new Error('Worker timeout');
}

test('losing the parent request during backup prevents the worker from deleting data', async (t) => {
  const f = await fixture();
  t.after(f.close);
  const events = [];
  const maintenance = createResultMaintenance({
    root: f.root,
    runner: f.runner,
    checkAvailable: () => null,
    closeBatch: () => {},
    send: () => assert.fail('abandoned request should not be accepted'),
  });
  await maintenance.handle(
    { method: 'POST' },
    { destroyed: true, headersSent: false },
    new URL('/ops/api/results', f.base),
    { command: commands.delete, log: (event) => events.push(event) }
  );
  assert.match(events[0], /^recovery_verified:/);
  assert.equal(events.at(-1), 'failed');
  const preview = await (await f.get('/ops/api/results?batch=fixtureA')).json();
  assert.equal(preview.rows.order_checks, 2);
  assert.equal(preview.files.files, 8);
});

test('business pages and aliases cannot invoke maintenance with self-asserted roles', async (t) => {
  const f = await fixture();
  t.after(f.close);
  for (const path of [
    '/',
    '/index.html',
    '/app.js',
    '/order-checks',
    '/quantity-review',
    '/quantity-review?view=orders',
    '/statistics',
    '/legacy-statistics',
    '/material-checks',
    '/chain-checks',
    '/processing-checks',
    '/supply-trace',
    '/work-in-progress',
    '/material-readiness',
  ]) {
    const response = await fetch(f.base + path);
    assert.equal(response.status, 200, path);
    const text = await response.text();
    assert.doesNotMatch(
      text,
      /start-batch|result-management|开始全量盘点|回收空间|结果管理|\/ops\/|result-maintenance|删除结果/
    );
    assert.doesNotMatch(text, /\{\{(content|summary|orders|view)\}\}/);
  }
  for (const path of [
    '/ops/',
    '/ops/api/ticket?action=inventory',
    '/ops/api/results',
    '/api/result-maintenance',
    '/result-management',
    '/result-management.css',
    '/result-management.js',
    '/ops-contract.js',
  ]) {
    const response = await fetch(f.base + path, {
      headers: { 'X-Role': 'data_ops_admin', Cookie: 'roles=data_ops_admin' },
    });
    assert.equal(response.status, 403, path);
  }
  for (const path of ['/api/batches', '/api/result-maintenance', '/ops/api/results', '/ops/api/batches']) {
    assert.equal(
      (
        await f.post(commands.inventory, path, {
          ticket: 'fake',
          headers: { Authorization: '', 'X-Role': 'data_ops_admin' },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await f.post(commands.delete, path, {
          ticket: 'fake',
          headers: { Authorization: f.authorization({ roles: ['viewer'] }) },
        })
      ).status,
      403
    );
  }
  assert.equal((await f.get('/ops/', f.authorization({ aud: 'portal' }))).status, 403);
  assert.equal((await f.get('/ops/', f.authorization({ iss: 'other' }))).status, 403);
  assert.equal((await f.get('/ops/', f.authorization({}, 1))).status, 403);
  const token = f.authorization();
  const concurrent = await Promise.all([f.get('/ops/', token), f.get('/ops/', token)]);
  assert.deepEqual(concurrent.map((reply) => reply.status).sort(), [200, 403]);
  assert.equal((await f.get('/ops/', token)).status, 403);
  assert.equal((await f.get('/ops/', f.authorization() + 'a')).status, 403);
  assert.equal((await f.get('/ops/api/ticket?action=inventory&action=delete')).status, 400);
  for (const path of ['/ops/api/results', '/api/result-maintenance', '/result-management']) {
    const result = await f.get(path, f.authorization({ roles: ['viewer'] }));
    assert.equal(result.status, 403, path);
    assert.doesNotMatch(await result.text(), /fixtureA|archived/);
  }
  delete process.env.ORDER_OPS_PUBLIC_KEY_FILE;
  assert.equal((await f.get('/ops/')).status, 403);
  assert.deepEqual(f.calls, []);
});

test('one-use tickets are actor, action and target bound; all commands require a verified recovery copy', async (t) => {
  const f = await fixture();
  t.after(f.close);
  const ticket = await f.ticket(commands.inventory);
  assert.equal(
    (
      await f.post(commands.inventory, undefined, {
        ticket,
        headers: { Authorization: f.authorization({ sub: 'another' }) },
      })
    ).status,
    403
  );
  assert.equal((await f.post(commands.inventory, undefined, { ticket })).status, 403);
  assert.equal(
    (await f.post(commands.inventory, undefined, { ticket: await f.ticket(commands.compact) })).status,
    403
  );
  assert.equal(
    (
      await f.post({ ...commands.delete, batchId: 'archived', confirmation: 'archived' }, undefined, {
        ticket: await f.ticket(commands.delete),
      })
    ).status,
    403
  );
  assert.equal((await f.post({ ...commands.delete, confirmation: 'archived' })).status, 400);
  assert.equal((await f.post({ ...commands.inventory, backupVerified: true })).status, 400);
  assert.equal(
    (await f.post(commands.compact, undefined, { headers: { Origin: 'https://other.invalid' } })).status,
    403
  );
  f.runner.active = 'running';
  assert.equal((await f.post(commands.delete)).status, 409);
  f.runner.active = null;
  delete process.env.ORDER_OPS_RECOVERY_DIR;
  for (const command of Object.values(commands))
    assert.equal((await f.post(command)).status, 412, command.action);
  process.env.ORDER_OPS_RECOVERY_DIR = join(f.root, 'unsafe');
  await mkdir(process.env.ORDER_OPS_RECOVERY_DIR);
  assert.equal((await f.post(commands.delete)).status, 412);
  assert.deepEqual(f.calls, []);
  assert.equal((await (await fetch(f.base + '/api/batches')).json()).batches.length, 2);
});

test('verified copies retain the exact pre-mutation records and files; authorized legacy aliases share the guard', async (t) => {
  const f = await fixture();
  t.after(f.close);
  const ticket = await f.ticket(commands.inventory);
  assert.equal((await f.post(commands.inventory, '/api/batches', { ticket })).status, 202);
  assert.equal((await f.post(commands.inventory, '/ops/api/batches', { ticket })).status, 403);
  assert.deepEqual(f.calls, ['inventory']);
  const preview = await (await f.get('/api/result-maintenance?batch=fixtureA')).json();
  assert.equal(preview.rows.order_checks, 2);
  const response = await f.post(commands.delete, '/api/result-maintenance');
  assert.equal(response.status, 202);
  const { operation } = await response.json();
  const result = await waitForWorker(f);
  assert.equal(result.operation.status, 'succeeded');
  assert.deepEqual(
    result.batches.map((b) => b.id),
    ['archived']
  );
  const path = join(f.recovery, operation.recoveryId);
  const manifest = JSON.parse(await readFile(join(path, 'manifest.json'), 'utf8'));
  assert.equal(manifest.files.length, 9);
  for (const entry of manifest.files)
    assert.equal(hash(await readFile(join(path, entry.path))), entry.sha256);
  const restored = new DatabaseSync(join(path, 'results.sqlite'), { readOnly: true });
  try {
    assert.equal(restored.prepare('select count(*) n from order_checks').get().n, 2);
  } finally {
    restored.close();
  }
  assert.equal((await f.post(commands.compact)).status, 202);
  assert.equal((await waitForWorker(f)).operation.status, 'succeeded');
  assert.equal((await readdir(f.recovery)).length, 3);
});

test('quantity views preserve batch scope, not-collected history, evidence, filters, and both downloads', async (t) => {
  const f = await fixture();
  t.after(f.close);
  const read = async (path) => {
    const reply = await fetch(f.base + path);
    assert.equal(reply.status, 200, path);
    return reply;
  };
  const summary = await (await read('/api/quantity-review?batch=fixtureA')).json();
  assert.deepEqual(Object.keys(summary.files), batchQuantityKinds);
  for (const kind of batchQuantityKinds) {
    const csv = await read('/api/quantity-review/export?batch=fixtureA&kind=' + kind);
    assert.equal(
      csv.headers.get('content-disposition'),
      'attachment; filename="quantity-review-fixtureA-' + kind + '.csv"'
    );
    assert.equal(hash(Buffer.from(await csv.arrayBuffer())), summary.files[kind].sha256);
  }
  await writeFile(join(f.root, 'batches', 'fixtureA', 'quantity', 'bom.csv'), 'incomplete');
  assert.equal((await fetch(f.base + '/api/quantity-review/export?batch=fixtureA&kind=bom')).status, 503);
  const filter =
    'batch=fixtureA&classification=confirmed_numeric_difference&salesOrder=SO-A&productionOrder=MO-A';
  const checks = await (await read('/api/order-checks?' + filter)).json();
  assert.equal(checks.total, 1);
  assert.deepEqual(await (await read('/api/order-checks/detail?batch=fixtureA&id=A')).json(), checks.rows[0]);
  const exported = await (await read('/api/order-checks/export?' + filter)).text();
  assert.match(exported, /SO-A/);
  assert.doesNotMatch(exported, /SO-B/);
  for (const path of ['/api/order-checks/review', '/api/quantity-review']) {
    assert.equal((await (await read(path + '?batch=archived')).json()).status, 'not-collected');
  }
  assert.equal((await fetch(f.base + '/api/order-checks/export?batch=archived')).status, 409);
  assert.equal((await fetch(f.base + '/api/quantity-review/export?batch=archived&kind=sales')).status, 409);
  assert.equal((await fetch(f.base + '/api/order-checks?batch=fixtureA&batch=archived')).status, 400);
  assert.equal((await (await read('/api/batches')).json()).batches.length, 2);
});

test('published query lists, evidence and export scopes stay aligned without operations privileges', async (t) => {
  const f = await fixture();
  t.after(f.close);
  await seedPublishedViews(f.root);
  const read = async (path, status = 200, headers = {}) => {
    const reply = await fetch(f.base + '/api/' + path, { headers });
    assert.equal(reply.status, status, path);
    assert.equal(reply.headers.get('cache-control'), 'no-store');
    return reply;
  };
  for (const kind of [
    'chain-checks',
    'processing-checks',
    'material-checks',
    'supply-trace',
    'unified-statistics',
  ]) {
    const scope =
      kind === 'material-checks'
        ? 'review=reviewA'
        : kind === 'supply-trace'
          ? 'batch=fixtureA&run=runA'
          : 'batch=fixtureA';
    const query = scope + '&salesOrder=SO-A&productionOrder=MO-A';
    const list = kind === 'supply-trace' ? kind + '/rows' : kind;
    assert.equal((await (await read(list + '?' + scope)).json()).total, 2);
    const filtered = await (await read(list + '?' + query)).json();
    assert.equal(filtered.total, 1);
    assert.equal(filtered.rows[0].id, 'A');
    const detail = await (await read(kind + '/detail?' + scope + '&id=A')).json();
    assert.equal(detail.productionOrder, 'MO-A');
    const path = kind + '/export?' + query;
    const exported = await read(path + '&page=2&pageSize=20');
    assert.match(exported.headers.get('content-type'), /^text\/csv/);
    assert.match(exported.headers.get('content-disposition'), /^attachment; filename="[^"]+\.csv"$/);
    const text = await exported.text();
    assert.match(text, /SO-A/);
    assert.doesNotMatch(text, /SO-B/);
    if (kind.endsWith('-checks')) assert.ok(text.includes("'=1+1"));
    await read(path, 403, { Origin: 'https://other.invalid' });
    await read(path + '&salesOrder=SO-B', 400);
    await read(kind + '/export?' + (kind === 'material-checks' ? 'review=archived' : 'batch=archived'), 409);
  }
  const filter = 'batch=fixtureA&q=SO-A';
  assert.equal((await (await read('records?' + filter)).json()).total, 1);
  const ledger = await (await read('export?' + filter)).text();
  assert.match(ledger, /SO-A/);
  assert.doesNotMatch(ledger, /SO-B/);
  assert.ok(ledger.includes("'=1+1"));
  await read('work-in-progress/export', 503);
  await read('work-in-progress/export?page=2', 400);
  assert.deepEqual(f.calls, []);
});

// End-to-end restore drill for the local fixture only. No path or credential is supplied by an operator.
test('restore drill rebuilds a deleted business batch in an empty root and refuses damaged copies', async (t) => {
  const f = await fixture();
  t.after(f.close);
  await seedPublishedViews(f.root);
  const work = dirname(f.root);
  const batch = join('batches', 'fixtureA');
  const raw = join(batch, 'fixture.ndjson');
  const archived = join('batches', 'archived', 'fixture.ndjson');
  const extra = join('supply-trace-runs', 'runA', 'fixture.ndjson');
  const bytes =
    JSON.stringify({ _expectedCount: '1', order: 'SO-A', quantity: '9007199254740993.0123456789' }) + '\n';
  const audit = {
    dataset: 'fixture',
    status: 'succeeded',
    count: 1,
    sha256: hash(bytes),
    querySha256: hash('B'),
  };
  await writeFile(join(f.root, raw), bytes, { flag: 'wx' });
  await writeFile(join(f.root, raw + '.audit.json'), JSON.stringify(audit), { flag: 'wx' });
  await writeFile(join(f.root, batch, 'rules-frozen.json'), JSON.stringify({ version: 'isolated' }), {
    flag: 'wx',
  });
  await writeFile(
    join(f.root, batch, 'completion.json'),
    JSON.stringify({ batch: 'fixtureA', reads: [audit] }),
    { flag: 'wx' }
  );
  for (const path of [archived, extra]) {
    await mkdir(dirname(join(f.root, path)), { recursive: true });
    await writeFile(join(f.root, path), JSON.stringify({ fixture: path }) + '\n', { flag: 'wx' });
  }
  const db = new DatabaseSync(join(f.root, 'results.sqlite'));
  try {
    const item = db.prepare('SELECT payload FROM quantity_reviews WHERE batch_id=?').get('fixtureA');
    const report = JSON.parse(item.payload);
    report.sourceManifest = [{ ...audit, file: 'fixture.ndjson' }];
    db.prepare('UPDATE quantity_reviews SET payload=? WHERE batch_id=?').run(
      JSON.stringify(report),
      'fixtureA'
    );
    const neighbor = { id: 'NEXT', salesOrder: 'SO-NEIGHBOR', status: 'matched', issues: [], evidence: [] };
    db.prepare('INSERT INTO ledger VALUES (?,?,?,?,?,?)').run(
      'archived',
      'NEXT',
      'matched',
      0,
      neighbor.salesOrder,
      JSON.stringify(neighbor)
    );
  } finally {
    db.close();
  }
  const originalFiles = [
    raw,
    raw + '.audit.json',
    join(batch, 'rules-frozen.json'),
    join(batch, 'completion.json'),
    join(batch, 'unified-statistics', 'results.sqlite'),
    ...batchQuantityKinds.map((kind) => join(batch, 'quantity', kind + '.csv')),
  ];
  const original = new Map();
  for (const path of [...originalFiles, archived, extra])
    original.set(path, hash(await readFile(join(f.root, path))));
  const readRoutes = [
    'batches',
    'records?batch=archived&q=SO-NEIGHBOR',
    'records?batch=fixtureA&q=SO-A',
    'quantity-review?batch=fixtureA',
  ];
  const exportRoutes = [
    'export?batch=archived&q=SO-NEIGHBOR',
    'export?batch=fixtureA&q=SO-A',
    ...batchQuantityKinds.map((kind) => 'quantity-review/export?batch=fixtureA&kind=' + kind),
  ];
  for (const kind of [
    'order-checks',
    'chain-checks',
    'processing-checks',
    'material-checks',
    'supply-trace',
    'unified-statistics',
  ]) {
    const scope =
      kind === 'material-checks'
        ? 'review=reviewA'
        : kind === 'supply-trace'
          ? 'batch=fixtureA&run=runA'
          : 'batch=fixtureA';
    const filter = scope + '&salesOrder=SO-A&productionOrder=MO-A';
    readRoutes.push(
      kind + (kind === 'supply-trace' ? '/rows' : '') + '?' + filter,
      kind + '/detail?' + scope + '&id=A'
    );
    exportRoutes.push(kind + '/export?' + filter);
  }
  async function capture(base) {
    const results = {};
    for (const path of [...readRoutes, ...exportRoutes]) {
      const response = await fetch(base + '/api/' + path);
      assert.equal(response.status, 200, path);
      if (exportRoutes.includes(path)) {
        assert.match(response.headers.get('content-type'), /^text\/csv/);
        const csv = Buffer.from(await response.arrayBuffer());
        assert(csv.includes(path.includes('archived') ? 'SO-NEIGHBOR' : 'SO-A'), path);
        assert(!csv.includes('SO-B'), path);
        results[path] = { sha256: hash(csv), name: response.headers.get('content-disposition') };
      } else {
        const json = await response.json();
        if (path === 'batches')
          assert.deepEqual(json.batches.map((row) => row.id).sort(), ['archived', 'fixtureA']);
        else if (path.startsWith('quantity-review'))
          assert.equal(json.sourceManifest[0].sha256, audit.sha256);
        else if (path.includes('/detail?')) assert.equal(json.id, 'A');
        else assert.equal(json.total, 1, path);
        results[path] = json;
      }
    }
    return results;
  }
  const before = await capture(f.base);
  const response = await f.post(commands.delete);
  assert.equal(response.status, 202);
  const { operation } = await response.json();
  assert.equal((await waitForWorker(f)).operation.status, 'succeeded');
  assert.deepEqual(
    (await (await fetch(f.base + '/api/batches')).json()).batches.map((row) => row.id),
    ['archived']
  );
  await assert.rejects(lstat(join(f.root, batch)), { code: 'ENOENT' });
  const recovery = join(f.recovery, operation.recoveryId);
  const manifestBytes = await readFile(join(recovery, 'manifest.json'));
  const pin = hash(manifestBytes);
  const expected = ['results.sqlite', ...originalFiles].sort();

  // Retain the unaffected data separately. Use SQLite's online backup instead of copying a live WAL.
  const retained = await mkdtemp(join(work, 'retained-'));
  const source = new DatabaseSync(join(f.root, 'supply-trace.sqlite'), { readOnly: true, defensive: true });
  try {
    await backup(source, join(retained, 'supply-trace.sqlite'));
  } finally {
    source.close();
  }
  original.set('supply-trace.sqlite', hash(await readFile(join(retained, 'supply-trace.sqlite'))));
  for (const path of [archived, extra]) {
    await mkdir(dirname(join(retained, path)), { recursive: true });
    await copyFile(join(f.root, path), join(retained, path), constants.COPYFILE_EXCL);
  }
  async function stage(destination, point) {
    if ((await readdir(destination)).length) throw new Error('RESTORE_NOT_EMPTY');
    const receipt = await readFile(join(point, 'manifest.json'));
    if (hash(receipt) !== pin) throw new Error('MANIFEST_CHANGED');
    const manifest = JSON.parse(receipt);
    assert.equal(manifest.recoveryId, operation.recoveryId);
    assert.equal(manifest.action, 'delete');
    assert.equal(manifest.batchId, 'fixtureA');
    assert(Number.isFinite(Date.parse(manifest.verifiedAt)));
    // Compare exact trusted relative names before using any entry from the copied manifest.
    assert.deepEqual(manifest.files.map((file) => file.path).sort(), expected);
    const plan = manifest.files.map((file) => ({ ...file, from: point }));
    for (const path of [archived, extra, 'supply-trace.sqlite'])
      plan.push({ path, from: retained, sha256: original.get(path) });
    for (const { from, path, sha256 } of plan) {
      const file = join(from, path);
      if (
        !(await lstat(file)).isFile() ||
        hash(await readFile(file)) !== sha256 ||
        (original.has(path) && original.get(path) !== sha256)
      )
        throw new Error('COPY_DAMAGED');
    }
    for (const { from, path, sha256 } of plan) {
      const target = join(destination, path);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(join(from, path), target, constants.COPYFILE_EXCL);
      assert.equal(hash(await readFile(target)), sha256);
    }
    for (const path of [
      'results.sqlite',
      'supply-trace.sqlite',
      join(batch, 'unified-statistics', 'results.sqlite'),
    ]) {
      const restored = new DatabaseSync(join(destination, path), { readOnly: true, defensive: true });
      try {
        assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
        assert.deepEqual(restored.prepare('PRAGMA foreign_key_check').all(), []);
        if (path === 'results.sqlite') {
          assert.equal(restored.prepare('PRAGMA user_version').get().user_version, 9);
          assert.equal(
            restored.prepare("SELECT COUNT(*) n FROM batches WHERE status='succeeded'").get().n,
            2
          );
          assert.equal(
            restored.prepare("SELECT COUNT(*) n FROM order_checks WHERE batch_id='fixtureA'").get().n,
            2
          );
        }
      } finally {
        restored.close();
      }
    }
  }
  // Corrupt disposable copies only. The operator recovery point remains untouched.
  const broken = await mkdtemp(join(work, 'damaged-'));
  for (const path of [...expected, 'manifest.json']) {
    await mkdir(dirname(join(broken, path)), { recursive: true });
    await copyFile(join(recovery, path), join(broken, path), constants.COPYFILE_EXCL);
  }
  for (const fault of ['manifest.json', raw, 'results.sqlite']) {
    const target = await mkdtemp(join(work, 'rejected-'));
    await writeFile(join(broken, fault), 'truncated');
    await assert.rejects(
      stage(target, broken),
      fault === 'manifest.json' ? /MANIFEST_CHANGED/ : /COPY_DAMAGED/
    );
    assert.deepEqual(await readdir(target), []);
    await copyFile(join(recovery, fault), join(broken, fault));
  }
  const restored = await mkdtemp(join(work, 'restored-'));
  await stage(restored, recovery);
  await assert.rejects(stage(restored, recovery), /RESTORE_NOT_EMPTY/);
  const server = await createOrderServer({ root: restored, runnerOverride: f.runner });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  try {
    const after = await capture('http://127.0.0.1:' + server.address().port);
    assert.deepEqual(after, before);
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
  for (const path of [...originalFiles, archived, extra])
    assert.equal(hash(await readFile(join(restored, path))), original.get(path));
  for (const path of [archived, extra])
    assert.equal(hash(await readFile(join(f.root, path))), original.get(path));
  assert.equal(hash(await readFile(join(recovery, 'manifest.json'))), pin);
  for (const { path, sha256 } of JSON.parse(manifestBytes).files)
    assert.equal(hash(await readFile(join(recovery, path))), sha256);
  assert.deepEqual(f.calls, []);
  console.log(
    'RESTORE_DRILL_PASS',
    JSON.stringify({
      recoveryFiles: expected.length,
      queries: readRoutes.length,
      csv: exportRoutes.length,
      integrity: 3,
      refusals: 4,
    })
  );
});
