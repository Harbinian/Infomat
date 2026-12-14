import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, unlink, rmdir, readdir } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';
import { ALL_DATASETS } from '../datasets.mjs';
import { freezeRules, readDataset } from '../collector.mjs';
import { createOrderGateway, orderSourceRoute } from '../source-gateway.mjs';
import { sourcePath } from '../source-read.mjs';

const origin = 'https://isolated.invalid';
const env = {
  ORDER_DB_DRIVER: 'gateway',
  ORDER_SOURCE_ORIGIN: origin,
  ORDER_SOURCE_BATCH_TOKEN: randomUUID(),
  ORDER_SOURCE_QUERY_TOKEN: randomUUID(),
};
const provider = { ...env, ORDER_SOURCE_PROVIDER: '1', ORDER_DB_DRIVER: 'node' };
const stockEnv = { U8_DB_DRIVER: 'gateway', U8_SOURCE_ORIGIN: origin, U8_SOURCE_QUERY_TOKEN: randomUUID() };
const hash = (input) => createHash('sha256').update(input).digest('hex');
const precise = '9007199254740993.0123456789';
const rows = [
  { _expectedCount: '2', raw: precise, note: '合成件'.repeat(16000) },
  { _expectedCount: '2', raw: null },
];
const ndjson = (values) => values.map((row) => JSON.stringify(row) + '\n').join('');
const synthetic =
  (records = rows) =>
  async ({ key, source, queryFile, outputFile, expectedHash, retainRows }) => {
    assert.equal(retainRows, false);
    assert.equal(hash(await readFile(queryFile)), expectedHash);
    const data = ndjson(records);
    const audit = {
      dataset: key,
      source,
      querySha256: expectedHash,
      status: 'succeeded',
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:00:01.000Z',
      count: records.length,
      sha256: hash(data),
      executedQuerySha256: hash('synthetic'),
      valueEncoding: 'server-nvarchar-lossless-numeric',
    };
    await writeFile(outputFile, data, { flag: 'wx' });
    await writeFile(outputFile + '.audit.json', JSON.stringify(audit), { flag: 'wx' });
    return { audit };
  };
const work = async ({ offset, pageSize, signal, requestTimeout }) => {
  assert.equal(signal.aborted, false);
  assert.equal(requestTimeout, pageSize === 50 ? 15000 : 60000);
  return { total: offset + 1, rows: [{ operationNumber: 'OP-A', launchedQuantity: precise }] };
};
const readiness = async ({ mode, codes, rowLimit, signal }) => {
  assert.equal(mode, 'part');
  assert.equal(rowLimit, 60000);
  assert.equal(signal.aborted, false);
  return codes.map((part) => ({ part, required: precise, issued: '-1.0000000000', audited: '0' }));
};
const route = (overrides = {}) =>
  orderSourceRoute(provider, { dataset: synthetic(), work, readiness, ...overrides });

// Exercise the actual Node receiver, using in-memory streams instead of a socket or SQL.
function transport(listener, remote = '127.0.0.1') {
  return async (url, init) => {
    assert.equal(url.origin, origin);
    assert.equal(url.pathname, sourcePath);
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    init.signal.throwIfAborted();
    const req = Object.assign(Readable.from([Buffer.from(init.body)]), {
      socket: { remoteAddress: remote },
      url: url.pathname,
      method: init.method,
      headers: init.headers,
    });
    const chunks = [];
    let status, headers;
    const res = new PassThrough();
    res.writeHead = (code, values) => {
      status = code;
      headers = new Headers(values);
    };
    res.on('data', (chunk) => chunks.push(chunk));
    await listener(req, res);
    assert.equal(headers.get('cache-control'), 'no-store');
    return new Response(Buffer.concat(chunks), { status, headers });
  };
}

async function withFolder(run) {
  const folder = await mkdtemp(join(tmpdir(), 'synthetic-order-'));
  try {
    await run(folder);
  } finally {
    await rmdir(folder);
  }
}
const material = { mode: 'part', codes: ['P-1', 'P-2'], rowLimit: 60000 };
const page = { offset: 50, pageSize: 50 };

