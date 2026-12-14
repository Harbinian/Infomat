// Local-only source. Exercise the real embedded gateway without opening a database.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createExchangeCheck } from './verify-exchange.mjs';
process.env = { U8_DB_DRIVER: 'embedded' };
const root = new URL('../../apps/u8-stock-order-query/', import.meta.url);
if (!existsSync(root)) console.log('schemaOnly warehouse-order-trace (optional directory absent)');
else {
  const check = await createExchangeCheck('warehouse-order-trace');
  const { createStockServer } = await import(new URL('server.mjs', root));
  const stamp = '2026-01-01 00:00:00';
  let offline = false;
  const server = await createStockServer({
    sourceReaders: {
      async query(operation, { page, pageSize, qualityCheck, drawing, qualityNumber }) {
        if (offline) throw Error('offline');
        const base = { ok: true, timeZone: 'UTC+8' };
        if (operation === 'health')
          return {
            ...base,
            database: 'UFDATA_333_2025',
            databaseUser: 'va2',
            beijingNow: stamp,
            mappingCount: 1,
            readOnlyService: true,
          };
        if (operation === 'quality-uniqueness-details') {
          assert.equal(drawing, 'A');
          assert.equal(qualityNumber, 'Q');
        }
        const rows = [{ drawing: 'A', qualityNumber: 'Q', alert: qualityCheck === 'different' }];
        return {
          ...base,
          page,
          pageSize,
          rows,
          checkedAtUtc8: stamp,
          ...(operation === 'quality-uniqueness-details' ? { total: 1 } : { totals: { total: 1 } }),
        };
      },
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    async function get(path, status = 200) {
      const req = new Request('http://127.0.0.1:' + server.address().port + '/api/' + path, {
        redirect: 'error',
      });
      const res = await fetch(req.clone());
      assert.equal(res.status, status, path);
      await check.verify(req, res, {
        invalid:
          status === 400 && path.startsWith('quality-alerts')
            ? 'unknownQuery'
            : path === 'quality-uniqueness/details'
              ? 'query'
              : '',
      });
      return res.json();
    }
    await get('health');
    await get('schema');
    for (const path of [
      'quality-uniqueness',
      'quality-uniqueness/details?drawing=A&qualityNumber=Q',
      'mappings?page=2',
      'quality-alerts',
    ]) {
      const result = await get(path);
      assert.equal(result.rows[0].alert, path === 'quality-alerts');
      if (path.startsWith('mappings')) assert.equal(result.page, 2);
    }
    for (const path of ['quality-uniqueness?status=x', 'quality-uniqueness/details', 'mappings?page=0'])
      await get(path, 400);
    await get('quality-alerts?page=2', 400);
    offline = true;
    for (const path of [
      'health',
      'quality-uniqueness',
      'quality-uniqueness/details?drawing=A&qualityNumber=Q',
      'quality-alerts',
      'mappings',
    ])
      await get(path, 503);
    check.report();
  } finally {
    server.close();
  }
}
