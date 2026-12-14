import { check, ChangeError, envelope, nonempty, permitted } from './security.mjs';

export const mask = (sensitive, value) => (sensitive ? '••••' : value);
export function visiblePayload(t) {
  const p = t.payload;
  return {
    ...p,
    before_value: mask(t.sensitive, p.before_value),
    after_value: mask(t.sensitive, p.after_value),
  };
}
const types = new Set(['integer', 'number', 'date', 'enum', 'reference']);
const unique = (rows, key, max = 128) =>
  Array.isArray(rows) &&
  rows.length &&
  rows.every((row) => nonempty(row?.[key], max)) &&
  new Set(rows.map((r) => r[key])).size === rows.length;
function assertSchema(c) {
  const choices = (rows, max) => unique(rows, 'value', max) && rows.every((x) => nonempty(x.label, 256));
  check(
    nonempty(c?.version, 256) &&
      choices(c.reasons, 64) &&
      unique(c.tables, 'id') &&
      c.tables.every(
        (t) =>
          nonempty(t.name, 256) &&
          nonempty(t.domain, 256) &&
          Array.isArray(t.owners) &&
          t.owners.length &&
          t.owners.every((x) => nonempty(x)) &&
          new Set(t.owners).size === t.owners.length &&
          unique(t.fields, 'id') &&
          t.fields.every(
            (f) =>
              types.has(f.data_type) &&
              nonempty(f.name, 256) &&
              [f.core, f.sensitive].every((x) => x === undefined || typeof x === 'boolean') &&
              (!['enum', 'reference'].includes(f.data_type) ||
                (nonempty(f.enum_ref) && choices(c.enums?.[f.enum_ref], 256)))
          )
      ),
    502,
    'INVALID_CATALOG'
  );
  try {
    for (const table of c.tables)
      for (const field of table.fields) {
        for (const value of [field.min, field.max]) if (value !== undefined) checkValue(c, field, value);
      }
  } catch {
    throw new ChangeError(502, 'INVALID_CATALOG');
  }
  return c;
}

export function checkValue(catalog, field, value) {
  const { data_type: type, min, max, enum_ref } = field;
  const valid = (x) =>
    type === 'integer'
      ? Number.isSafeInteger(x)
      : type === 'number'
        ? Number.isFinite(x)
        : type === 'date'
          ? typeof x === 'string' &&
            /^\d{4}-\d{2}-\d{2}$/.test(x) &&
            Number.isFinite(Date.parse(x)) &&
            new Date(x).toISOString().slice(0, 10) === x
          : typeof x === 'string' && catalog.enums[enum_ref].some((item) => item.value === x);
  check(
    valid(value) &&
      (min === undefined || (valid(min) && value >= min)) &&
      (max === undefined || (valid(max) && value <= max)),
    422,
    'INVALID_VALUE'
  );
}
export function schemaFor(catalog, actor, id) {
  const table = catalog.tables.find((t) => t.id === id);
  check(table && permitted(actor, id), 403, 'TABLE_FORBIDDEN');
  return table;
}
export function scopedCatalog(catalog, actor) {
  const tables = catalog.tables.filter((t) => permitted(actor, t.id));
  const refs = new Set(tables.flatMap((t) => t.fields.map((f) => f.enum_ref).filter(Boolean)));
  return {
    version: catalog.version,
    tables,
    reasons: catalog.reasons,
    enums: Object.fromEntries([...refs].map((ref) => [ref, catalog.enums[ref]])),
  };
}

