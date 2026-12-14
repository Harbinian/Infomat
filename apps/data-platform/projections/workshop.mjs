import { workshopPolicy } from './cdm.mjs';
import { hash } from './journal.mjs';

// All identifiers below are synthetic. Aliases are intentionally different
// between the three demo sources, including two incompatible uses of "30".
export function workshopEvents() {
  const events = [];
  const at = (n) => new Date(Date.UTC(2026, 11, 12) + n).toISOString();
  const push = (type, data) => {
    const seq = events.length + 1;
    events.push({ id: 'DEMO-W-' + seq, seq, at: at(seq), type, data });
  };
  const code = '00 演练成品 #/()'.padEnd(128, '品');
  const orderId = 'SAMPLE-ORDER';
  const operation = 'CUT';
  const change = (source, status) => push('source-state', { orderId, source, status });
  push('material', { code: 'DEMO-RAW', label: '合成原料' });
  push('material', { code, label: '演练名称'.padEnd(255, '样') });
  push('order', { orderId, code, quantity: 5, dueAt: at(60000) });
  change('demo-erp', '10');
  change('demo-store', 'issued');
  change('demo-shop', '30');
  push('operation-transfer', { orderId, from: null, to: operation });
  for (let i = 0; i < 200; i++) {
    push('resource-state', {
      kind: 'equipment',
      resourceId: 'EQ-DEMO',
      status: i % 2 ? 'active' : 'idle',
      orderId,
      operation,
    });
    push('resource-state', {
      kind: 'tooling',
      resourceId: 'TOOL-DEMO',
      status: i % 2 ? 'attached' : 'idle',
      orderId,
      operation,
    });
  }
  change('demo-shop', 'PAUSE');
  change('demo-shop', 'RESUME');
  push('report', { orderId, operation, good: 5, scrap: 0 });
  push('operation-transfer', { orderId, from: operation, to: 'FINAL' });
  push('report', { orderId, operation: 'FINAL', good: 5, scrap: 0 });
  push('operation-transfer', { orderId, from: 'FINAL', to: null });
  change('demo-erp', '30');
  change('demo-erp', '40');
  push('quality-node', {
    nodeId: 'S',
    code: 'DEMO-RAW',
    kind: 'supplier',
    details: { supplierId: 'SUP-DEMO' },
  });
  push('quality-node', {
    nodeId: 'M',
    code: 'DEMO-RAW',
    kind: 'material-lot',
    details: { batch: 'LOT-DEMO' },
  });
  push('quality-node', {
    nodeId: 'O',
    code,
    kind: 'operation',
    details: {
      orderId,
      operation,
      equipmentId: 'EQ-DEMO',
      toolingId: 'TOOL-DEMO',
      personId: 'STAFF-DEMO',
      parameters: [{ name: 'temperature', value: 24, unit: '°C' }],
    },
  });
  push('quality-node', {
    nodeId: 'F',
    code,
    kind: 'finished',
    details: { batch: 'F-DEMO', serial: 'SN-DEMO' },
  });
  for (const [from, to] of [
    ['S', 'M'],
    ['M', 'O'],
    ['O', 'F'],
  ])
    push('quality-link', { from, to, kind: 'sample' });
  const target = {
    nodeId: 'O',
    characteristic: 'length',
    unit: 'mm',
    equipmentId: 'EQ-DEMO',
    personId: 'DEMO-INSPECTOR',
  };
  push('quality-inspection', {
    ...target,
    inspectionId: 'I1',
    value: 13,
    outcome: 'fail',
    corrects: null,
    reason: null,
  });
  push('quality-inspection', {
    ...target,
    inspectionId: 'I2',
    value: 12.5,
    outcome: 'pass',
    corrects: 'I1',
    reason: '合成记录复核更正',
  });
  return events;
}

export function runWorkshop(create, replay) {
  const events = workshopEvents();
  const policy = workshopPolicy();
  const engine = create({ policy, batchSize: 31 });
  const { duplicates } = engine.enqueue([...events.toReversed(), events[20], events[21]]);
  while (engine.drain().applied) {
    // Each call drains one batch. Stop when the replay reaches its watermark.
  }
  const orderId = 'SAMPLE-ORDER';
  const summarize = (model) => ({
    watermark: model.watermark(),
    states: events
      .filter((e) => e.type === 'source-state')
      .map((e) => model.order(orderId, { seq: e.seq }).state),
    operations: model.operationHistory(orderId).map((row) => [row.from, row.to]),
    actual: model.order(orderId).actual,
    resourceEvents:
      model.resourceHistory('equipment', 'EQ-DEMO').length +
      model.resourceHistory('tooling', 'TOOL-DEMO').length,
    origins: {
      finished: model.traceBy({ kind: 'finished', serial: 'SN-DEMO' }, { direction: 'upstream' })[0].nodes
        .length,
      operation: model.traceBy({ kind: 'operation', orderId, operation: 'CUT' })[0].nodes.length,
      material: model.traceBy({ kind: 'material-lot', batch: 'LOT-DEMO' })[0].nodes.length,
      supplier: model.traceBy({ kind: 'supplier', supplierId: 'SUP-DEMO' }, { direction: 'downstream' })[0]
        .nodes.length,
    },
    inspections: model.trace('F', { direction: 'upstream' }).inspections,
  });
  const result = summarize(engine);
  return { ...result, duplicates, replayed: hash(result) === hash(summarize(replay(events, { policy }))) };
}
