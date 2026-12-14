import { createHash, generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { deflateSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOrderServer } from '../server.mjs';
import { issueAssertion } from '../shared-kernel.mjs';
import { Store } from '../store.mjs';
import { batchQuantityKinds, quantityKinds } from '../quantity-review.mjs';

export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const commands = {
  inventory: { action: 'inventory', confirmation: '全量盘点' },
  compact: { action: 'compact', confirmation: '回收空间' },
  delete: { action: 'delete', batchId: 'fixtureA', confirmation: 'fixtureA' },
};

async function seed(root, batch = 'fixtureA', codes = ['A', 'B']) {
  const legacy = batch === 'legacy';
  const dir = legacy ? join(root, 'quantity-review') : join(root, 'batches', batch, 'quantity');
  await mkdir(dir, { recursive: true });
  const store = new Store(join(root, 'results.sqlite'));
  try {
    for (const id of batch === 'fixtureA' ? ['archived', batch] : legacy ? [] : [batch]) {
      store.begin(id, { version: 'isolated' });
      store.db.prepare("UPDATE batches SET status='succeeded' WHERE id=?").run(id);
    }
    const report = {
      ...(legacy ? { version: 1 } : { version: 2, batchId: batch, reviewId: batch }),
      status: '待核查',
      reads: [{ startedAt: '2026-01-01T01:00:00Z', finishedAt: '2026-01-01T02:00:00Z' }],
      summary: { sales: 1, production: 1, orderAllocations: 1 },
      counts: {},
      examples: { sales: [{ 销售订单: 'SO-' + codes[0], 生产订单: 'MO-' + codes[0] }] },
      limitations: [],
      scope: '隔离测试资料',
      basis: '演示核查依据',
      files: {},
      sourceManifest: [
        {
          dataset: 'fixture',
          file: 'fixture.ndjson',
          status: 'succeeded',
          count: 1,
          sha256: hash('A'),
          querySha256: hash('B'),
        },
      ],
    };
    const labels = ['销售数量', '工单数量', 'BOM', '用料', '需求', '变更', '历史', '范围'];
    for (const [index, kind] of (legacy ? quantityKinds : batchQuantityKinds).entries()) {
      const file = kind + '.csv',
        data = `销售订单,生产订单,类型\r\nSO-${codes[0]},MO-${codes[0]},${kind}\r\n`;
      await writeFile(join(dir, file), data);
      report.files[kind] = { file, rows: 1, sha256: hash(data), label: labels[index] };
      report.counts[kind] = { 数值不同: 1 };
    }
    if (legacy) {
      await writeFile(join(dir, 'review.json'), JSON.stringify(report));
      return;
    }
    store.db.prepare('INSERT INTO quantity_reviews VALUES (?,?)').run(batch, JSON.stringify(report));
    const review = {
      batchId: batch,
      version: 1,
      status: 'available',
      columns: ['销售订单', '生产订单', '核查物料'],
      provenance: { kind: 'full_inventory' },
      sourceManifest: report.reads,
      summary: { confirmed: 1, pending: codes.length - 1, salesOrders: codes.length },
      boundary: '测试记录数值不同',
    };
    store.db.prepare('INSERT INTO order_check_reviews VALUES (?,?)').run(batch, JSON.stringify(review));
    for (const id of codes) {
      const salesOrder = 'SO-' + id,
        production = 'MO-' + id;
      const row = {
        id,
        salesOrder,
        classification: id === codes[0] ? 'confirmed_numeric_difference' : 'pending_evidence',
        category: '测试项目',
        productionOrders: [production],
        values: {
          销售订单: salesOrder,
          生产订单: production,
          核查物料: '测试物料',
          销售数量: '3',
          生产数量: '2',
        },
      };
      store.db
        .prepare('INSERT INTO order_checks VALUES (?,?,?,?,?,?,?)')
        .run(batch, id, row.classification, row.category, salesOrder, id, JSON.stringify(row));
      store.db.prepare('INSERT INTO order_check_production_orders VALUES (?,?,?)').run(batch, id, production);
    }
  } finally {
    store.close();
  }
}

// Build the already-published read models only. Never run collection or import source documents.
export async function seedPublishedViews(root) {
  const batch = 'fixtureA',
    run = 'runA',
    review = 'reviewA',
    time = '2026-01-01T02:00:00Z';
  const report = {
    batchId: batch,
    status: 'available',
    columns: ['销售订单', '生产订单', '备注'],
    categories: [],
  };
  const dir = join(root, 'batches', batch, 'unified-statistics');
  await mkdir(dir);
  const path = join(dir, 'results.sqlite');
  const db = new DatabaseSync(join(root, 'results.sqlite'));
  const trace = new DatabaseSync(join(root, 'supply-trace.sqlite'));
  const stats = new DatabaseSync(path);
  try {
    db.prepare('UPDATE batches SET summary_json=? WHERE id=?').run(
      JSON.stringify({ ledgerRows: 2, findings: 0, findingRecords: 0, unmatched: 0 }),
      batch
    );
    db.prepare('INSERT INTO material_reviews VALUES(?,?,?,?,?)').run(
      review,
      batch,
      'full_inventory',
      time,
      JSON.stringify({ ...report, reviewId: review })
    );
    db.prepare('INSERT INTO processing_reviews VALUES(?,?)').run(batch, JSON.stringify(report));
    db.prepare('INSERT INTO chain_reviews VALUES(?,?)').run(batch, JSON.stringify(report));
    trace
      .prepare('INSERT INTO reviews VALUES(?,?,?,?)')
      .run(run, batch, time, JSON.stringify({ ...report, runId: run }));
    stats.exec(
      'CREATE TABLE findings(id, family, category, classification, priority, frequency, score, sales_order, month, unit, payload); CREATE TABLE manifest(name, payload); CREATE TABLE production_orders(case_id,production_order);'
    );
    stats.prepare('INSERT INTO manifest VALUES(?,?)').run('report', JSON.stringify(report));
    for (const id of ['A', 'B']) {
      const salesOrder = 'SO-' + id,
        productionOrder = 'MO-' + id;
      const row = {
        id,
        salesOrder,
        productionOrder,
        productionOrders: [productionOrder],
        classification: 'pending_evidence',
        category: 'sample',
        values: { 销售订单: salesOrder, 生产订单: productionOrder, 备注: '=1+1' },
        evidence: { stockGroups: [{ warehouse: '测试' }] },
        reasonLabels: ['测试'],
      };
      const encoded = JSON.stringify(row),
        data = deflateSync(encoded);
      const ledger = { ...row, status: 'matched', inventoryCode: '=1+1', issues: [], evidence: [] };
      db.prepare('INSERT INTO ledger VALUES(?,?,?,?,?,?)').run(
        batch,
        id,
        'matched',
        0,
        salesOrder,
        JSON.stringify(ledger)
      );
      db.prepare('INSERT INTO material_checks VALUES(?,?,?,?,?,?,?)').run(
        review,
        id,
        'sample',
        salesOrder,
        productionOrder,
        id,
        encoded
      );
      db.prepare('INSERT INTO chain_checks VALUES(?,?,?,?,?,?,?)').run(
        batch,
        id,
        'pending_evidence',
        'backlog',
        salesOrder,
        productionOrder,
        encoded
      );
      db.prepare('INSERT INTO chain_production_orders VALUES(?,?,?)').run(batch, id, productionOrder);
      db.prepare('INSERT INTO processing_checks VALUES(?,?,?,?,?,?,?,?)').run(
        batch,
        id,
        'pending_evidence',
        'sample',
        salesOrder,
        productionOrder,
        1,
        data
      );
      db.prepare('INSERT INTO processing_production_orders VALUES(?,?,?)').run(batch, id, productionOrder);
      trace
        .prepare('INSERT INTO rows VALUES(?,?,?,?,?,?,?)')
        .run(
          run,
          id,
          'associated',
          salesOrder,
          productionOrder,
          id,
          deflateSync(JSON.stringify({ ...row, classification: 'associated' }))
        );
      stats
        .prepare('INSERT INTO findings VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, 'test', 'sample', 'pending_evidence', 'P4', 1, 1, salesOrder, 'unknown', id, data);
      stats.prepare('INSERT INTO production_orders VALUES(?,?)').run(id, productionOrder);
    }
    stats.close();
    const database = { sha256: hash(await readFile(path)) };
    db.prepare('INSERT INTO unified_reviews VALUES(?,?)').run(batch, JSON.stringify({ ...report, database }));
  } finally {
    if (stats.isOpen) stats.close();
    trace.close();
    db.close();
  }
}

export async function fixture({ quantityHistory = false, sourceReaders } = {}) {
  if (
    sourceReaders &&
    ['work', 'readiness', 'dataset'].some((name) => typeof sourceReaders[name] !== 'function')
  ) {
    throw new Error('Supply all isolated source readers');
  }
  const prefix = join(tmpdir(), 'infomat-orders-ops-');
  const work = await mkdtemp(prefix);
  const root = join(work, 'active'),
    recovery = join(work, 'recovery');
  await mkdir(recovery);
  await seed(root);
  if (quantityHistory) {
    await seed(
      root,
      'fixtureB',
      Array.from({ length: 22 }, (_, index) => 'X' + String(index).padStart(2, '0'))
    );
    await seed(root, 'legacy', ['HIST']);
  }
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const issuer = 'isolated-fixture';
  const keyPath = join(work, 'public.pem');
  await writeFile(keyPath, publicKey.export({ type: 'spki', format: 'pem' }));
  process.env.ORDER_OPS_ISSUER = issuer;
  process.env.ORDER_OPS_PUBLIC_KEY_FILE = keyPath;
  process.env.ORDER_OPS_RECOVERY_DIR = recovery;
  process.env.ORDER_ACCESS = 'current-host-only';
  process.env.ORDER_DB_DRIVER = sourceReaders ? 'embedded' : 'isolated';
  const calls = [];
  const runner = {
    active: null,
    async start() {
      calls.push('inventory');
      return 'isolated-new';
    },
  };
  const server = await createOrderServer({ root, runnerOverride: runner, sourceReaders });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const authorization = (overrides = {}, now) =>
    'Bearer ' +
    issueAssertion(
      {
        sub: 'fixtureAdmin',
        roles: ['data_ops_admin'],
        aud: 'order-reconciliation-ops',
        iss: issuer,
        ...overrides,
      },
      privateKey,
      now
    );
  const get = (path, token = authorization()) =>
    fetch(base + path, { headers: { Authorization: token, 'X-Requested-With': 'order-reconciliation' } });
  const ticket = async (input, token) => {
    const params = new URLSearchParams({ action: input.action });
    if (input.batchId) params.set('batch', input.batchId);
    const reply = await get('/ops/api/ticket?' + params, token);
    if (reply.status !== 200) throw new Error('Ticket failed: ' + reply.status);
    return (await reply.json()).ticket;
  };
  const post = async (
    input,
    path = input.action === 'inventory' ? '/ops/api/batches' : '/ops/api/results',
    options = {}
  ) => {
    const grant = options.ticket ?? (await ticket(input));
    return fetch(base + path, {
      method: 'POST',
      headers: {
        Origin: base,
        'Content-Type': 'application/json',
        'X-Requested-With': 'order-reconciliation',
        'X-Ops-Ticket': grant,
        Authorization: authorization(),
        ...options.headers,
      },
      body: JSON.stringify(input),
    });
  };
  async function close() {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    if (!work.startsWith(prefix)) throw new Error('Unexpected test directory');
    await rm(work, { recursive: true, force: true, maxRetries: 3 });
  }
  return {
    base,
    root,
    recovery,
    calls,
    runner,
    server,
    get,
    post,
    ticket,
    authorization,
    close,
    signingKey: privateKey,
  };
}

export function readinessRows(codes) {
  return codes.map((code, lookupIndex) => ({
    lookupIndex,
    partCode: 'A',
    productionOrder: 'MO-A',
    lineNumber: 1,
    productCode: 'P-A',
    materialCode: 'M-A',
    materialName: 'sample',
    unit: 'pcs',
    detailId: '1',
    orderId: '2',
    productionStatus: 3,
    allocationCount: 1,
    issueCount: 1,
    openCount: 0,
    required: '5.0000000001',
    issued: code === 'A' ? '5' : '6',
    audited: code === 'A' ? '5' : '6',
  }));
}