export function createGateway({
  origin,
  token,
  key,
  ttl = 30000,
  timeout = 5000,
  clock = Date.now,
  transport = fetch,
  requireTrace = false,
}) {
  const url = new URL(origin);
  check(
    url.origin === origin &&
      (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')) &&
      nonempty(token, 4096),
    500,
    'INVALID_DAAS_CONFIG'
  );
  const { seal, open } = envelope(key);
  const cache = new Map();
  let current,
    expires = 0,
    loading,
    etag;
  // Open circuits independently: an unhealthy command endpoint must not prevent reconciliation.
  const circuits = new Map();
  async function request(path, trace, command, extra = {}) {
    const route = command ? 'command' : path.startsWith('commands/') ? 'receipt' : 'read';
    const circuit = circuits.get(route) ?? { failures: 0, until: 0 };
    circuits.set(route, circuit);
    check(clock() >= circuit.until, 503, 'CIRCUIT_OPEN');
    if (circuit.until) circuit.until = Infinity;
    let failed = true;
    try {
      const result = await exchange(path, trace, command, extra);
      failed = result.code >= 500 || result.code === 429;
      return result;
    } finally {
      if (!failed) {
        circuit.failures = 0;
        circuit.until = 0;
      } else if (++circuit.failures >= 3) circuit.until = clock() + 10000;
    }
  }
  async function exchange(path, trace, command, extra) {
    const headers = { Authorization: 'Bearer ' + token, 'X-Trace-Id': trace, ...extra };
    const body = command && JSON.stringify(command);
    if (command)
      Object.assign(headers, {
        'Content-Type': 'application/json',
        'Idempotency-Key': command.idempotency_key,
      });
    const result = await transport(origin + '/v1/' + path, {
      method: command ? 'POST' : 'GET',
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
    const chunks = [];
    let size = 0;
    if (result.body)
      for await (const chunk of result.body) {
        size += chunk.length;
        check(size <= 4 * 1024 * 1024, 502, 'INVALID_RESPONSE');
        chunks.push(chunk);
      }
    if (requireTrace) check(result.headers.get('x-trace-id') === trace, 502, 'TRACE_MISMATCH');
    return {
      code: result.status,
      etag: result.headers.get('etag'),
      data: size ? JSON.parse(Buffer.concat(chunks)) : null,
    };
  }
  async function read(path, trace, headers) {
    try {
      const result = await request(path, trace, undefined, headers);
      if (result.code === 404) throw new ChangeError(404, 'NOT_FOUND');
      check([200, 304].includes(result.code), 502, 'DAAS_UNAVAILABLE');
      return result;
    } catch (error) {
      if (error instanceof ChangeError) throw error;
      throw new ChangeError(502, 'DAAS_UNAVAILABLE');
    }
  }
  async function refresh(trace) {
    const result = await read('catalog', trace, etag ? { 'If-None-Match': etag } : {});
    if (result.code === 200) {
      current = assertSchema(result.data);
      etag = result.etag;
      cache.clear();
    } else check(current && etag, 502, 'INVALID_CATALOG');
    expires = clock() + ttl;
    return current;
  }
  async function catalog(trace, { force = false } = {}) {
    if (!force && clock() < expires) return current;
    loading ??= refresh(trace).finally(() => {
      loading = undefined;
    });
    return loading;
  }
  async function cached(path, query, trace) {
    const route = path + '?' + new URLSearchParams(query);
    const hit = cache.get(route);
    if (hit && hit.until > clock()) return hit.value;
    const { data } = await read(route, trace);
    if (cache.size >= 500) cache.delete(cache.keys().next().value);
    cache.set(route, { value: data, until: clock() + Math.min(ttl, 5000) });
    return data;
  }
  async function snapshot(actor, table, record_id, trace, version) {
    const s = await cached('snapshot', { table: table.id, record_id }, trace);
    check(s?.record_id === record_id && nonempty(s.row_version, 256) && s.values, 502, 'INVALID_SNAPSHOT');
    const values = Object.create(null),
      visible = Object.create(null);
    for (const f of table.fields) {
      if (!Object.hasOwn(s.values, f.id)) continue;
      const v = s.values[f.id];
      check(v === null || Number.isFinite(v) || typeof v === 'string', 502, 'INVALID_SNAPSHOT');
      values[f.id] = v;
      visible[f.id] = mask(f.sensitive, v);
    }
    const content = {
      table: table.id,
      record_id,
      row_version: s.row_version,
      version,
      values,
      expires: clock() + 900000,
    };
    const snapshot_token = seal('snapshot/' + actor.id, Buffer.from(JSON.stringify(content))).toString(
      'base64url'
    );
    return { record_id, row_version: s.row_version, values: visible, snapshot_token };
  }
  function original(actor, body, version) {
    let data;
    try {
      data = JSON.parse(open('snapshot/' + actor.id, Buffer.from(body.snapshot_token, 'base64url')));
    } catch {
      throw new ChangeError(422, 'INVALID_SNAPSHOT');
    }
    check(
      data.expires > clock() &&
        data.table === body.table &&
        data.record_id === body.record_id &&
        data.version === version &&
        Object.hasOwn(data.values, body.field),
      409,
      'STALE_SNAPSHOT'
    );
    return { row_version: data.row_version, before_value: data.values[body.field] };
  }
  async function inspect(trace) {
    const first = await catalog(trace, { force: true });
    check(etag && etag.length <= 512, 502, 'MISSING_CATALOG_ETAG');
    const next = await catalog(trace, { force: true });
    check(next === first, 502, 'CATALOG_NOT_STABLE');
    return first;
  }
  return { catalog, inspect, ttl, cached, snapshot, original, request, invalidate: () => cache.clear() };
}
