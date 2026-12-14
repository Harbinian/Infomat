import { applyOrder, snapshotAt } from '../projections/orders.mjs';
import {
  check,
  instant,
  policyFor,
  quantity,
  shape,
  symbol,
  text,
  workshopPolicy,
} from '../projections/cdm.mjs';

const policy = policyFor(workshopPolicy());
const fields = new Map([
  ['order', ['ref', 'quantity', 'dueAt']],
  ['plan', ['quantity', 'dueAt']],
  ['source-state', ['source', 'status']],
  ['report', ['operation', 'good', 'scrap']],
]);

function identity({ ledger, orderId, lineId }) {
  check(symbol(ledger) && symbol(orderId) && symbol(lineId));
  return JSON.stringify([ledger, orderId, lineId]);
}

function validTime(value) {
  check(!instant(value).startsWith('0000'), 'TIME');
}

export function toScaled(value) {
  const input = quantity(value) ? String(value) : value;
  check(typeof input === 'string' && /^(0|[1-9]\d*)(\.\d{1,6})?$/.test(input), 'QUANTITY');
  const [whole, fraction = ''] = input.split('.');
  const scaled = Number(whole + fraction.padEnd(6, '0'));
  check(quantity(scaled), 'OVERFLOW');
  return scaled;
}

export function formatScaled(integer) {
  check(Number.isSafeInteger(integer) || typeof integer === 'bigint', 'OVERFLOW');
  const digits = String(integer < 0 ? -integer : integer).padStart(7, '0');
  return (integer < 0 ? '-' : '') + digits.slice(0, -6) + '.' + digits.slice(-6);
}

function materialIndex(materials) {
  check(Array.isArray(materials), 'MAPPING');
  const codes = new Map(),
    origins = new Set(),
    units = new Map();
  for (const material of materials) {
    shape(material, ['ledger', 'ref', 'code', 'unit', 'evidence']);
    const { ledger, ref, code, unit, evidence } = material;
    check(
      symbol(ledger) && text(ref, 128) && text(code, 128) && text(unit, 64) && text(evidence, 255),
      'MAPPING'
    );
    const origin = JSON.stringify([ledger, ref]),
      target = JSON.stringify([ledger, code]);
    check(
      !codes.has(origin) && !origins.has(target) && (!units.has(code) || units.get(code) === unit),
      'MAPPING'
    );
    codes.set(origin, { code, unit });
    origins.add(target);
    units.set(code, unit);
  }
  return (ledger, ref) => {
    check(text(ref, 128), 'MAPPING');
    const material = codes.get(JSON.stringify([ledger, ref]));
    check(material, 'MAPPING');
    return material;
  };
}

export function createBook({ materials } = {}) {
  const resolve = materialIndex(materials);
  const lines = new Map(),
    ids = new Set();
  let position = 0,
    lastTime = '';
  function apply(event) {
    shape(event, ['seq', 'id', 'batch', 'at', 'ledger', 'orderId', 'lineId', 'type', 'data']);
    const { ledger, orderId, lineId, id, at, seq, data, type } = event;
    check(symbol(id) && symbol(event.batch) && fields.has(type));
    check(quantity(seq) && seq > position && !ids.has(id), 'POSITION');
    validTime(at);
    check(at >= lastTime, 'TIME');
    shape(data, fields.get(type));
    const key = identity(event);
    const prior = lines.get(key);
    check(type === 'order' ? !prior : prior, 'ORDER');
    const { code, unit } = prior ?? resolve(ledger, data.ref);
    const timeline = prior?.timeline ?? [];
    const planChanged = type === 'order' || type === 'plan';
    const planVersion = (timeline.at(-1)?.result.planVersion ?? 0) + Number(planChanged);
    // Keep in-progress changes local, including report rows staged before overflow checks.
    const draft = {
      materials: new Set([code]),
      orders: new Map(),
      history: new Map([[orderId, []]]),
      executions: new Map([[orderId, []]]),
      transfers: new Map(),
    };
    if (prior) draft.orders.set(orderId, prior.current);
    const payload = { orderId, ...data };
    if (planChanged) {
      validTime(data.dueAt);
      payload.quantity = toScaled(data.quantity);
    }
    if (type === 'report') {
      payload.good = toScaled(data.good);
      payload.scrap = toScaled(data.scrap);
    }
    delete payload.ref;
    if (type === 'order') payload.code = code;
    applyOrder(draft, { ...event, data: payload }, policy);
    const row = draft.orders.get(orderId);
    const result = {
      ledger,
      orderId,
      lineId,
      code,
      unit,
      state: row.state,
      planVersion,
      planned: formatScaled(row.planned),
      actual: formatScaled(row.actual),
      variance: formatScaled(row.variance),
      dueAt: row.dueAt,
      at,
      position: seq,
      eventId: id,
    };
    timeline.push({ at, seq, result });
    lines.set(key, { code, unit, timeline, current: row });
    ids.add(id);
    position = seq;
    lastTime = at;
    return { ...result };
  }
  function get(key, seq) {
    check(key);
    if (key.at !== undefined) validTime(key.at);
    return snapshotAt(lines.get(identity(key))?.timeline, { at: key.at, seq })?.result ?? null;
  }
  function rows(seq) {
    const results = [];
    for (const line of lines.values()) {
      const snapshot = snapshotAt(line.timeline, { seq });
      if (snapshot) results.push(snapshot.result);
    }
    return results;
  }
  function bounded(limit) {
    check(quantity(limit), 'POSITION');
    const seq = Math.min(position, limit);
    return { get: (key) => get(key, seq), rows: () => rows(seq) };
  }
  return { apply, bounded, get: (key) => get(key, position), rows: () => rows(position) };
}
