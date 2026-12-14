import { check, envelope, symbol } from '../projections/cdm.mjs';
import { createProjections, workshopPolicy } from '../projections/index.mjs';
import { normalizeExecution } from '../execution/model.mjs';

const lookups = new Map([
  ['serial', ['finished', 'upstream', 'serial']],
  ['batch', ['material-lot', 'both', 'batch']],
  ['supplier', ['supplier', 'downstream', 'supplierId']],
]);
const quality = new Set(['quality-node', 'quality-link', 'quality-inspection']);

function present({ seq, id, at, ...data }) {
  return { ...data, position: seq, at, eventId: id };
}

export function createTraceability({ ledger, workshop, capacity = 4096 }) {
  check(symbol(ledger) && symbol(workshop), 'SCOPE');
  const graph = createProjections({ policy: workshopPolicy(), capacity, batchSize: capacity });
  const totals = { nodes: 0, edges: 0, inspections: 0, corrections: 0 };

  function applyBatch(events) {
    check(Array.isArray(events) && events.length, 'PACKET');
    check(events.length <= capacity, 'BACKPRESSURE');
    const start = graph.watermark().next;
    for (const [i, event] of events.entries()) check(event?.seq === start + i, 'GAP');
    const stagedOrders = new Map();
    const batch = events.map((event) => {
      const { type, data } = event;
      if (!quality.has(type)) {
        const input = normalizeExecution(event);
        if (type === 'order') stagedOrders.set(data.orderId, data.code);
        return input;
      }
      envelope(event);
      check(!event.at.startsWith('0000'), 'TIME');
      if (type === 'quality-node') {
        check(data?.details && Object.hasOwn(data, 'details'), 'QUALITY_ID');
        if (data.kind === 'operation') {
          const { orderId } = data.details;
          const code = stagedOrders.get(orderId) ?? graph.order(orderId)?.code;
          check(code && code === data.code, 'OPERATION');
        }
      }
      return event;
    });
    try {
      graph.enqueue(batch);
      graph.drain();
    } catch (error) {
      graph.discardPending();
      throw error;
    }
    for (const { type, data } of batch) {
      if (type === 'quality-node') totals.nodes++;
      if (type === 'quality-link') totals.edges++;
      if (type === 'quality-inspection') {
        totals.inspections++;
        if (data.corrects !== null) totals.corrections++;
      }
    }
  }

  function get(op, query) {
    check(lookups.has(op) && query, 'QUALITY_ID');
    const [kind, direction, field] = lookups.get(op);
    return graph.traceBy({ kind, [field]: query[field] }, { direction }).map((row) => ({
      root: row.root,
      direction,
      nodes: row.nodes.map(present),
      edges: row.edges.map(present),
      inspections: row.inspections.map(present),
    }));
  }

  return { applyBatch, get, rows: () => ({ ...totals }) };
}