async function localServer(server, run) {
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  const origin = 'http://127.0.0.1:' + server.address().port;
  try {
    await run(origin);
    const response = await fetch(origin + sourcePath, { method: 'POST', headers: { origin } });
    assert.notEqual(response.status, 200);
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
}

test('embedded reads use the actual order host without exposing an integration endpoint', async () => {
  const original = process.env;
  process.env = { ORDER_DB_DRIVER: 'embedded', TEMP: tmpdir(), TMP: tmpdir(), TMPDIR: tmpdir() };
  try {
    const { createOrderServer } = await import('../server.mjs');
    const sourceReaders = {
      dataset: synthetic(),
      work,
      readiness: async ({ codes }) =>
        codes.map((partCode, lookupIndex) => ({
          lookupIndex,
          partCode,
          detailId: null,
          orderId: null,
          allocationCount: null,
          required: null,
          issued: '0',
          audited: '0',
        })),
    };
    await withFolder(async (root) => {
      const server = await createOrderServer({ root, sourceReaders });
      try {
        await localServer(server, async (base) => {
          const health = await (await fetch(base + '/api/health')).json();
          assert.equal(health.sourceDriver, 'embedded');
          const wip = await (await fetch(base + '/api/work-in-progress?page=2')).json();
          assert.equal(wip.total, 51);
          assert.equal(wip.rows[0].launchedQuantity, precise);
          const live = await fetch(base + '/api/material-readiness/check', {
            method: 'POST',
            headers: {
              origin: base,
              'content-type': 'application/json',
              'x-requested-with': 'order-reconciliation',
            },
            body: JSON.stringify({ mode: 'part', codes: 'P-1' }),
          });
          assert.equal(live.status, 200);
          assert.equal((await live.json()).rows[0].status, 'missing');
          assert.equal(
            (await fetch(base + '/api/batches', { method: 'POST', headers: { origin: base } })).status,
            403
          );
        });
        const result = await readDataset('u8-sales', root, await freezeRules(), sourceReaders);
        assert.equal(result.audit.sha256, hash(ndjson(rows)));
        assert.equal(result.audit.gateway.version, '1.0.0');
      } finally {
        for (const item of await readdir(root, { withFileTypes: true })) {
          if (item.isFile()) await unlink(join(root, item.name));
          else if (item.isDirectory()) await rmdir(join(root, item.name));
        }
      }
    });
    assert.throws(() => createOrderGateway({ ORDER_DB_DRIVER: 'embedded', ORDER_SOURCE_ORIGIN: origin }));
    assert.throws(() => createOrderGateway({ ORDER_DB_DRIVER: 'embedded', ORDER_SOURCE_PROVIDER: '1' }));
  } finally {
    process.env = original;
  }
});

test('all fixed batch datasets use the collector with unchanged bytes, hashes, count and precision', async () => {
  const frozen = await freezeRules();
  const fetchStub = transport(route());
  const previous = globalThis.fetch;
  const original = process.env;
  // This test process only receives synthetic configuration, never real connector credentials.
  process.env = { ...env, TEMP: tmpdir(), TMP: tmpdir(), TMPDIR: tmpdir() };
  globalThis.fetch = fetchStub;
  try {
    await withFolder(async (stage) => {
      assert.deepEqual(Object.keys(frozen.queryHashes).sort(), Object.keys(ALL_DATASETS).sort());
      for (const key of Object.keys(ALL_DATASETS)) {
        const file = join(stage, key + '.ndjson');
        const result = await readDataset(key, stage, frozen);
        assert.equal(hash(await readFile(file)), hash(ndjson(rows)));
        assert.equal(result.audit.sha256, hash(ndjson(rows)));
        assert.equal(result.audit.querySha256, frozen.queryHashes[key]);
        assert.equal(result.audit.count, 2);
        assert.equal(result.audit.gateway.version, '1.0.0');
        assert.equal(result.audit.dataset, key);
        assert.deepEqual(result.rows, []);
        await unlink(file);
        await unlink(file + '.audit.json');
      }
    });
  } finally {
    globalThis.fetch = previous;
    process.env = original;
  }
});

test('snapshot rejects altered bytes/counts, foreign queries, rounded numbers and existing output', async () => {
  const key = 'u8-sales',
    source = 'u8',
    expectedHash = (await freezeRules()).queryHashes[key];
  await withFolder(async (folder) => {
    const outputFile = join(folder, 'test.ndjson');
    const params = { key, source, expectedHash, outputFile };
    const handler = transport(route());
    const consumer = createOrderGateway(env, handler);
    await assert.rejects(consumer.snapshot({ ...params, expectedHash: hash('unrecognized') }));
    await assert.rejects(consumer.snapshot({ ...params, key: 'u8-unknown' }));
    await assert.rejects(consumer.snapshot({ ...params, source: 'mes' }));
    for (const records of [[{ _expectedCount: '1', raw: 0.1 }], [{ _expectedCount: '3' }]]) {
      const bad = createOrderGateway(env, transport(route({ dataset: synthetic(records) })));
      await assert.rejects(bad.snapshot(params));
      assert.equal(existsSync(outputFile), false);
    }
    for (const field of ['x-source-request-id', 'x-source-batch', 'x-source-operation', 'body']) {
      const bad = createOrderGateway(env, async (...args) => {
        const result = await handler(...args);
        if (field === 'body')
          return new Response((await result.text()).replace(precise, '1'), { headers: result.headers });
        result.headers.set(field, 'forged');
        return result;
      });
      await assert.rejects(bad.snapshot(params));
      assert.equal(existsSync(outputFile), false);
    }
    const interrupted = createOrderGateway(env, async (...args) => {
      const response = await handler(...args);
      const chunk = new TextEncoder().encode((await response.text()).slice(0, 130));
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(chunk);
        },
        pull(controller) {
          controller.error(new Error('INTERRUPTED'));
        },
      });
      return new Response(body, { headers: response.headers });
    });
    await assert.rejects(interrupted.snapshot(params), /INTERRUPTED/);
    assert.equal(existsSync(outputFile), false);
    const empty = createOrderGateway(env, transport(route({ dataset: synthetic([]) })));
    const noRows = await empty.snapshot(params);
    assert.equal(noRows.audit.count, 0);
    assert.equal(noRows.audit.sha256, hash(''));
    await unlink(outputFile);
    await unlink(outputFile + '.audit.json');
    const result = await consumer.snapshot(params);
    assert.deepEqual(result.rows, rows);
    await assert.rejects(consumer.snapshot(params));
    assert.equal(await readFile(outputFile, 'utf8'), ndjson(rows));
    await unlink(outputFile);
    await unlink(outputFile + '.audit.json');
  });
});

