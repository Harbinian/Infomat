import { createProjections, workshopPolicy } from '../projections/index.mjs';
import { check, envelope, instant, quantity, symbol } from '../projections/cdm.mjs';
import { resourceKey } from '../projections/orders.mjs';
import { formatScaled, toScaled } from '../orders/book.mjs';

const allowed = new Set([
  'material',
  'order',
  'plan',
  'source-state',
  'transition',
  'operation-transfer',
  'report',
  'resource-state',
]);

function scaled(value) {
  check(quantity(value) || (typeof value === 'string' && /^(0|[1-9]\d*)\.\d{6}$/.test(value)), 'QUANTITY');
  return toScaled(value);
}

export function normalizeExecution(event) {
  envelope(event);
  check(!event.at.startsWith('0000'), 'TIME');
  const { type, data } = event;
  check(allowed.has(type) && data && typeof data === 'object' && !Array.isArray(data));
  if (type === 'plan' || type === 'order') {
    check(!instant(data.dueAt).startsWith('0000'), 'TIME');
    return { ...event, data: { ...data, quantity: scaled(data.quantity) } };
  }
  if (type === 'report') {
    return { ...event, data: { ...data, good: scaled(data.good), scrap: scaled(data.scrap) } };
  }
  return event;
}

const stamp = (row) => ({ eventId: row.id, position: row.seq, at: row.at });

export function createExecution({ ledger, workshop, capacity = 4096 }) {
  check(symbol(ledger) && symbol(workshop), 'SCOPE');
  const engine = createProjections({ policy: workshopPolicy(), batchSize: capacity, capacity });
  const lines = new Set(),
    resources = new Map();
  let resourceEvents = 0;

  function applyBatch(events) {
    check(Array.isArray(events) && events.length, 'PACKET');
    check(events.length <= capacity, 'BACKPRESSURE');
    const start = engine.watermark().next;
    for (const [i, event] of events.entries()) check(event?.seq === start + i, 'GAP');
    const batch = events.map(normalizeExecution);
    // Only one contiguous batch enters the inner queue. Its pending identities must
    // be released on validation failure so the corrected packet can use the same slots.
    try {
      engine.enqueue(batch);
      engine.drain();
    } catch (error) {
      engine.discardPending();
      throw error;
    }
    for (const { type, data } of batch) {
      if (type === 'order') lines.add(data.orderId);
      if (type === 'resource-state') {
        const { kind, resourceId } = data;
        resources.set(resourceKey(kind, resourceId), { kind, resourceId });
        resourceEvents++;
      }
    }
  }

  function order(line) {
    const row = engine.order(line);
    if (!row) return null;
    return {
      line,
      code: row.code,
      state: row.state,
      operation: row.operation ?? null,
      planned: formatScaled(row.planned),
      actual: formatScaled(row.actual),
      scrap: formatScaled(row.scrap),
      position: row.seq,
      at: row.at,
      reports: engine.executions(line).map((r) => ({
        ...stamp(r),
        operation: r.operation,
        good: formatScaled(r.good),
        scrap: formatScaled(r.scrap),
      })),
      transfers: engine.operationHistory(line).map((r) => ({ ...stamp(r), from: r.from, to: r.to })),
    };
  }

  function resource({ kind, resourceId }) {
    const row = engine.resource(kind, resourceId);
    return (
      row && {
        ...stamp(row),
        kind,
        resourceId,
        status: row.status,
        line: row.orderId,
        operation: row.operation,
      }
    );
  }

  return {
    applyBatch,
    get(op, params) {
      check(params && (op === 'resource' || (op === 'order' && symbol(params.line))));
      return op === 'order' ? order(params.line) : resource(params);
    },
    rows: () => ({
      orders: Array.from(lines, order),
      resources: Array.from(resources.values(), resource),
      resourceEvents,
    }),
  };
}
