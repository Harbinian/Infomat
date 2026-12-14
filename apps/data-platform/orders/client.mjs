import { randomUUID } from 'node:crypto';
import { symbol, quantity, text } from '../projections/cdm.mjs';
import { verifyLock } from './contracts/version.mjs';

const { openapi, schema, version } = verifyLock();
const { Snapshot, Meta, Failure } = schema.$defs;
const base = '/api/orders/v1/';
const fields = ['ledger', 'orderId', 'lineId'];
const shape = (obj, keys) =>
  obj &&
  typeof obj === 'object' &&
  !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length &&
  keys.every((k) => Object.hasOwn(obj, k));
const utc = (s) =>
  typeof s === 'string' &&
  s.length === 24 &&
  !s.startsWith('0000') &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString() === s;
function failure(status = 0, code = 'INVALID_CONTRACT') {
  return Object.assign(new Error(code), { status });
}
function requireInput(valid) {
  if (!valid) throw failure(400, 'BAD_REQUEST');
}

function consistent(row) {
  if (
    !shape(row, Snapshot.required) ||
    !fields.every((f) => symbol(row[f])) ||
    !symbol(row.eventId) ||
    !Snapshot.properties.state.enum.includes(row.state) ||
    !text(row.code, 128) ||
    !text(row.unit, 64) ||
    !utc(row.at) ||
    !utc(row.dueAt) ||
    !quantity(row.planVersion) ||
    row.planVersion < 1 ||
    !quantity(row.position) ||
    row.position < 1
  )
    return false;
  const values = [];
  for (const name of ['planned', 'actual', 'variance']) {
    const s = row[name];
    if (
      typeof s !== 'string' ||
      !new RegExp(Snapshot.properties[name].pattern).test(s) ||
      s === Snapshot.properties[name].not?.const
    )
      return false;
    values.push(Number(s.replace('.', '')));
  }
  return values.every(Number.isSafeInteger) && values[1] - values[0] === values[2];
}

export function createOrderClient({ origin, key } = {}) {
  if (
    typeof origin !== 'string' ||
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(origin) ||
    typeof key !== 'function'
  )
    throw new TypeError('需要本机回环地址和取密钥函数。');
  const server = new URL(origin);
  async function request(op, query) {
    const path = base + op,
      url = new URL(path, server);
    url.search = new URLSearchParams(query);
    const traceId = randomUUID();
    let response;
    try {
      const secret = await key();
      if (typeof secret !== 'string' || !/^[!-~]{32,256}$/.test(secret)) throw failure();
      response = await fetch(url, {
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        headers: { 'X-API-Key': secret, 'Trace-ID': traceId },
      });
    } catch {
      throw failure(0, 'UNAVAILABLE');
    }
    if (
      response.headers.get('trace-id') !== traceId ||
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
    ) {
      await response.body?.cancel().catch(() => {});
      throw failure();
    }
    const body = await response.json().catch(() => {
      throw failure();
    });
    if (response.status !== 200) {
      const ref = openapi.paths[path].get.responses[response.status]?.$ref;
      if (
        !ref ||
        !shape(body, Failure.required) ||
        body.traceId !== traceId ||
        body.error !== ref.split('/').pop()
      )
        throw failure();
      throw failure(response.status, body.error);
    }
    const meta = body?.meta;
    if (
      !shape(meta, Meta.required) ||
      meta.traceId !== traceId ||
      meta.contract !== version ||
      typeof meta.revision !== 'string' ||
      !/^[0-9a-f]{64}$/.test(meta.revision) ||
      !Meta.properties.mode.enum.includes(meta.mode) ||
      !utc(meta.asOf)
    )
      throw failure();
    return body;
  }

  async function read(op, query) {
    const past = op === 'history';
    requireInput(
      shape(query, past ? [...fields, 'at'] : fields) &&
        fields.every((k) => symbol(query[k])) &&
        (!past || utc(query.at))
    );
    const params = { ...query };
    const body = await request(op, params);
    if (
      !shape(body, ['meta', 'item']) ||
      !consistent(body.item) ||
      fields.some((k) => params[k] !== body.item[k]) ||
      (past && body.item.at > params.at)
    )
      throw failure();
    return body;
  }

  function index(value) {
    if (typeof value === 'string' && /^(0|[1-9][0-9]{0,15})$/.test(value)) value = Number(value);
    requireInput(quantity(value));
    return value;
  }

  async function changes(query) {
    requireInput(shape(query, ['ledger', 'after']) || shape(query, ['ledger', 'after', 'limit']));
    const { ledger } = query,
      after = index(query.after),
      limit = index(query.limit === undefined ? 30 : query.limit);
    requireInput(symbol(ledger) && limit > 0 && limit <= 100);
    const page = await request('changes', { ledger, after, limit });
    if (
      !shape(page, ['meta', 'changes', 'next', 'more']) ||
      !Array.isArray(page.changes) ||
      page.changes.length > limit ||
      typeof page.more !== 'boolean' ||
      (page.more && !page.changes.length)
    )
      throw failure();
    const events = new Set();
    let previous = after;
    for (const row of page.changes) {
      if (!consistent(row) || row.ledger !== ledger || row.position <= previous || events.has(row.eventId))
        throw failure();
      previous = row.position;
      events.add(row.eventId);
    }
    if (previous !== page.next) throw failure();
    return page;
  }

  async function sync({ ledger, after = 0, limit = 30, receive } = {}) {
    requireInput(typeof receive === 'function');
    after = index(after);
    let count = 0;
    const events = new Set();
    try {
      for (;;) {
        const page = await changes({ ledger, after, limit });
        if (page.meta.mode === 'snapshot') return { mode: 'snapshot', after, count };
        for (const row of page.changes) {
          const { position, eventId } = row;
          if (events.has(eventId)) throw failure();
          // Pass an independent row. A consumer can mutate its copy but not its checkpoint.
          try {
            if ((await receive(row)) === false) throw failure();
          } catch {
            throw failure(0, 'DELIVERY_FAILED');
          }
          events.add(eventId);
          after = position;
          count++;
        }
        if (!page.more) return { mode: 'current', after, count };
      }
    } catch (error) {
      throw Object.assign(error, { after, count });
    }
  }

  return { line: (query) => read('line', query), history: (query) => read('history', query), changes, sync };
}