test('live operations preserve decimal strings, page/export sizes, aborts and business errors', async () => {
  const consumer = createOrderGateway(env, transport(route()));
  const list = await consumer.readiness(material);
  assert.equal(list[0].required, precise);
  assert.equal((await consumer.work(page)).total, 51);
  assert.equal((await consumer.work({ offset: 0, pageSize: 1048575 })).rows[0].launchedQuantity, precise);
  await assert.rejects(consumer.work({ offset: 1, pageSize: 50 }));
  await assert.rejects(consumer.work({ ...page, signal: AbortSignal.abort() }));
  await assert.rejects(consumer.readiness({ ...material, codes: ['P', 'P'] }));
  await assert.rejects(consumer.readiness({ ...material, codes: ['a'.repeat(121)] }));
  await assert.rejects(consumer.readiness({ ...material, rowLimit: 60001 }));
  for (const message of ['READINESS_SOURCE_CHANGED', 'ETIMEOUT', 'SOURCE_FAILED']) {
    const bad = createOrderGateway(
      env,
      transport(
        route({
          readiness: async () => {
            throw Object.assign(new Error(message), { code: message });
          },
        })
      )
    );
    await assert.rejects(
      bad.readiness(material),
      message === 'ETIMEOUT'
        ? { name: 'TimeoutError' }
        : { message: message === 'READINESS_SOURCE_CHANGED' ? message : 'SOURCE_READ_REJECTED' }
    );
  }
  const rounded = createOrderGateway(
    env,
    transport(route({ readiness: async () => [{ required: 1.1, issued: '1', audited: '1' }] }))
  );
  await assert.rejects(rounded.readiness(material));
});

test('closed by default, explicit role, loopback only, no batch scope escalation or SQL/path parameters', async () => {
  assert.equal(orderSourceRoute(env), null);
  assert.throws(() => orderSourceRoute({ ...provider, ORDER_DB_DRIVER: 'gateway' }));
  assert.throws(() =>
    orderSourceRoute({ ...provider, ORDER_SOURCE_BATCH_TOKEN: provider.ORDER_SOURCE_QUERY_TOKEN })
  );
  assert.throws(() => createOrderGateway({ ...env, ORDER_SOURCE_ORIGIN: 'http://isolated.invalid' }));
  const counts = { batch: 0, live: 0 };
  const listener = route({
    dataset: async () => {
      counts.batch++;
    },
    work: async () => {
      counts.live++;
    },
  });
  const attempt = async (operation, params, token, remote = '127.0.0.1', extra = {}) => {
    const response = await transport(listener, remote)(new URL(sourcePath, origin), {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      signal: new AbortController().signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...extra },
      body: JSON.stringify({ version: '1.0.0', requestId: randomUUID(), operation, params }),
    });
    return response.status;
  };
  const query = env.ORDER_SOURCE_QUERY_TOKEN,
    batch = env.ORDER_SOURCE_BATCH_TOKEN;
  assert.equal(
    await attempt('orders.snapshot', { dataset: 'u8-sales', batch: 'a', querySha256: hash('unused') }, query),
    403
  );
  assert.equal(await attempt('orders.work', page, batch), 403);
  assert.equal(await attempt('orders.work', page, stockEnv.U8_SOURCE_QUERY_TOKEN), 403);
  assert.equal(await attempt('orders.work', page, query, '192.0.2.1'), 403);
  assert.equal(await attempt('orders.work', page, query, undefined, { origin }), 403);
  assert.equal(await attempt('orders.work', { ...page, queryFile: 'relative.sql' }, query), 400);
  assert.equal(await attempt('orders.work', { ...page, sql: 'unsupported' }, query), 400);
  assert.equal(await attempt('unknown', {}, query), 400);
  assert.deepEqual(counts, { batch: 0, live: 0 });
});

