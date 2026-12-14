import { check, quantity } from './cdm.mjs';

// Synthetic UTC instants establish ordering, never elapsed-time measurements.
export function sampleEvents({ orders = 4, components = 4, graphNodes = 4, burst = 3 } = {}) {
  check([orders, components, graphNodes, burst].every((n) => quantity(n) && n > 0) && burst <= orders);
  const events = [];
  const at = (n) => new Date(Date.UTC(2026, 11, 12) + n).toISOString();
  function push(type, data) {
    const seq = events.length + 1;
    events.push({ seq, at: at(seq), id: 'DEMO-' + seq, type, data });
  }
  const materials = ['P', ...Array.from({ length: components }, (_, i) => 'MAT-' + i)];
  for (const code of materials) push('material', { code, label: '演练物料-' + code });
  push('bom', { code: 'P', lines: materials.slice(1).map((code) => ({ code, units: 2 })) });
  for (const code of materials.slice(1)) {
    push('inventory', { code, quantity: 9 * orders });
    push('reservation', { code, allocations: [] });
    push('transit', { code, inbound: [{ quantity: orders, eta: at(3600000) }] });
  }
  for (let i = 0; i < orders; i++) {
    const orderId = 'O' + i;
    push('order', { orderId, code: 'P', quantity: 5, dueAt: at(7200000 + i) });
    push('transition', { orderId, state: 'released' });
  }
  for (let i = 0; i < graphNodes; i++) push('quality-node', { nodeId: 'Q' + i, code: 'P', kind: 'lot' });
  for (let i = 1; i < graphNodes; i++)
    push('quality-link', { from: 'Q' + (i - 1), to: 'Q' + i, kind: 'input' });
  for (let i = 0; i < burst; i++) push('report', { orderId: 'O' + i, operation: 'FINAL', good: 1, scrap: 0 });
  return events;
}
