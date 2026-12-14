// All five isolated services, one stable line. No database, real grants or external addresses.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createPilot } from './inventory/pilot.mjs';
import { exampleEdition } from './inventory/source.mjs';
import { createOrderPilot } from './orders/pilot.mjs';
import { resolveMaterials } from './orders/sample.mjs';
import { createKittingPilot, componentControl } from './kitting/service.mjs';
import { sample as kitSample } from './kitting/sample.mjs';
import { createExecutionPilot } from './execution/service.mjs';
import { sample as shopSample } from './execution/sample.mjs';
import { createTracePilot } from './traceability/service.mjs';
import { sample as qualitySample } from './traceability/sample.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const base = join(repo, 'artifacts/data-platform/qualification');
mkdirSync(base, { recursive: true });
const dir = mkdtempSync(join(base, 'chain-'));
console.log(dir);
const hosts = [];
async function launch(factory, domain, options) {
  const host = await factory({ ...options, root: join(dir, domain) });
  hosts.push(host);
  return host;
}
function save(name, value) {
  writeFileSync(join(dir, name + '.json'), JSON.stringify(value, null, 2), { flag: 'wx' });
}
function current(response) {
  assert.equal(response.meta.mode, 'current');
  return response;
}
async function walk() {
  const kit = kitSample({ size: 1 }),
    shop = shopSample(),
    quality = qualitySample();
  const { ledger, workshop, line } = shop,
    { warehouse } = kit;
  const categories = ['成品', '原料'],
    units = ['件'];
  const editions = categories.map((category, i) =>
    exampleEdition({ category, code: '000' + (i + 1), name: '合成' + category })
  );
  const links = editions.map(({ objectKey: code }, i) => ({
    scope: ledger,
    system: 'erp',
    externalCode: 'RAW0' + (i + 1),
    code,
    basis: 'demo-v1',
  }));
  const grants = [{ system: 'erp', scope: ledger, categories }];
  const inv = await launch(createPilot, 'inventory', {
    units,
    pull: (n) => (n === 0 ? { seq: 1, editions, links } : null),
    summary: () => ({ rows: 2, totals: { enabled: 2, disabled: 0 } }),
  });
  assert.equal((await inv.capture()).accepted, 2);
  const invClient = inv.connect({ app: 'order-intake', categories }).client;
  const materials = resolveMaterials({ editions, links, units, grants });
  const catalogue = [];
  for (const material of materials) {
    const item = current(await invClient.item(material.code)).item;
    assert.equal(item.unit, material.unit);
    assert.equal(item.status, 'enabled');
    catalogue.push(item);
  }
  assert.ok((await inv.check()).pass);
  const [product, component] = catalogue;

  // Capture the five order facts leading to the independent kit fixture's order snapshot.
  const epoch = Date.parse('2026-12-01T00:00:00.000Z');
  const key = { ledger, orderId: 'PO000001', lineId: '01' };
  const events = [
    ['order', { ref: materials[0].ref, quantity: '7.250000', dueAt: '2026-12-03T00:00:00.000Z' }],
    ['source-state', { source: 'demo-erp', status: '10' }],
    ['source-state', { source: 'demo-store', status: 'issued' }],
    ['source-state', { source: 'demo-shop', status: '30' }],
    ['report', { operation: 'FINAL', good: '2.250000', scrap: 0 }],
  ].map(([type, data], i) => ({
    ...key,
    seq: i + 1,
    id: 'ORD' + (i + 1),
    at: new Date(epoch + i + 1).toISOString(),
    batch: 'demo',
    type,
    data,
  }));
  const source = [{ seq: 1, events }];
  let orderControl = {
    position: 5,
    rows: 1,
    unmatched: 0,
    groups: [{ ledger, unit: product.unit, rows: 1, planned: '7.25', actual: '2.25' }],
  };
  const orders = await launch(createOrderPilot, 'orders', {
    materials,
    pull: (n) => source[n] ?? null,
    summary: () => orderControl,
  });
  assert.equal((await orders.capture()).accepted, 5);
  const client = orders.connect({ app: 'kit-intake', ledgers: [ledger] }).client;
  const open = current(await client.line(key)).item;
  assert.deepEqual(open, kit.events[0].data.item);
  assert.equal(open.code, product.code);
  assert.ok((await orders.check()).pass);

  const kits = await launch(createKittingPilot, 'kitting', { ledger, warehouse });
  kit.events[0].data.item = open;
  assert.equal(kit.events[1].data.lines[0].code, component.code);
  kits.commit({ batch: 'kit', events: kit.events });
  const readKit = kits.connect({ app: 'shop-intake' }).query;
  const need = current(await readKit('line', { ledger, warehouse, line })).item;
  assert.equal(need.items[0].short, '2.000000');
  assert.ok(kits.check(kit.control).pass);
  // An explicitly supplied replacement balance closes this shortage. No stock movement occurs.
  const replenishment = {
    seq: 6,
    id: 'RECEIVED',
    at: kit.events.at(-1).at,
    type: 'inventory',
    data: { code: component.code, quantity: '8.000000' },
  };
  kits.commit({ batch: 'replenishment', events: [replenishment] });
  const ready = current(await readKit('line', { ledger, warehouse, line, minPosition: 6 })).item;
  assert.equal(ready.status, 'ready');
  assert.ok(
    kits.check({
      position: 6,
      rows: 1,
      totals: componentControl([
        { code: component.code, required: '10', reserved: '2', stock: '6', inbound: '2', short: '0' },
      ]),
    }).pass
  );

  const execution = await launch(createExecutionPilot, 'execution', { ledger, workshop });
  assert.equal(shop.events[1].data.orderId, ready.line);
  assert.equal(shop.events[1].data.code, ready.code);
  const shopRead = execution.connect({ app: 'trace-intake' }).query;
  const split = shop.events.findIndex((e) => e.type === 'report' && e.data.operation === 'FINAL') + 1;
  execution.enqueue({ batch: 'previous', events: shop.events.slice(0, split) });
  execution.drain();
  const prior = current(await shopRead('order', { ledger, workshop, line })).item;
  assert.deepEqual(
    [prior.actual, prior.planned, prior.state, prior.at],
    [open.actual, open.planned, open.state, open.at]
  );
  execution.enqueue({ batch: 'next', events: shop.events.slice(split).toReversed() });
  execution.drain();
  const final = current(await shopRead('order', { ledger, workshop, line })).item;
  assert.equal(final.state, 'closed');
  assert.equal(final.actual, open.planned);
  assert.ok(execution.check(shop.control).pass);
  const history = [...execution.replay({ batch: 'previous' }), ...execution.replay({ batch: 'next' })];

  // Transfer only facts after the common point. Do not post any cumulative amount as a delta.
  const tail = history
    .slice(split)
    .filter((e) => e.type === 'source-state' || e.type === 'report')
    .map((e, i) => {
      const { orderId, ...data } = e.data;
      assert.equal(orderId, line);
      return { ...key, seq: 6 + i, id: e.id, at: e.at, batch: 'shop', type: e.type, data };
    });
  source.push({ seq: 2, events: tail });
  assert.equal((await orders.capture()).accepted, 5);
  const closed = current(await client.line(key)).item;
  assert.equal(closed.state, 'closed');
  assert.equal(closed.actual, final.actual);
  assert.deepEqual(current(await client.history({ ...key, at: open.at })).item, open);
  orderControl = {
    ...orderControl,
    position: 10,
    groups: [{ ledger, unit: product.unit, rows: 1, planned: '7.25', actual: '7.25' }],
  };
  assert.ok((await orders.check()).pass);
  kits.commit({
    batch: 'closed',
    events: [{ seq: 7, id: 'CLOSED', at: closed.at, type: 'order', data: { line, item: closed } }],
  });
  const released = current(await readKit('line', { ledger, warehouse, line })).item;
  assert.equal(released.status, 'inactive');

  const trace = await launch(createTracePilot, 'traceability', { ledger, workshop });
  assert.deepEqual(history, quality.events.slice(0, history.length));
  trace.commit({ batch: 'production', events: history });
  trace.commit({ batch: 'quality', events: quality.events.slice(history.length) });
  const inspect = trace.connect({ app: 'quality-review' }).query;
  const { serial, batch, supplierId } = quality;
  const [origins] = current(await inspect('serial', { ledger, workshop, serial })).items;
  assert.deepEqual(
    origins.nodes.map((n) => n.nodeId),
    quality.expected.upstream
  );
  assert.equal(origins.nodes.find((n) => n.nodeId === origins.root).code, product.code);
  assert.ok(origins.nodes.some((n) => n.kind === 'material-lot' && n.code === component.code));
  const operations = origins.nodes.filter((n) => n.kind === 'operation');
  assert.ok(
    operations.length &&
      operations.every(
        (n) => n.details.orderId === final.line && final.transfers.some((t) => t.to === n.details.operation)
      )
  );
  assert.equal(origins.inspections[1].corrects, origins.inspections[0].inspectionId);
  const serials = (items) =>
    [
      ...new Set(
        items
          .flatMap((t) => t.nodes)
          .filter((n) => n.kind === 'finished')
          .map((n) => n.details.serial)
      ),
    ].sort();
  const byBatch = serials(current(await inspect('batch', { ledger, workshop, batch })).items);
  const bySupplier = serials(current(await inspect('supplier', { ledger, workshop, supplierId })).items);
  assert.deepEqual(byBatch, quality.expected.byBatch);
  assert.deepEqual(bySupplier, quality.expected.bySupplier);
  assert.ok(trace.check(quality.control).pass);
  return {
    scope: 'isolated-synthetic',
    production: false,
    ledger,
    warehouse,
    workshop,
    line,
    catalogue,
    open,
    need,
    ready,
    prior,
    final,
    closed,
    released,
    serial,
    origins,
    batch,
    byBatch,
    supplierId,
    bySupplier,
    revisions: hosts.map((h) => h.state().revision),
  };
}
try {
  const result = await walk();
  assert.ok(result.revisions.every((value) => /^[a-f0-9]{64}$/.test(value)));
  save('chain', result);
  console.log(
    JSON.stringify({
      line: result.line,
      shortage: result.need.items[0].short,
      ready: result.ready.status,
      actual: result.closed.actual,
      byBatch: result.byBatch,
      bySupplier: result.bySupplier,
    })
  );
} finally {
  await Promise.all(hosts.map((host) => host.close()));
}

if (process.argv.includes('--all')) {
  const results = {};
  for (const name of ['inventory', 'orders', 'kitting', 'execution', 'traceability']) {
    const child = spawnSync(process.execPath, ['apps/data-platform/' + name + '/verify.mjs'], {
      cwd: repo,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 240000,
    });
    writeFileSync(join(dir, name + '.txt'), child.stdout ?? '', { flag: 'wx' });
    assert.equal(child.status, 0, name);
    const run = basename(child.stdout.split(/\r?\n/)[0]);
    const record = JSON.parse(readFileSync(join(base, run, 'result.json'), 'utf8'));
    assert.equal(record.production, false);
    assert.ok(record.coverage.lines >= 80);
    results[name] = { run, record };
    console.log(name, run);
  }
  save('results', results);
}