const stockAvailable = existsSync(new URL('../../u8-stock-order-query/package.json', import.meta.url));
test(
  '3088 fixed operations preserve pagination, quality detail keys, totals and UTC+8',
  { skip: !stockAvailable },
  async () => {
    const { stockSourceRoute, createStockGateway } =
      await import('../../u8-stock-order-query/source-gateway.mjs');
    const host = { ...stockEnv, U8_DB_DRIVER: 'node', U8_SOURCE_PROVIDER: '1' };
    let calls = 0;
    const query = async (operation, filters) => {
      calls++;
      if (operation === 'health')
        return {
          ok: true,
          readOnlyService: true,
          database: 'UFDATA_333_2025',
          databaseUser: 'va2',
          mappingCount: 1,
          beijingNow: '2026-01-01 08:00:00',
          timeZone: 'UTC+8',
        };
      const page = {
        ok: true,
        rows: [{ order: 'TEST', quantity: precise }],
        timeZone: 'UTC+8',
        checkedAtUtc8: '2026-01-01 08:00:00',
        page: filters.page,
        pageSize: filters.pageSize,
      };
      if (operation === 'quality-uniqueness-details') {
        assert.equal(filters.qualityNumber, '');
        return { ...page, total: 1 };
      }
      return { ...page, totals: { total: 1 } };
    };
    const handler = transport(stockSourceRoute(host, { query }));
    const consumer = createStockGateway(stockEnv, handler);
    assert.equal(stockSourceRoute(stockEnv), null);
    assert.equal((await consumer.queryDatabase('health')).readOnlyService, true);
    const filters = { page: 1, pageSize: 100 };
    const alert = await consumer.queryDatabase('list', { ...filters, qualityCheck: 'different' });
    assert.equal(alert.rows[0].quantity, precise);
    assert.equal(
      (await consumer.queryDatabase('quality-uniqueness', { ...filters, status: 'duplicate' })).totals.total,
      1
    );
    assert.equal(
      (
        await consumer.queryDatabase('quality-uniqueness-details', {
          ...filters,
          drawing: 'X',
          qualityNumber: '',
        })
      ).total,
      1
    );
    await assert.rejects(consumer.queryDatabase('list', { ...filters, qualityCheck: 'unknown' }));
    await assert.rejects(consumer.queryDatabase('list', { ...filters, where: 'unsupported' }));
    await assert.rejects(consumer.queryDatabase('quality-uniqueness-details', filters));
    await assert.rejects(consumer.queryDatabase('list', { ...filters, pageSize: 101 }));
    await assert.rejects(
      createStockGateway(
        { ...stockEnv, U8_SOURCE_QUERY_TOKEN: env.ORDER_SOURCE_QUERY_TOKEN },
        handler
      ).queryDatabase('health')
    );
    assert.equal(calls, 4);
    const original = process.env;
    process.env = { U8_DB_DRIVER: 'embedded' };
    try {
      const { createStockServer } = await import('../../u8-stock-order-query/server.mjs');
      const server = await createStockServer({ sourceReaders: { query } });
      await localServer(server, async (base) => {
        for (const path of [
          'health',
          'mappings',
          'quality-alerts',
          'quality-uniqueness',
          'quality-uniqueness/details?drawing=X&qualityNumber=',
        ]) {
          const response = await fetch(base + '/api/' + path);
          assert.equal(response.status, 200);
          const payload = await response.json();
          assert.equal(payload.ok, true);
          if (path !== 'health') assert.equal(payload.rows[0].quantity, precise);
        }
        assert.equal((await fetch(base + '/api/mappings?sql=unsupported')).status, 400);
        assert.equal((await fetch(base + '/api/mappings', { method: 'POST' })).status, 405);
      });
      assert.equal(calls, 9);
      assert.throws(() => createStockGateway({ U8_DB_DRIVER: 'embedded', U8_SOURCE_ORIGIN: origin }));
    } finally {
      process.env = original;
    }
  }
);
