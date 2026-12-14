import { createServer } from 'node:http';
import { randomBytes, randomUUID, createHmac } from 'node:crypto';
import { digest } from '../catalog.mjs';
import { isTrace, isTime, hash } from './store.mjs';
import { verifyLock } from './contracts/version.mjs';

const { openapi: api } = verifyLock();

const errors = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD',
  409: 'STALE_CURSOR',
  429: 'RATE_LIMIT',
  503: 'UNAVAILABLE',
};
const fail = (status) => {
  throw Object.assign(new Error(errors[status]), { status });
};
const invalid = () => fail(400);
const secret = () => randomBytes(32);
const fingerprint = (key, data) => createHmac('sha256', key).update(data).digest('hex');

export function createAccess() {
  const keys = new Map(),
    apps = new Map(),
    used = new Set();
  function revoke(app) {
    keys.delete(apps.get(app));
    apps.delete(app);
  }
  function grant({ app, key, categories, limit = 120 }, view) {
    if (
      typeof app !== 'string' ||
      !/^[a-z0-9_.-]{1,80}$/i.test(app) ||
      typeof key !== 'string' ||
      !/^[!-~]{32,256}$/.test(key) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      !view ||
      !Array.isArray(categories) ||
      !categories.length ||
      categories.some((c) => typeof c !== 'string' || !c.trim())
    )
      throw new Error('授权参数无效。');
    const id = digest(key);
    if (used.has(id)) throw new Error('每次发放必须使用独立的新密钥。');
    used.add(id);
    revoke(app);
    const record = {
      app,
      limit,
      grantId: randomUUID(),
      epochs: new Map(categories.map((c) => [c, view.epoch(c)])),
    };
    keys.set(id, record);
    apps.set(app, id);
    return record.grantId;
  }
  const identify = (key) => (typeof key === 'string' ? keys.get(digest(key))?.app : null);
  function authorize(app, view) {
    const r = keys.get(apps.get(app));
    if (!r) fail(401);
    if (!view) fail(503);
    for (const [category, epoch] of r.epochs) if (view.epoch(category) !== epoch) fail(403);
    return {
      app: r.app,
      id: r.grantId,
      limit: r.limit,
      allows: (item) => !!item && r.epochs.has(item.category),
    };
  }
  return { grant, revoke, identify, authorize };
}

function parameters(endpoint, params) {
  const result = {};
  const declared = endpoint.parameters.filter((p) => p.in === 'query');
  for (const [key, value] of params) {
    const spec = declared.find((p) => p.name === key);
    if (!spec || Object.hasOwn(result, key) || !value.trim() || /[\u0000-\u001f]/.test(value)) invalid();
    const { enum: values, pattern, maxLength } = spec.schema;
    if (
      (values && !values.includes(value)) ||
      (pattern && !new RegExp(pattern).test(value)) ||
      (maxLength && [...value].length > maxLength)
    )
      invalid();
    if (key === 'since' && !isTime(value)) invalid();
    if (key === 'limit' && (!/^[1-9]\d{0,2}$/.test(value) || Number(value) > 100)) invalid();
    result[key] = value;
  }
  if (declared.some((p) => p.required && !Object.hasOwn(result, p.name))) invalid();
  return result;
}

function answer(view, grant, op, params, traceId, sign) {
  const { revision, asOf, mode } = view;
  const meta = { traceId, contract: api.info.version, revision, asOf, mode };
  if (op === 'exact') {
    const item = view.get(params.code);
    if (!grant.allows(item)) fail(404);
    return { meta, item };
  }
  const { cursor, limit = '30', ...q } = params;
  const binding = hash([grant.id, revision, op, limit, Object.entries(q).sort()]);
  function token(index) {
    const offset = index.toString(36);
    return offset + '_' + sign(binding + ':' + offset);
  }
  const offset = cursor ? parseInt(cursor.split('_')[0], 36) : 0;
  if (cursor && (!Number.isSafeInteger(offset) || token(offset) !== cursor)) fail(409);
  const incremental = op === 'changes',
    source = incremental ? view.events : view.items;
  const data = [];
  let next = null;
  for (let i = offset; i < source.length; i++) {
    const item = incremental ? source[i].item : source[i];
    if (!grant.allows(item)) continue;
    if (incremental) {
      if (item.updatedAt < q.since || !grant.allows(view.get(item.code))) continue;
    } else if (
      (q.unit && item.unit !== q.unit) ||
      (q.category && item.category !== q.category) ||
      (q.status && item.status !== q.status) ||
      (q.name && !item.name.includes(q.name))
    )
      continue;
    if (data.length === Number(limit)) {
      next = token(i);
      break;
    }
    data.push(source[i]);
  }
  return { meta, [incremental ? 'changes' : 'items']: data, next };
}

