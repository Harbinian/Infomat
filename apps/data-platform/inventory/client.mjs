// Service-side isolated consumer. No source, broker, database or browser dependencies.
import { createHash, randomUUID } from 'node:crypto';

const fields = ['code', 'name', 'category', 'specification', 'unit', 'status', 'version', 'updatedAt'];
const digest = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const trace = (value) =>
  typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
const text = (value, max = 255) =>
  typeof value === 'string' && value.trim().length > 0 && [...value].length <= max;
const time = (value) =>
  typeof value === 'string' &&
  value.length === 24 &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const state = (value) => value === 'enabled' || value === 'disabled';
const shape = (value, keys) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((k) => Object.hasOwn(value, k));
const validItem = (item) =>
  shape(item, fields) &&
  text(item.code, 128) &&
  text(item.name) &&
  text(item.category, 128) &&
  text(item.unit, 64) &&
  state(item.status) &&
  (item.specification === null || text(item.specification)) &&
  Number.isSafeInteger(item.version) &&
  item.version > 0 &&
  time(item.updatedAt);
const validMeta = (meta) =>
  shape(meta, ['traceId', 'contract', 'revision', 'mode', 'asOf']) &&
  trace(meta.traceId) &&
  meta.contract === '1.0.0' &&
  digest(meta.revision) &&
  ['current', 'snapshot'].includes(meta.mode) &&
  time(meta.asOf);
const invalid = () => ({ state: 'invalid', status: 0, error: 'INVALID_CONTRACT' });
const offline = () => ({ state: 'unavailable', status: 0, error: 'UNAVAILABLE' });
const stale = () => ({ state: 'stale', status: 409, error: 'STALE_CURSOR' });
const sameBatch = (a, b) => a.revision === b.revision && a.asOf === b.asOf && a.mode === b.mode;
const failure = new Map([
  [400, ['invalid', 'BAD_REQUEST']],
  [401, ['unauthorized', 'UNAUTHENTICATED']],
  [403, ['unauthorized', 'FORBIDDEN']],
  [404, ['not_found', 'NOT_FOUND']],
  [405, ['invalid', 'METHOD']],
  [409, ['stale', 'STALE_CURSOR']],
  [429, ['limited', 'RATE_LIMIT']],
  [503, ['unavailable', 'UNAVAILABLE']],
]);
const validLimit = (n) => Number.isInteger(n) && n >= 1 && n <= 100;
const validCursor = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{20,512}$/.test(value);
const validEvent = (e) =>
  shape(e, ['contract', 'traceId', 'eventId', 'kind', 'item']) &&
  e.contract === '1.0.0' &&
  trace(e.traceId) &&
  digest(e.eventId) &&
  validItem(e.item) &&
  ['created', 'changed', 'disabled'].includes(e.kind) &&
  (e.kind !== 'disabled' || e.item.status === 'disabled');
const identical = (left, right) => fields.every((k) => left[k] === right[k]);
function classify(previous, event) {
  const { item, kind } = event;
  if (!previous) return kind === 'created' ? 'applied' : 'reloaded';
  if (item.version < previous.version) return 'older';
  if (item.version === previous.version) return identical(item, previous) ? 'duplicate' : 'reloaded';
  const expected = previous.status === 'enabled' && item.status === 'disabled' ? 'disabled' : 'changed';
  return kind !== expected || item.version > previous.version + 1 ? 'reloaded' : 'applied';
}

