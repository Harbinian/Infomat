import { sample as kitting } from '../kitting/sample.mjs';

export function sample() {
  const {
    ledger,
    events: [snapshot],
  } = kitting({ size: 1 });
  const { line, item } = snapshot.data;
  const workshop = 'WS1',
    equipment = 'EQ1',
    tooling = 'TOOL1';
  const events = [];
  let time = Date.parse(item.at) - 5;
  function emit(type, data) {
    const seq = events.length + 1;
    events.push({ seq, id: 'EXEC' + seq, at: new Date(time).toISOString(), type, data });
  }
  const change = (source, status) => emit('source-state', { orderId: line, source, status });
  const move = (from, to) => emit('operation-transfer', { orderId: line, from, to });
  const report = (operation, good, scrap) => emit('report', { orderId: line, operation, good, scrap });
  function burst(operation) {
    for (let i = 0; i < 250; i++) {
      const detach = operation === 'FINAL' && i === 249;
      const binding = detach ? { orderId: null, operation: null } : { orderId: line, operation };
      emit('resource-state', {
        kind: 'equipment',
        resourceId: equipment,
        status: i % 2 ? 'idle' : 'active',
        ...binding,
      });
      emit('resource-state', {
        kind: 'tooling',
        resourceId: tooling,
        status: i % 2 ? 'idle' : 'attached',
        ...binding,
      });
    }
  }

  // Reconstruct the first five order events. Sequence disambiguates same-millisecond changes.
  emit('material', { code: item.code, label: '合成成品' });
  time++;
  emit('order', { orderId: line, code: item.code, quantity: item.planned, dueAt: item.dueAt });
  time++;
  change('demo-erp', '10');
  time++;
  change('demo-store', 'issued');
  time++;
  change('demo-shop', '30');
  move(null, 'CUT');
  burst('CUT');
  report('CUT', '3.000000', '0.125000');
  report('CUT', '4.375000', '0.000000');
  move('CUT', 'FINAL');
  time++;
  report('FINAL', item.actual, '0.000000');

  // The kitting snapshot saw the running line with 2.25 accepted pieces.
  time = Date.parse(snapshot.at) + 1;
  change('demo-shop', 'PAUSE');
  time++;
  change('demo-shop', 'RESUME');
  burst('FINAL');
  time++;
  report('FINAL', '5.000000', '0.125000');
  move('FINAL', null);
  time++;
  change('demo-erp', '30');
  time++;
  change('demo-erp', '40');

  // Only FINAL counts toward line quantities. CUT supplies 7.375 = 7.25 good + 0.125 scrap.
  // Two resources × two operations × 250 updates, plus 1 material, 1 order, 7 states, 4 reports, 3 moves.
  const totals = {
    planned: 7_250_000,
    actual: 7_250_000,
    scrap: 125_000,
    reports: 4,
    transfers: 3,
    resources: 2,
    resourceEvents: 1000,
  };
  return { ledger, workshop, line, equipment, tooling, events, control: { position: 1016, rows: 1, totals } };
}