// This adapter sees only a read projection. No source handle, issued keys or mutable writer is retained.
export function createSupply(options) {
  return createReadGateway(options, { document: api, respond: answer });
}

// Each domain binds a locked contract and a synchronous read against its own projection.
export function createReadGateway({ read, access, now = Date.now, audit }, { document, respond }) {
  const endpoints = new Map(Object.entries(document.paths).map(([path, value]) => [path, value.get]));
  if (typeof read !== 'function' || typeof audit !== 'function' || !access)
    throw new Error('缺少读模型、应用授权或审计。');
  const hmac = secret(),
    buckets = new Map();
  const sign = (s) => fingerprint(hmac, s);
  return createServer(async (req, res) => {
    const started = performance.now(),
      instant = now();
    const given = req.headers['trace-id'],
      traceId = isTrace(given) ? given : randomUUID();
    const entry = {
      traceId,
      at: new Date(instant).toISOString(),
      app: null,
      operation: 'unknown',
      method: req.method,
      inputDigest: sign(JSON.stringify([req.method, req.url])),
    };
    let status = 200,
      body,
      authorization;
    try {
      entry.app = access.identify(req.headers['x-api-key']) ?? null;
      const expected = '127.0.0.1:' + req.socket.localPort;
      if (
        req.headers.host !== expected ||
        req.headers.origin ||
        req.headers['sec-fetch-site'] === 'cross-site'
      )
        fail(403);
      if (req.method !== 'GET') fail(405);
      if (
        req.url.length > 8192 ||
        !/^\/(?!\/)/.test(req.url) ||
        req.url.includes('\\') ||
        req.url.includes('#') ||
        (given !== undefined && !isTrace(given))
      )
        invalid();
      const url = new URL(req.url, 'http://' + expected);
      const endpoint = endpoints.get(url.pathname);
      if (!entry.app) fail(401);
      if (!endpoint) fail(404);
      entry.operation = endpoint.operationId;
      const view = read();
      const grant = access.authorize(entry.app, view);
      authorization = grant.id;
      const minute = Math.floor(instant / 60000);
      let bucket = buckets.get(entry.app);
      if (!bucket || bucket.minute !== minute) buckets.set(entry.app, (bucket = { minute, calls: 0 }));
      if (++bucket.calls > grant.limit) fail(429);
      const params = parameters(endpoint, url.searchParams);
      body = respond(view, grant, entry.operation, params, traceId, sign, fail);
      entry.revision = view.revision;
      entry.mode = view.mode;
      entry.rows = body.items?.length ?? body.changes?.length ?? 1;
    } catch (error) {
      status = Object.hasOwn(errors, error.status) ? error.status : 503;
      body = { traceId, error: errors[status] };
    }
    let json = JSON.stringify(body);
    try {
      const pending = audit({
        ...entry,
        status,
        durationMs: performance.now() - started,
        bytes: Buffer.byteLength(json),
      });
      if (pending?.then) await pending;
      if (status === 200) {
        try {
          if (access.authorize(entry.app, read()).id !== authorization) fail(401);
        } catch (error) {
          status = [401, 403].includes(error.status) ? error.status : 503;
          json = JSON.stringify({ traceId, error: errors[status] });
          await audit({
            ...entry,
            correction: true,
            rows: 0,
            status,
            durationMs: performance.now() - started,
            bytes: Buffer.byteLength(json),
          });
        }
      }
    } catch {
      status = 503;
      json = JSON.stringify({ traceId, error: errors[status] });
    }
    res.writeHead(status, {
      'Trace-ID': traceId,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    res.end(json);
  });
}
