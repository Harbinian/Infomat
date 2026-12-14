// Real loopback requests against fresh, synthetic result stores. No SQL source
// connections, deployment settings, browser installation or operator key needed.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { createExchangeCheck } from './verify-exchange.mjs';

const temp = tmpdir();
process.env = { TEMP: temp, TMP: temp, TMPDIR: temp };
const { fixture, seedPublishedViews, readinessRows } =
  await import('../../apps/order-reconciliation-service/scripts/isolated-orders.mjs');
const orders = await createExchangeCheck('order-reconciliation');
const kitting = await createExchangeCheck('kitting-check');
const quantity = '9007199254740993.0123456789';
const workRow = {
  drawingNumber: 'D-A',
  componentName: 'sample',
  launchedQuantity: quantity,
  productionNumber: 'P-A',
  operationNumber: 'OP-A',
  operationName: 'sample',
  previousCompletedOn: null,
  aircraftBatch: 'B-A',
  categoryQualityNumber: null,
  partNumber: 'A',
  projectModel: null,
  manufacturingOutlineNumber: null,
  orderStartedAt: null,
  operationStatus: 'active',
  u8PartNumber: 'A',
  u8ProductionNumber: 'P-A',
  qualifiedQuantity: '1',
  scrapQuantity: '0',
  previouslyScrappedQuantity: '0',
  operationActivatedAt: null,
  productDrawingNumber: 'D-A',
  nonconformingQuantity: '0',
};
let unavailable = false;
const sourceReaders = {
  async dataset() {
    assert.fail('Snapshot collection was not requested');
  },
  async work({ offset }) {
    if (unavailable) throw new Error('offline');
    return { total: 1, rows: offset ? [] : [workRow] };
  },
  async readiness({ codes }) {
    if (unavailable) throw new Error('offline');
    return readinessRows(codes);
  },
};
const f = await fixture({ quantityHistory: true, sourceReaders });
const crossOrigin = 'https://other.invalid';

async function exchange(check, path, status, init, invalid = '') {
  const request = new Request(f.base + '/api/' + path, { redirect: 'error', ...init });
  const response = await fetch(request.clone());
  assert.equal(response.status, status, request.method + ' ' + path);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  await check.verify(request, response, { invalid });
  return response;
}
const get = (path, status = 200, invalid = '') => exchange(orders, path, status, {}, invalid);
const json = async (path) => (await get(path)).json();
async function csv(path) {
  const response = await get(path);
  assert.match(response.headers.get('content-disposition'), /^attachment; filename="[^"]+\.csv"$/);
  const text = await response.text();
  assert.match(text, /SO-A/);
  assert.doesNotMatch(text, /SO-B/);
  await exchange(orders, path, 403, { headers: { origin: crossOrigin } });
}

async function verifyPublishedChecks(name) {
  const material = name === 'material-checks';
  const supply = name === 'supply-trace';
  const scope = material ? 'review=reviewA' : supply ? 'batch=fixtureA&run=runA' : 'batch=fixtureA';
  const old = material ? 'review=archived' : 'batch=archived';
  const list = supply ? name + '/rows' : name;
  const filter = scope + '&salesOrder=SO-A&productionOrder=MO-A';
  const report = await json(name + '/review?' + scope);
  assert.equal(report.batchId, 'fixtureA');
  assert.equal(report.status, 'available');
  if (material) assert.equal(report.reviewId, 'reviewA');
  if (supply) assert.equal(report.runId, 'runA');
  const result = await json(list + '?' + filter + '&page=1&pageSize=20');
  assert.equal(result.total, 1);
  assert.equal(result.rows[0].id, 'A');
  const detail = await json(name + '/detail?' + scope + '&id=A');
  assert.equal(detail.id, result.rows[0].id);
  assert.equal(detail.salesOrder, 'SO-A');
  // Pagination must not limit CSV downloads.
  await csv(name + '/export?' + filter + '&page=2&pageSize=20');
  for (const path of [list, name + '/review', name + '/detail?' + scope, name + '/export']) {
    await get(path, 400, 'query');
  }
  await get(name + '/detail?' + scope + '&id=missing', 404);
  for (const path of [list + '?' + old, name + '/detail?' + old + '&id=A', name + '/export?' + old])
    await get(path, 409);
  const history = name + '/review?' + old;
  if (material || name === 'chain-checks') await get(history, 409);
  else assert.equal((await json(history)).status, 'not-collected');
}

