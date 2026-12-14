import { exampleEdition } from '../inventory/source.mjs';
import { createBook } from '../orders/book.mjs';
import { hash } from '../projections/journal.mjs';
import { resolveMaterials } from '../orders/sample.mjs';

const ledger = '333',
  warehouse = 'W1',
  unit = '件';
const dueAt = '2026-12-03T00:00:00.000Z';
const start = Date.parse('2026-12-01T00:00:00.000Z');
const day = 86_400_000;
const whole = (count) => `${count}.000000`;

function materialsForDemo() {
  const editions = ['成品', '原料'].map((category, i) =>
    exampleEdition({
      id: `00000000-0000-4000-8000-00000000000${i + 1}`,
      publishedAt: new Date(start).toISOString(),
      code: `000${i + 1}`,
      name: `合成${category}`,
      category,
      unit,
    })
  );
  return resolveMaterials({
    editions,
    units: [unit],
    links: editions.map(({ objectKey: code }, i) => ({
      system: 'erp',
      scope: ledger,
      externalCode: `RAW0${i + 1}`,
      code,
      basis: 'demo-v1',
    })),
    grants: [{ system: 'erp', scope: ledger, categories: ['成品', '原料'] }],
  });
}

export function sample({ size = 50 } = {}) {
  // Six-digit identities keep the tie break identical to fixture order.
  if (!Number.isInteger(size) || size < 1 || size > 999999) throw new RangeError('size');
  const materials = materialsForDemo();
  const book = createBook({ materials });
  const [{ ref, code: product }, { code }] = materials;
  const events = [],
    lines = [];
  let position = 0;
  function emit(type, data) {
    const seq = events.length + 1;
    events.push({ seq, id: 'KIT' + seq, at: new Date(start + day + seq).toISOString(), type, data });
  }
  for (let i = 1; i <= size; i++) {
    const suffix = String(i).padStart(6, '0');
    const line = 'L' + suffix;
    lines.push(line);
    const submit = (type, data) => {
      const seq = ++position;
      return book.apply({
        seq,
        id: 'ORD' + seq,
        batch: 'demo',
        at: new Date(start + seq).toISOString(),
        ledger,
        orderId: 'PO' + suffix,
        lineId: '01',
        type,
        data,
      });
    };
    submit('order', { ref, quantity: '7.250000', dueAt });
    submit('source-state', { source: 'demo-erp', status: '10' });
    submit('source-state', { source: 'demo-store', status: 'issued' });
    submit('source-state', { source: 'demo-shop', status: '30' });
    const item = submit('report', { operation: 'FINAL', good: '2.250000', scrap: 0 });
    emit('order', { line, item });
  }
  emit('bom', { code: product, lines: [{ code, units: whole(2) }] });
  emit('inventory', { code, quantity: whole(4 * size + 2) });
  emit('reservation', { code, allocations: [{ orderId: lines.at(-1), quantity: whole(2) }] });
  emit('transit', {
    code,
    inbound: [
      { eta: dueAt, quantity: whole(2 * size) },
      { eta: '2026-12-03T00:00:00.001Z', quantity: whole(10 * size) },
    ],
  });
  // Independent oracle. Each order needs (7.25 - 2.25) * 2 = 10 pieces.
  // Of 4N + 2 on hand, two are held for the last line. Only 2N arrive by the deadline.
  const totals = {
    required: 10_000_000 * size,
    reserved: 2_000_000,
    stock: 4_000_000 * size,
    inbound: 2_000_000 * size,
    short: 4_000_000 * size - 2_000_000,
  };
  const keyed = Object.fromEntries(
    Object.entries(totals).map(([name, n]) => [name + hash(code).slice(0, 40), n])
  );
  return { ledger, warehouse, events, lines, control: { position: size + 4, rows: size, totals: keyed } };
}
