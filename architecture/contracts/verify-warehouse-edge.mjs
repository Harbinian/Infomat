import assert from 'node:assert/strict';
import { once } from 'node:events';
import { desktop } from './isolated-desktop.mjs';
for (const key of Object.keys(process.env)) if (key.startsWith('U8_')) delete process.env[key];
process.env.U8_DB_DRIVER = 'embedded';
const { createStockServer } = await import('../../apps/u8-stock-order-query/server.mjs');
let offline = false;
const stamp = '2026-01-01 00:00:00';
const data = Array.from({ length: 21 }, (_, i) => ({
  VoucherType: i ? '11' : '10',
  DetailID: i + 1,
  VoucherCode: 'DOC-' + (101 + i),
  InventoryCode: 'ITEM-A',
  InventoryName: '隔离示例物料',
  VoucherDate: '2026-01-01',
  AttributionRole: i ? 'actual' : 'origin',
  ResolutionStatus: 'resolved',
  SalesNumberReferenceStatus: 'matched',
  NumberReferenceStatus: 'matched',
  QualityNumberCheck: i ? 'same' : 'different',
  U8PartNumber: 'PART-A',
  PartNumberCheck: 'same',
  ProductionLineSequence: 1,
  SourceProductionNumber: 'SRC-A',
  AttributedProductionNumber: i ? 'ACT-A' : 'SRC-A',
  ProductionOrderCode: 'MO-A',
  QualityNumber: 'Q-A',
  ProductionQualityNumber: i ? 'Q-A' : 'Q-B',
  SalesOrderCode: 'SO-A',
  CapturedAtUtc8: stamp,
}));
const server = await createStockServer({
  sourceReaders: {
    async query(op, q) {
      const base = { ok: true, timeZone: 'UTC+8' };
      if (op === 'health')
        return {
          ...base,
          database: 'UFDATA_333_2025',
          databaseUser: 'va2',
          readOnlyService: true,
          mappingCount: data.length,
          beijingNow: stamp,
        };
      Object.assign(base, { checkedAtUtc8: stamp, page: q.page, pageSize: q.pageSize });
      if (offline) throw Error('offline');
      if (op === 'quality-uniqueness')
        return {
          ...base,
          rows: [
            {
              ProductDrawing: 'D-A',
              QualityNumber: 'Q-A',
              CheckStatus: 'duplicate',
              UnitCount: 2,
              SourceDetailCount: 2,
              SalesOrderCount: 2,
            },
          ],
          totals: { total: 1, duplicates: 1, unique: 0, pending: 0 },
        };
      if (op === 'quality-uniqueness-details') {
        assert.deepEqual([q.drawing, q.qualityNumber], ['D-A', 'Q-A']);
        return {
          ...base,
          total: 2,
          rows: ['A', 'B'].map((x, i) => ({ SalesOrderCode: 'SO-' + x, SalesDetailID: i + 1 })),
        };
      }
      assert.equal(op, 'list');
      const rows = data.filter(
        (r) =>
          (!q.voucher || r.VoucherCode.includes(q.voucher)) &&
          (q.qualityCheck !== 'different' || r.QualityNumber !== r.ProductionQualityNumber)
      );
      const issues = rows.filter((r) => r.VoucherType === '11').length;
      return {
        ...base,
        rows: rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize),
        totals: { total: rows.length, issues, receipts: rows.length - issues, pending: 0 },
      };
    },
  },
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
try {
  await desktop('warehouse', async (page, capture, issues) => {
    await page.route('**/*', (route) => {
      const req = route.request();
      if (req.url().startsWith(origin + '/') && req.method() === 'GET') return route.continue();
      issues.push('unexpected request');
      return route.abort();
    });
    await page.goto(origin);
    const rows = page.locator('#tableBody tr');
    await rows.first().waitFor();
    assert.equal(await rows.count(), 20);
    assert.match(await rows.first().innerText(), /入库来源[\s\S]*与生产值不一致[\s\S]*产出零件/);
    assert.match(await rows.nth(1).innerText(), /实际领用[\s\S]*销售源头[\s\S]*领用母件/);
    await capture('list');
    await page.click('#nextPage');
    await page.locator('#tableBody').getByText('DOC-121').waitFor();
    await page.fill('[name=voucher]', 'DOC-102');
    await page.click('#submitQuery');
    await page.locator('#tableBody').getByText('DOC-102').waitFor();
    assert.equal(await rows.count(), 1);
    await rows.first().press('Enter');
    const text = await page.innerText('#detailDialog');
    for (const value of ['DOC-102', 'ACT-A', 'SRC-A', 'SO-A']) assert(text.includes(value), value);
    await capture('detail');
    await page.keyboard.press('Escape');
    await page.click('#refreshAlerts');
    await page.click('#viewAlerts');
    assert.match(await page.innerText('#alertContent'), /DOC-101[\s\S]*Q-A[\s\S]*Q-B/);
    await capture('alert');
    await page.keyboard.press('Escape');
    offline = true;
    await page.click('#submitQuery');
    await page.locator('#errorNotice').waitFor();
    assert.equal(await rows.count(), 0);
    assert.equal(await page.inputValue('[name=voucher]'), 'DOC-102');
    offline = false;
    await page.reload();
    await rows.first().waitFor();
    assert.equal(await page.inputValue('[name=voucher]'), '');
    await page.click('a[href="/quality-uniqueness"]');
    await page.locator('#qualityBody tr').first().press('Enter');
    await page.locator('#qualityDetailRows article').nth(1).waitFor();
    assert.match(await page.innerText('#qualityDetailRows'), /SO-A[\s\S]*SO-B/);
    await capture('quality');
    assert.equal((await page.request.post(origin + '/api/mappings')).status(), 405);
    console.log(
      'PASS pagination, scope, detail, global alerts, offline clearing, reload, source details and read-only rejection'
    );
  });
} finally {
  server.closeAllConnections();
  server.close();
}
