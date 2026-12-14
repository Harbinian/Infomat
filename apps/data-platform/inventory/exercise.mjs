import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { basename, join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { exampleEdition as make } from './source.mjs';
import { openInventory } from './store.mjs';
import { sourcePump, subscription } from './delivery.mjs';
import { createAccess, createSupply } from './api.mjs';
import { createInventoryClient } from './client.mjs';
import { scheduleReconciliation } from './reconcile.mjs';
import { createJournal, verifyJournal } from '../gateway.mjs';
import { createProjections } from '../projections/index.mjs';
import { describeSupply } from './lineage.mjs';

const secret = () => randomBytes(32).toString('hex');
const dump = (root, file, value) =>
  writeFileSync(join(root, file + '.json'), JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
const keyOf = (item) => item.code;

export async function exercise(root) {
  const journal = createJournal(join(root, 'api'));
  const signals = createJournal(join(root, 'operations'));
  const db = openInventory({ root, units: ['件'] });
  const source = [],
    observations = [],
    samples = [],
    latency = [];
  let offline = false,
    ready = true,
    calls = 0;
  const pump = sourcePump({
    root,
    accept: db.accept,
    heartbeat: db.heartbeat,
    pull: (after) => {
      if (offline) throw new Error();
      return source[after] ?? null;
    },
    report: (r) => signals.audit({ action: 'ingest', ...r }),
  });
  const access = createAccess(),
    key = secret(),
    secondary = secret();
  const server = createSupply({ access, read: () => (ready ? db.read() : null), audit: journal.audit });
  server.on('request', () => calls++);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const client = createInventoryClient({ origin, key: () => key, limit: 1 });
    const probe = async (route, status = 200, identity = key, method = 'GET', save = true) => {
      const path = '/api/inventory/v1/' + route;
      const headers = { 'Trace-ID': randomUUID(), 'X-API-Key': identity };
      const response = await fetch(origin + path, {
        headers,
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      const traceId = response.headers.get('Trace-ID');
      const body = await response.json();
      assert.equal(traceId, headers['Trace-ID']);
      assert.equal(response.status, status);
      if (save) samples.push({ path: path.split('?')[0], status, traceId, body });
      return body;
    };
    const first = make(),
      second = make({ code: '0002' }),
      third = make({ code: '0003' });
    const links = ['erp', 'production', 'customer'].map((system, i) => ({
      system,
      scope: 'isolated',
      externalCode: 'EXT-' + i,
      code: '0001',
      basis: '合成凭据',
    }));
    source.push({
      seq: 1,
      editions: [first, second, third, make({ code: '0004', unit: '演练无效单位' })],
      links,
    });
    const initial = await pump.run();
    assert.equal(initial.accepted, 3);
    assert.equal(initial.alerts[0].code, 'DEAD_LETTERS');
    for (const l of links) assert.equal(db.crosswalk().resolve(l.system, l.scope, l.externalCode), '0001');
    const grantId = access.grant({ app: 'catalog', key, categories: ['原料'], limit: 1000 }, db.read());
    access.grant({ app: 'secondary', key: secondary, categories: ['原料'], limit: 1 }, db.read());
    const consumer = createInventoryClient({ origin, key: () => key });
    const queue = subscription({
      root,
      grantId,
      app: 'catalog',
      read: db.read,
      authorize: access.authorize,
      audit: (r) => signals.audit({ action: 'deliver', ...r }),
      deliver: async (e) => {
        const delivered = await consumer.consume(e);
        assert.equal(delivered.state, 'current');
        samples.push({ path: 'inventory.v1.changed', status: 200, traceId: e.traceId, body: e });
        return e.eventId;
      },
    });
    const base = await client.sync();
    assert.equal(base.state, 'current');
    assert.deepEqual(base.items.map(keyOf), ['0001', '0002', '0003']);
    latency.push(Date.now() - Date.parse(first.publishedAt));
    const models = createProjections();
    models.enqueue(
      base.items.map((i, n) => ({
        id: 'item-' + i.code,
        seq: n + 1,
        at: i.updatedAt,
        type: 'material',
        data: { code: i.code, label: i.name },
      }))
    );
    assert.equal(models.drain().applied, 3);
    assert.ok(models.material('0001'));
    const begin = await queue.run();
    assert.equal(begin.sent, 3);
    const page = await probe('items?limit=1');
    assert.ok(page.next);
    const change = make({ version: 2, previousEditionId: first.id, name: '合成更正' });
    const stop = make({ code: '0002', version: 2, previousEditionId: second.id, status: '停用' });
    source.push({ seq: 2, editions: [change, first, stop] });
    const commit = await pump.run();
    assert.equal(commit.accepted, 2);
    const current = await client.sync();
    assert.equal(current.items[0].name, '合成更正');
    assert.equal(current.items[1].status, 'disabled');
    latency.push(Date.now() - Date.parse(change.publishedAt));
    const later = await queue.run();
    assert.equal(later.sent, 2);
    assert.equal((await queue.run(db.replay({ batch: 'source-2' }))).sent, 0);
    assert.equal((await probe('item?code=0001')).item.version, 2);
    const delta = await probe('changes?since=' + base.watermark);
    assert.deepEqual(
      delta.changes.map((e) => e.kind),
      ['created', 'created', 'created', 'changed', 'disabled']
    );
    const trail = db.evidence(delta.changes.at(-1).eventId);
    assert.equal(trail.sourceId, stop.id);
    assert.equal(trail.traceId, commit.traceId);
    dump(root, 'lineage', describeSupply(trail));
    await probe('items?limit=1&cursor=' + page.next, 409);
    await probe('items?limit=101', 400);
    await probe('items', 401, secret());
    await probe('item?code=wrong', 404);
    await probe('items', 405, key, 'POST');
    await probe('items', 200, secondary);
    await probe('items', 429, secondary);
    ready = false;
    await probe('items', 503);
    ready = true;

    offline = true;
    assert.equal((await pump.run()).error, 'SOURCE_UNAVAILABLE');
    const fallback = await client.sync();
    assert.equal(fallback.state, 'snapshot');
    assert.equal(fallback.items.length, 3);
    assert.equal(fallback.watermark, current.watermark);
    await probe('item?code=0001');
    offline = false;
    assert.ok((await pump.run()).idle);
    assert.equal(db.read().mode, 'current');

    let drift = true;
    const job = scheduleReconciliation({
      intervalMs: 20,
      source: () => ({ rows: drift ? 4 : 3, totals: { enabled: 2, disabled: 1 } }),
      read: () => {
        const { items } = db.read();
        return {
          rows: items.length,
          totals: {
            enabled: items.filter((i) => i.status === 'enabled').length,
            disabled: items.filter((i) => i.status === 'disabled').length,
          },
        };
      },
      report: (ev) => {
        observations.push(ev);
        signals.audit({ action: 'reconcile', ...ev });
        drift = false;
      },
    });
    job.start();
    try {
      for (let i = 0; i < 100 && observations.length < 2; i++) await wait(10);
    } finally {
      await job.stop();
    }
    assert.equal(observations[0].status, 'alert');
    assert.ok(observations[1].recovered);
    dump(root, 'reconciliation', observations);

    const times = [],
      concurrency = 6,
      requests = 120;
    const started = performance.now();
    for (let i = 0; i < requests; i += concurrency) {
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          const start = performance.now();
          const result = await probe('item?code=0001', 200, key, 'GET', false);
          assert.equal(result.item.code, '0001');
          times.push(performance.now() - start);
        })
      );
    }
    const throughput = (requests * 1000) / (performance.now() - started);
    const p95Ms = times.sort((a, b) => a - b)[Math.ceil(requests * 0.95) - 1];
    source.push({
      seq: 3,
      editions: [make({ version: 3, previousEditionId: change.id, category: '已转出' })],
    });
    await pump.run();
    await probe('items', 403);
    await assert.rejects(queue.run());
    assert.equal((await client.sync()).status, 403);
    access.revoke('catalog');
    const records = verifyJournal(journal.file, journal.head());
    const operations = verifyJournal(signals.file, signals.head());
    assert.equal(records.length, calls);
    assert.ok(records.every((e) => e.traceId && e.inputDigest && e.durationMs >= 0 && e.status));
    assert.equal(
      records.some((e) => JSON.stringify(e).includes(key)),
      false
    );
    dump(root, 'contracts', samples);
    const result = {
      status: 'isolated',
      calls,
      audited: records.length,
      operations: operations.length,
      concurrency,
      requests,
      p95Ms,
      requestsPerSecond: throughput,
      syncMs: latency,
      dead: db.deadLetters().length,
      subscribed: begin.sent + later.sent,
      downgrade: fallback.state,
      recovered: observations[1].recovered,
      revision: db.read().revision,
      apiLog: basename(journal.file),
      apiHead: journal.head(),
      operationLog: basename(signals.file),
      operationHead: signals.head(),
      pass: p95Ms < 100 && Math.max(...latency) < 60000 && calls === records.length,
    };
    dump(root, 'inventory', result);
    return result;
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