async function verifyOrders() {
  const health = await json('health');
  assert.equal(health.sourceDriver, 'embedded');
  assert.equal(health.readOnlySources, true);
  assert.equal((await json('batches')).batches.length, 3);
  assert.equal((await json('batches/fixtureA')).batch.id, 'fixtureA');
  assert.equal((await json('batches/fixtureA/anomalies')).totalIssueCount, 0);
  await get('batches/missing', 404);
  await get('batches/missing/anomalies', 404);
  const filter = 'batch=fixtureA&kind=all&q=SO-A';
  const records = await json('records?' + filter);
  assert.equal(records.total, 1);
  const item = await json('record-detail?batch=fixtureA&id=A');
  assert.equal(item.recordId, records.rows[0].id);
  await get('record-detail?batch=fixtureA&id=missing', 404);
  await csv('export?' + filter);
  for (const path of ['records', 'record-detail', 'export', 'quantity-review/export'])
    await get(path, 400, 'query');
  for (const kind of [
    'supply-trace',
    'material-checks',
    'processing-checks',
    'chain-checks',
    'order-checks',
    'unified-statistics',
  ]) {
    await verifyPublishedChecks(kind);
  }
  assert.equal((await json('material-checks/reviews')).reviews[0].reviewId, 'reviewA');
  assert.equal((await json('quantity-review?batch=fixtureA')).version, 2);
  assert.equal((await json('quantity-review?batch=archived')).status, 'not-collected');
  assert.equal((await json('quantity-review?batch=legacy')).version, 1);
  await csv('quantity-review/export?batch=fixtureA&kind=sales');
  await get('quantity-review/export?batch=archived&kind=bom', 409);
  for (const path of ['work-in-progress?page=1', 'work-in-progress/export']) {
    const work = await json(path);
    assert.equal(work.total, 1);
    assert.equal(work.rows[0].launchedQuantity, quantity);
  }
  await get('work-in-progress?page=0', 400, 'query');
  await exchange(orders, 'work-in-progress/export', 403, { headers: { origin: crossOrigin } });
}

async function readiness(payload, status = 200, invalid = '', origin = f.base) {
  const headers = { origin, 'Content-Type': 'application/json' };
  if (invalid !== 'header') headers['X-Requested-With'] = 'order-reconciliation';
  const body = invalid === 'json' ? '{' : JSON.stringify(payload);
  return (
    await exchange(kitting, 'material-readiness/check', status, { method: 'POST', headers, body }, invalid)
  ).json();
}

try {
  await seedPublishedViews(f.root);
  await verifyOrders();
  const part = { mode: 'part', codes: 'A\nA' };
  const check = await readiness(part);
  assert.equal(check.inputCount, 2);
  assert.equal(check.summaries.length, 1);
  assert.equal(check.counts.short, 1);
  assert.equal(check.rows[0].shortage, '0.0000000001');
  assert.equal((await readiness({ mode: 'order', codes: 'MO-A' })).counts.ready, 1);
  await readiness({ mode: 'unknown', codes: 'A' }, 400, 'body');
  await readiness(part, 400, 'json');
  await readiness(part, 415, 'header');
  await readiness(part, 403, '', crossOrigin);
  unavailable = true;
  await get('work-in-progress', 503);
  await get('work-in-progress/export', 503);
  await readiness(part, 503);
  assert.deepEqual(f.calls, []);
  orders.report();
  kitting.report();
} finally {
  await f.close();
}
