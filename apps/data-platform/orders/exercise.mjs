// End-to-end acceptance on a fresh directory. No SQL adapter or real credentials.
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { verifyJournal } from '../gateway.mjs';
import { createOrderPilot } from './pilot.mjs';
import { scenario, sampleMaterials, identity } from './sample.mjs';

export async function exerciseOrders(root) {
  const save = (file, data) => writeFileSync(join(root, file), JSON.stringify(data, null, 2), { flag: 'wx' });
  const events = scenario();
  const extras = Array.from({ length: 999 }, (_, i) => ({
    ...events[0],
    id: 'S' + i,
    batch: 'scale',
    orderId: 'S' + i,
    seq: 12 + i,
    at: events.at(-1).at,
    data: { ...events[0].data, quantity: '1' },
  }));
  const control = {
    position: 1010,
    rows: 1000,
    unmatched: 0,
    groups: [{ ledger: '333', unit: '件', rows: 1000, planned: '1010.125000', actual: '11.125000' }],
  };
  const packets = [],
    records = [],
    timings = [],
    observations = [];
  let down = false,
    drift = false;
  const pilot = await createOrderPilot({
    root,
    materials: sampleMaterials(),
    pull: (after) => {
      if (down) throw Error();
      return packets[after] ?? null;
    },
    summary: () => (drift ? { ...control, groups: [{ ...control.groups[0], actual: '10' }] } : control),
    report: (e) => observations.push(e),
  });

  try {
    const ledger = '333',
      key = randomBytes(32).toString('hex'),
      quota = randomBytes(32).toString('hex');
    const { client, stop } = pilot.connect({ app: 'reader', ledgers: [ledger], limit: 5000, key });
    pilot.connect({ app: 'single', ledgers: [ledger], limit: 1, key: quota });
    async function wire(op, q, status, { credential = key, method = 'GET', headers = {} } = {}) {
      const path = '/api/orders/v1/' + op,
        traceId = randomUUID();
      const query = Object.fromEntries(new URLSearchParams(q));
      const res = await fetch(pilot.origin + path + '?' + new URLSearchParams(q), {
        method,
        headers: { 'Trace-ID': traceId, 'X-API-Key': credential, ...headers },
      });
      const body = await res.json();
      assert.equal(res.status, status);
      assert.equal(res.headers.get('Trace-ID'), traceId);
      assert.equal(res.headers.get('Cache-Control'), 'no-store');
      records.push({ path, status, traceId, body, query });
      return body;
    }
    await wire('line', identity, 503);
    const submit = async (rows) => {
      packets.push({ seq: packets.length + 1, events: rows });
      const receipt = await pilot.capture();
      assert.equal(receipt.seq, packets.length);
      return receipt;
    };
    const committed = performance.now();
    const partial = await submit([events[0], events[2]]);
    assert.ok(partial.alerts.some((e) => e.code === 'GAP'));
    assert.equal((await wire('line', identity, 200)).meta.mode, 'snapshot');
    const receipt = await submit([events[1], ...events.slice(3), ...extras]);
    assert.equal(receipt.accepted, 1009);
    assert.equal(pilot.evidence('EV3').packet, 'source-1');
    const full = await wire('line', identity, 200);
    assert.equal(full.item.state, 'closed');
    assert.equal(full.item.actual, '11.125000');
    assert.equal(full.item.variance, '0.000000');
    assert.equal(full.item.code, '0001');
    const last = await wire('line', { ...identity, orderId: 'S998' }, 200);
    assert.equal(last.item.position, 1010);
    const visibleMs = performance.now() - committed;
    assert.ok(visibleMs < 60000);
    const old = { ...identity, at: events[4].at };
    const before = (await wire('history', old, 200)).item;
    assert.deepEqual(
      [before.planVersion, before.planned, before.actual, before.variance],
      [1, '10.125000', '4.000001', '-6.124999']
    );
    const after = (await wire('history', { ...identity, at: events[6].at }, 200)).item;
    assert.deepEqual([after.planVersion, after.planned, after.actual], [2, '11.125000', '4.000001']);
    const changes = await wire('changes', { ledger, after: 0, limit: 11 }, 200);
    assert.equal(changes.more, true);
    assert.deepEqual(
      changes.changes.map((c) => c.state),
      [
        'planned',
        'released',
        'issued',
        'running',
        'running',
        'suspended',
        'suspended',
        'resumed',
        'resumed',
        'completed',
        'closed',
      ]
    );
    await wire('changes', { ledger, after: 1010 }, 200);
    await wire('line', { ...identity, raw: 'x' }, 400);
    await wire('line', identity, 401, { credential: 'invalid' });
    await wire('line', identity, 403, { headers: { Origin: 'http://localhost' } });
    await wire('line', { ...identity, ledger: '444' }, 404);
    await wire('line', identity, 405, { method: 'POST' });
    await wire('changes', { ledger, after: 1011 }, 409);
    await wire('line', identity, 200, { credential: quota });
    await wire('line', identity, 429, { credential: quota });
    const consumer = new Map(),
      lines = new Map();
    const receive = (item) => {
      assert.ok(!consumer.has(item.eventId));
      consumer.set(item.eventId, item);
      lines.set(JSON.stringify([item.ledger, item.orderId, item.lineId]), item);
    };
    const delivered = await client.sync({ ledger, limit: 100, receive });
    assert.equal(delivered.count, 1010);
    assert.equal(lines.size, 1000);
    assert.equal(delivered.after, 1010);
    const repeated = await submit([
      ...pilot.replay({ batch: 'B' }),
      ...pilot.replay({ from: events[3].at, to: events[8].at }),
    ]);
    assert.equal(repeated.accepted, 0);
    assert.equal((await client.sync({ ledger, after: 1010, receive })).count, 0);
    assert.deepEqual((await client.history(old)).item, before);
    drift = true;
    assert.equal((await pilot.check()).status, 'alert');
    drift = false;
    const reconciled = await pilot.check();
    assert.ok(reconciled.pass && reconciled.recovered);
    assert.equal(pilot.state().quarantined, 0);
    down = true;
    assert.equal((await pilot.capture()).error, 'SOURCE_UNAVAILABLE');
    assert.equal((await client.line(identity)).meta.mode, 'snapshot');
    assert.deepEqual(await client.sync({ ledger, after: 3, receive }), {
      mode: 'snapshot',
      count: 0,
      after: 3,
    });
    down = false;
    await pilot.capture();
    assert.equal((await client.line(identity)).meta.mode, 'current');

    const concurrency = 6,
      rounds = 40;
    for (let i = 0; i < rounds; i++)
      await Promise.all(
        Array.from({ length: concurrency }, async (_, j) => {
          const query =
            j % 2 ? old : { ...identity, orderId: 'S' + (i * concurrency + j), at: events[10].at };
          const start = performance.now();
          const result = await client.history(query);
          timings.push(performance.now() - start);
          assert.equal(result.item.actual, j % 2 ? '4.000001' : '0.000000');
        })
      );
    timings.sort((a, b) => a - b);
    const p95Ms = timings[Math.ceil(timings.length * 0.95) - 1];
    assert.ok(p95Ms < 500);
    stop();
    await wire('line', identity, 401);
    const { apiFile, apiHead, opsFile, opsHead } = pilot.state();
    const audit = verifyJournal(apiFile, apiHead),
      ops = verifyJournal(opsFile, opsHead);
    // 11 paged pulls, empty tail, historical read, two lines and one suspended pull.
    const expected = records.length + 11 + 1 + 1 + 3 + timings.length;
    assert.equal(audit.length, expected);
    assert.equal(new Set(audit.map((e) => e.traceId)).size, expected);
    assert.ok(
      audit.every(
        (e) =>
          e.traceId &&
          e.inputDigest?.length === 64 &&
          e.durationMs >= 0 &&
          e.status &&
          (e.app === 'reader' || e.app === 'single' || e.status === 401)
      )
    );
    for (const r of records) assert.ok(audit.some((e) => e.traceId === r.traceId && e.status === r.status));
    assert.equal(ops.length, observations.length);
    save('wire.json', records);
    save('control.json', { control, observations });
    return {
      scope: 'synthetic-loopback',
      orders: lines.size,
      events: delivered.count,
      unmatched: 0,
      quarantined: 0,
      statePath: changes.changes.map((c) => c.state),
      before,
      after,
      final: full.item,
      visibleMs,
      history: { requests: timings.length, concurrency, p95Ms },
      reconciled,
      apiHead,
      opsHead,
      audited: audit.length,
      expected,
      modeDuringOutage: 'snapshot',
      recovered: true,
      replayed: packets[2].events.length,
      newOnReplay: repeated.accepted,
    };
  } finally {
    await pilot.close();
  }
}
