import { sample as execution } from '../execution/sample.mjs';
import { sample as kitting } from '../kitting/sample.mjs';

export function sample({ extraLots = 0 } = {}) {
  if (!Number.isInteger(extraLots) || extraLots < 0 || extraLots > 9999) throw new RangeError('extraLots');
  const { ledger, workshop, events, line, equipment, tooling } = execution();
  const product = events.find((e) => e.type === 'order').data.code;
  const component = kitting({ size: 1 }).events.find((e) => e.type === 'bom').data.lines[0].code;
  const serial = 'SN001',
    batch = 'LOT01',
    supplierId = 'SUP1';
  let time = Date.parse(events.at(-1).at);
  function emit(type, data) {
    const seq = events.length + 1;
    events.push({ seq, id: 'TRACE' + seq, at: new Date(++time).toISOString(), type, data });
  }
  const node = (nodeId, code, kind, details) => emit('quality-node', { nodeId, code, kind, details });
  const link = (from, to, kind) => emit('quality-link', { from, to, kind });

  emit('material', { code: component, label: '合成原料' });
  for (const id of [1, 2, 3]) node('S' + id, component, 'supplier', { supplierId: 'SUP' + id });
  // M1 and M3 are distinct physical lots with the same displayed batch number.
  node('M1', component, 'material-lot', { batch });
  node('M2', component, 'material-lot', { batch: 'LOT02' });
  node('M3', component, 'material-lot', { batch });
  node('M4', component, 'material-lot', { batch: 'LOT03' });
  const extra = Array.from({ length: extraLots }, (_, i) => 'X' + String(i + 1).padStart(4, '0'));
  for (const id of extra) node(id, component, 'material-lot', { batch: 'LOT-' + id });

  // Separate batches can use the same workshop line and resource history.
  for (const id of [1, 2, 3, 4, 5]) {
    node('O' + id, product, 'operation', {
      orderId: line,
      operation: id === 1 ? 'CUT' : 'FINAL',
      personId: 'OP' + id,
      equipmentId: equipment,
      toolingId: tooling,
      parameters: [{ name: 'temperature', value: 20 + id, unit: '°C' }],
    });
  }
  for (const id of [1, 2, 3, 4, 5]) {
    node('F' + id, product, 'finished', { batch: 'OUT' + id, serial: 'SN00' + id });
  }
  for (const [start, end] of [
    ['S1', 'M1'],
    ['S2', 'M2'],
    ['S3', 'M3'],
    ['S2', 'M4'],
  ]) {
    link(start, end, 'supply');
  }
  // M1 reaches O2 both directly and via O1. Traversal must keep both edges and count F1 once.
  for (const [start, end] of [
    ['M1', 'O1'],
    ['M1', 'O2'],
    ['M2', 'O1'],
    ['M1', 'O4'],
    ['M3', 'O3'],
    ['M4', 'O5'],
  ]) {
    link(start, end, 'consume');
  }
  for (const id of extra) {
    link('S1', id, 'supply');
    link(id, 'O1', 'consume');
  }
  link('O1', 'O2', 'flow');
  for (const [start, end] of [
    ['O2', 'F1'],
    ['O2', 'F2'],
    ['O4', 'F3'],
    ['O3', 'F4'],
    ['O5', 'F5'],
  ]) {
    link(start, end, 'produce');
  }

  const inspection = {
    nodeId: 'O1',
    characteristic: 'length',
    unit: 'mm',
    personId: 'QC1',
    equipmentId: equipment,
  };
  emit('quality-inspection', {
    ...inspection,
    inspectionId: 'I1',
    value: 13,
    outcome: 'fail',
    corrects: null,
    reason: null,
  });
  emit('quality-inspection', {
    ...inspection,
    inspectionId: 'I2',
    value: 12.5,
    outcome: 'pass',
    corrects: 'I1',
    reason: '合成检验值录入更正',
  });
  emit('quality-inspection', {
    ...inspection,
    nodeId: 'O3',
    inspectionId: 'I3',
    value: 12.4,
    outcome: 'pass',
    corrects: null,
    reason: null,
  });

  // Fixed oracle. Only shared supplier S1 gains extra lots. S3's M3 branch stays disconnected.
  const expected = {
    upstream: ['S1', 'S2', 'M1', 'M2', ...extra, 'O1', 'O2', 'F1'],
    byBatch: ['SN001', 'SN002', 'SN003', 'SN004'],
    bySupplier: ['SN001', 'SN002', 'SN003'],
  };
  // 1,016 execution events + 1 material + 17 nodes + 16 edges + 3 inspections.
  const control = {
    position: 1053 + 3 * extraLots,
    rows: 17 + extraLots,
    totals: { edges: 16 + 2 * extraLots, inspections: 3, corrections: 1 },
  };
  return { ledger, workshop, events, serial, batch, supplierId, control, expected };
}