export function createInventoryClient({ origin, key, limit = 30, timeoutMs = 5000 }) {
  if (
    typeof origin !== 'string' ||
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(origin) ||
    typeof key !== 'function' ||
    !validLimit(limit) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2147483647
  )
    throw new TypeError('需要本机回环地址、取密钥函数和有效超时。');
  const base = new URL(origin);
  const access = new AbortController();
  let store = new Map(),
    boundary = new Map(),
    watermark = null,
    fingerprint;
  const denied = () => ({ state: 'unauthorized', status: 403, error: 'FORBIDDEN' });
  function clear() {
    store.clear();
    boundary.clear();
    watermark = null;
  }
  function invalidate() {
    clear();
    fingerprint = undefined;
    access.abort();
  }
  async function get(route, query, check) {
    if (access.signal.aborted) return denied();
    try {
      const target = new URL('/api/inventory/v1/' + route, base);
      target.search = new URLSearchParams(query);
      const traceId = randomUUID();
      const signal = AbortSignal.any([access.signal, AbortSignal.timeout(timeoutMs)]);
      const aborted = new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      );
      const secret = await Promise.race([key(), aborted]);
      if (access.signal.aborted) return denied();
      if (typeof secret !== 'string' || !secret.trim()) {
        invalidate();
        return denied();
      }
      // Bind a replica to a single credential without retaining the plaintext.
      const identity = createHash('sha256').update(secret).digest('hex');
      fingerprint ??= identity;
      if (fingerprint !== identity) {
        invalidate();
        return denied();
      }
      const response = await fetch(target, {
        signal,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        headers: { 'X-API-Key': secret, 'Trace-ID': traceId },
      });
      const status = response.status;
      if (status === 401 || status === 403) {
        invalidate();
        return { state: 'unauthorized', status, error: failure.get(status)[1], traceId };
      }
      const body = await response.json();
      if (access.signal.aborted) return denied();
      if (response.headers.get('trace-id') !== traceId) return invalid();
      if (status !== 200) {
        const expected = failure.get(status);
        if (
          !expected ||
          !shape(body, ['traceId', 'error']) ||
          body.traceId !== traceId ||
          body.error !== expected[1]
        )
          return invalid();
        return { state: expected[0], status, error: expected[1], traceId };
      }
      if (!validMeta(body?.meta) || body.meta.traceId !== traceId || !check(body)) return invalid();
      return { state: body.meta.mode, status: 200, ...body };
    } catch {
      return access.signal.aborted ? denied() : offline();
    }
  }
  async function item(code) {
    if (!text(code, 128)) return invalid();
    const result = await get(
      'item',
      { code },
      (body) =>
        shape(body, ['meta', 'item']) &&
        validItem(body.item) &&
        body.item.code === code &&
        body.item.updatedAt <= body.meta.asOf
    );
    // Published codes are never removed in this contract. Loss of visibility requires a new grant.
    if (result.state === 'not_found' && store.has(code)) invalidate();
    return result;
  }
  async function page(route, options) {
    const delta = route === 'changes';
    const allowed = delta
      ? ['since', 'limit', 'cursor']
      : ['name', 'category', 'unit', 'status', 'limit', 'cursor'];
    const query = { limit, ...options };
    if (
      !options ||
      typeof options !== 'object' ||
      Array.isArray(options) ||
      !Object.keys(query).every((name) => allowed.includes(name)) ||
      !validLimit(query.limit) ||
      ('cursor' in query && !validCursor(query.cursor)) ||
      (delta && !time(query.since)) ||
      ('status' in query && !state(query.status)) ||
      ('name' in query && !text(query.name)) ||
      ('unit' in query && !text(query.unit, 64)) ||
      ('category' in query && !text(query.category, 128))
    )
      return invalid();
    return get(route, query, (body) => {
      if (
        !shape(body, ['meta', route, 'next']) ||
        !(body.next === null || validCursor(body.next)) ||
        !Array.isArray(body[route]) ||
        body[route].length > query.limit ||
        (body.next && !body[route].length)
      )
        return false;
      return body[route].every((row, i) =>
        delta
          ? validEvent(row) && row.item.updatedAt >= query.since && row.item.updatedAt <= body.meta.asOf
          : validItem(row) &&
            row.updatedAt <= body.meta.asOf &&
            (!i || body.items[i - 1].code < row.code) &&
            ['category', 'unit', 'status'].every((k) => !(k in query) || query[k] === row[k]) &&
            (!query.name || row.name.includes(query.name))
      );
    });
  }
  const items = (query = {}) => page('items', query);
  const changes = (query) => page('changes', query);
  async function readBatch(since) {
    const rows = [],
      cursors = new Set();
    let first, cursor;
    do {
      const q = cursor ? { cursor } : {};
      const response = since ? await changes({ ...q, since }) : await items(q);
      if (response.status !== 200) return response;
      first ??= response.meta;
      if (!sameBatch(first, response.meta)) return stale();
      if (since && first.mode === 'snapshot') return readBatch(null);
      if (since && first.asOf < since) return stale();
      if (!since && rows.length && response.items.length && rows.at(-1).code >= response.items[0].code)
        return invalid();
      rows.push(...(since ? response.changes : response.items));
      cursor = response.next;
      if (cursor && cursors.has(cursor)) return invalid();
      cursors.add(cursor);
    } while (cursor);
    return { state: first.mode, status: 200, meta: first, rows, delta: Boolean(since) };
  }
  async function merge(batch, next, seen) {
    for (const event of batch.rows) {
      const { item: row, eventId } = event;
      const prior = seen.get(eventId);
      if (prior) {
        if (prior.item.code !== row.code || prior.item.version !== row.version) return invalid();
        if (identical(prior.item, row) && prior.kind === event.kind) continue;
      }
      const previous = next.get(row.code);
      const action = prior ? 'reloaded' : classify(previous, event);
      if (action === 'reloaded') {
        const current = await item(row.code);
        if (current.status !== 200) return current;
        if (
          !sameBatch(current.meta, batch.meta) ||
          current.item.version < row.version ||
          (previous && current.item.version < previous.version)
        )
          return stale();
        next.set(row.code, current.item);
        if (!identical(current.item, row)) continue;
      } else if (action === 'applied') {
        next.set(row.code, row);
      }
      seen.set(eventId, event);
    }
  }
  async function synchronize() {
    // A staged collection is private until the final page of the same edition arrives.
    for (let attempt = 0; attempt < 2; attempt++) {
      const since = watermark;
      const batch = await readBatch(since);
      if (access.signal.aborted) return denied();
      if (batch.state === 'stale') continue;
      if (batch.status !== 200) return batch;
      const { state, status, meta, rows } = batch;
      const next = new Map(batch.delta ? store : []);
      const seen = new Map(batch.delta ? boundary : []);
      if (batch.delta) {
        const failed = await merge(batch, next, seen);
        if (access.signal.aborted) return denied();
        if (failed?.state === 'stale') continue;
        if (failed) return failed;
      } else {
        for (const row of rows) next.set(row.code, row);
      }
      if (state === 'current') {
        if ([...next.values()].some((row) => row.updatedAt > meta.asOf)) return stale();
        store = next;
        // since is inclusive. Keep IDs at the boundary and compare per-code versions for older deliveries.
        boundary = new Map([...seen].filter(([, e]) => e.item.updatedAt >= meta.asOf));
        watermark = meta.asOf;
      }
      const records = [...next.values()].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
      return { state, status, meta, items: structuredClone(records), watermark };
    }
    return stale();
  }
  async function deliver(event) {
    if (!validEvent(event)) return invalid();
    const row = event.item;
    // Even a duplicate may have been queued before access was revoked.
    const response = await item(row.code);
    if (access.signal.aborted) return denied();
    if (response.state === 'not_found') clear();
    if (response.state !== 'current') return response;
    const current = response.item;
    const previous = store.get(row.code);
    if (current.version < row.version || (previous && current.version < previous.version)) return stale();
    const known = boundary.get(event.eventId);
    if (known && (known.item.code !== row.code || known.item.version !== row.version)) return invalid();
    let action = classify(previous, event);
    if (current.version > row.version) action = 'older';
    else if (!identical(current, row)) action = 'reloaded';
    else boundary.set(event.eventId, event);
    store.set(row.code, structuredClone(current));
    return { ...response, action };
  }
  // Serialize commits from polling and local delivery. Stateless page reads stay independent.
  let queue = Promise.resolve();
  function serialize(work) {
    const result = queue.then(() => (access.signal.aborted ? denied() : work()));
    queue = result.then(
      () => {},
      () => {}
    );
    return result;
  }
  function consume(notification) {
    try {
      const event = structuredClone(notification);
      return serialize(() => deliver(event));
    } catch {
      return Promise.resolve(invalid());
    }
  }
  return { item, items, changes, sync: () => serialize(synchronize), consume, invalidate };
}
