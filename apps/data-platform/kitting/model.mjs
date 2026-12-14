import {
  check,
  envelope,
  instant,
  policyFor,
  quantity,
  shape,
  symbol,
  text,
  workshopPolicy,
} from '../projections/cdm.mjs';
import { supplyState, applySupply, materialize } from '../projections/readiness.mjs';
import { toScaled, formatScaled } from '../orders/book.mjs';

const policy = policyFor(workshopPolicy());
const orderFields = [
  'ledger',
  'orderId',
  'lineId',
  'code',
  'unit',
  'state',
  'planVersion',
  'planned',
  'actual',
  'variance',
  'dueAt',
  'at',
  'position',
  'eventId',
];

function fixed(value) {
  check(typeof value === 'string' && /^(0|[1-9]\d*)\.\d{6}$/.test(value), 'QUANTITY');
  return toScaled(value);
}

function time(value) {
  check(!instant(value).startsWith('0000'), 'TIME');
}

function readSnapshot(item, ledger, prior) {
  shape(item, orderFields);
  check(item.ledger === ledger, 'SCOPE');
  check(
    symbol(item.orderId) &&
      symbol(item.lineId) &&
      symbol(item.eventId) &&
      text(item.code, 128) &&
      text(item.unit, 64) &&
      symbol(item.state) &&
      Object.hasOwn(policy.transitions, item.state),
    'ORDER'
  );
  time(item.at);
  time(item.dueAt);
  check(
    quantity(item.position) && item.position > 0 && quantity(item.planVersion) && item.planVersion > 0,
    'VERSION'
  );
  if (prior) {
    check(
      item.orderId === prior.orderId &&
        item.lineId === prior.lineId &&
        item.code === prior.code &&
        item.unit === prior.unit,
      'IDENTITY'
    );
    check(
      item.position > prior.position && item.at >= prior.at && item.planVersion >= prior.planVersion,
      'VERSION'
    );
    if (item.planVersion === prior.planVersion) {
      check(item.planned === prior.planned && item.dueAt === prior.dueAt, 'VERSION');
    }
  }
  const planned = fixed(item.planned),
    actual = fixed(item.actual);
  check(planned > 0 && item.variance === formatScaled(actual - planned), 'QUANTITY');
  return { ...item, remaining: Math.max(0, planned - actual) };
}

function normalizeSupply(event, orders) {
  const { type, data } = event;
  check(text(data?.code, 128), 'UNKNOWN_CODE');
  const draft = { ...supplyState(), materials: new Set([data.code]), orders };
  const converted = { ...data };
  function lines(key, convert) {
    check(Array.isArray(data[key]));
    converted[key] = data[key].map(convert);
  }
  if (type === 'inventory') converted.quantity = fixed(data.quantity);
  if (type === 'bom')
    lines('lines', (row) => {
      check(text(row?.code, 128), 'UNKNOWN_CODE');
      draft.materials.add(row.code);
      return { ...row, units: fixed(row.units) };
    });
  if (type === 'reservation')
    lines('allocations', (row) => {
      check(symbol(row?.orderId));
      return { ...row, quantity: fixed(row.quantity) };
    });
  if (type === 'transit') {
    let total = 0;
    lines('inbound', (row) => {
      time(row?.eta);
      const amount = fixed(row.quantity);
      total += amount;
      check(quantity(total), 'OVERFLOW');
      return { ...row, quantity: amount };
    });
  }
  check(applySupply(draft, { ...event, data: converted }));
  const kind = type === 'invalidate' ? data.kind : type;
  return { kind, code: data.code, snapshot: draft.supply.get(kind).get(data.code) };
}

// The original allocator works in integers. One lot represents the entire outstanding
// line, with each component computed in millionths before any shared stock is touched.
function expand(order, bom) {
  if (!bom || !order.remaining || policy.inactive.includes(order.state)) return;
  const lines = new Map();
  for (const [code, units] of bom.lines) {
    const product = BigInt(order.remaining) * BigInt(units);
    check(product % 1000000n === 0n, 'PRECISION');
    const required = Number(product / 1000000n);
    check(quantity(required), 'OVERFLOW');
    lines.set(code, required);
  }
  return { seq: bom.seq, lines };
}

function component({ code, required, reserved, stock, inbound, short, reasons = [] }) {
  const amount = (n) => (reasons.length ? null : formatScaled(n));
  return {
    code,
    required: formatScaled(required),
    reserved: amount(reserved),
    stock: amount(stock),
    inbound: amount(inbound),
    short: amount(short),
    missing: [...reasons],
  };
}

export function createKitting({ ledger, warehouse }) {
  check(symbol(ledger) && symbol(warehouse), 'SCOPE');
  const state = { ...supplyState(), orders: new Map() };
  const orders = new Map(),
    products = new Map(),
    boms = new Map();
  const aliases = new Map(),
    units = new Map(),
    orderEvents = new Set(),
    orderPositions = new Set();
  const eventIds = new Set();
  let position = 0,
    lastTime = '';

  function refresh(line, expanded) {
    const table = state.supply.get('bom');
    if (expanded) table.set(line, expanded);
    else table.delete(line);
    state.ordersToRefresh.add(line);
  }

  function order(data) {
    shape(data, ['line', 'item']);
    const { line, item } = data;
    check(symbol(line));
    const next = readSnapshot(item, ledger, orders.get(line));
    const key = JSON.stringify([item.orderId, item.lineId]);
    check(!aliases.has(key) || aliases.get(key) === line, 'IDENTITY');
    check(!units.has(item.code) || units.get(item.code) === item.unit, 'UNIT');
    check(!orderEvents.has(item.eventId) && !orderPositions.has(item.position), 'VERSION');
    const expanded = expand(next, boms.get(item.code));
    aliases.set(key, line);
    units.set(item.code, item.unit);
    orderEvents.add(item.eventId);
    orderPositions.add(item.position);
    orders.set(line, next);
    if (!products.has(item.code)) products.set(item.code, new Set());
    products.get(item.code).add(line);
    state.orders.set(line, {
      code: line,
      state: item.state,
      dueAt: item.dueAt,
      remaining: Number(next.remaining > 0),
    });
    refresh(line, expanded);
  }

  function supply(event) {
    const { kind, code, snapshot } = normalizeSupply(event, orders);
    if (kind === 'bom') {
      const staged = new Map();
      for (const line of products.get(code) ?? []) staged.set(line, expand(orders.get(line), snapshot));
      if (snapshot) boms.set(code, snapshot);
      else boms.delete(code);
      for (const [line, expanded] of staged) refresh(line, expanded);
    } else {
      const table = state.supply.get(kind);
      if (snapshot) table.set(code, snapshot);
      else table.delete(code);
      state.materialsToRefresh.add(code);
    }
  }

  function apply(event) {
    envelope(event);
    check(event.seq > position && !eventIds.has(event.id), 'POSITION');
    time(event.at);
    check(event.at >= lastTime, 'TIME');
    if (event.type === 'order') order(event.data);
    else supply(event);
    materialize(state, policy);
    eventIds.add(event.id);
    lastTime = event.at;
    position = event.seq;
    return position;
  }

  function get(line) {
    const row = state.readiness.get(line);
    if (!row) return null;
    const order = orders.get(line);
    return {
      line,
      code: order.code,
      position,
      remaining: formatScaled(order.remaining),
      status: row.status,
      items: row.items.map(component),
    };
  }

  return { apply, get, rows: () => Array.from(orders.keys(), get), position: () => position };
}
