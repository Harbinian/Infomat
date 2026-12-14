// Synthetic input. Only the approved inventory edition format and scoped resolver cross this boundary.
import { normalizeEdition, exampleEdition, buildCrosswalk } from '../inventory/source.mjs';
import { check } from '../projections/cdm.mjs';

export function resolveMaterials({ editions, units, links, grants }) {
  const items = editions.map((e) => normalizeEdition(e, units).item);
  const allowed = buildCrosswalk(items, links).forAccess(grants);
  const byCode = new Map(items.map((i) => [i.code, i]));
  return links
    .filter((l) => l.system === 'erp')
    .map(({ scope: ledger, externalCode: ref, basis: evidence }) => {
      const code = allowed.resolve('erp', ledger, ref);
      check(code && byCode.get(code)?.status === 'enabled', 'GRANT');
      return { ledger, ref, code, unit: byCode.get(code).unit, evidence };
    });
}

export function sampleMaterials() {
  const ledgers = ['333', '444'];
  return resolveMaterials({
    editions: [exampleEdition()],
    units: ['件'],
    links: ledgers.map((scope) => ({
      system: 'erp',
      scope,
      externalCode: 'RAW01',
      code: '0001',
      basis: 'demo-v1',
    })),
    grants: ledgers.map((scope) => ({ system: 'erp', scope, categories: ['原料'] })),
  });
}
export const identity = { ledger: '333', orderId: 'PO1', lineId: '01' };
export function scenario(start = Date.parse('2026-12-01T00:00:00.000Z')) {
  const rows = [],
    dueAt = new Date(start + 86400000).toISOString();
  const add = (type, data) => {
    const seq = rows.length + 1;
    rows.push({
      seq,
      id: 'EV' + seq,
      batch: seq < 6 ? 'A' : 'B',
      at: new Date(start + seq).toISOString(),
      ...identity,
      type,
      data,
    });
  };
  const status = (source, status) => add('source-state', { source: 'demo-' + source, status });
  add('order', { ref: 'RAW01', quantity: '10.125', dueAt });
  status('erp', '10');
  status('store', 'issued');
  status('shop', '30');
  add('report', { operation: 'FINAL', good: '4.000001', scrap: 1 });
  status('shop', 'PAUSE');
  add('plan', { quantity: '11.125', dueAt });
  status('shop', 'RESUME');
  add('report', { operation: 'FINAL', good: '7.124999', scrap: 0 });
  status('erp', '30');
  status('erp', '40');
  return rows;
}
