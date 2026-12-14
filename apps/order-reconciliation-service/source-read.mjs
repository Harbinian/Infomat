import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import schema from './source-read.schema.json' with { type: 'json' };
import validate from './source-read.validator.cjs';

export const sourcePath = '/api/integration/v1/read';
const version = schema.properties.version.const;
const noStore = { 'cache-control': 'no-store' };
const deny = (status) =>
  Response.json({ ok: false, error: 'SOURCE_READ_REJECTED' }, { status, headers: noStore });
const tokenPattern = /^[a-zA-Z0-9._~+/=-]{20,4096}$/;

function valid(request) {
  if (!validate.request(request)) return false;
  const { operation, params } = request;
  if (operation === 'orders.work') return params.pageSize === 50 || params.offset === 0;
  if (operation === 'orders.readiness') {
    return (
      new Set(params.codes).size === params.codes.length &&
      params.codes.every((code) => code.length <= 120 && code.trim() === code)
    );
  }
  return true;
}

async function bodyOf(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request.body) {
    length += chunk.byteLength;
    if (length > 2 * 1024 * 1024) throw new Error('SOURCE_REQUEST_TOO_LARGE');
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

// Mount on the owner of the read-only connectors. Never expose an arbitrary query or a path.
export function createSourceHandler({ authorize, readers }) {
  if (typeof authorize !== 'function' || !readers) throw new Error('SOURCE_ACCESS_REQUIRED');
  return async (request) => {
    const url = new URL(request.url);
    if (url.pathname !== sourcePath || url.search) return deny(404);
    if (request.method !== 'POST') return deny(405);
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return deny(415);
    const auth = request.headers.get('authorization') || '';
    if (!auth.startsWith('Bearer ') || !tokenPattern.test(auth.slice(7))) return deny(403);
    let input;
    try {
      input = await bodyOf(request);
    } catch {
      return deny(400);
    }
    if (!valid(input)) return deny(400);
    const { requestId, operation, params } = input;
    try {
      if (!Object.hasOwn(readers, operation) || (await authorize(auth.slice(7), operation)) !== true)
        return deny(403);
    } catch {
      return deny(403);
    }
    try {
      request.signal.throwIfAborted();
      const result = await readers[operation](params, request.signal);
      const response = result instanceof Response ? result : Response.json(result);
      response.headers.set('x-source-request-id', requestId);
      response.headers.set('x-source-operation', operation);
      response.headers.set('x-source-version', version);
      response.headers.set('cache-control', 'no-store');
      return response;
    } catch (error) {
      if (error.message === 'READINESS_SOURCE_CHANGED') return deny(409);
      if (error.code === 'ETIMEOUT' || error.name === 'TimeoutError') return deny(504);
      return deny(503);
    }
  };
}

// Only a trusted local caller or a local reverse proxy can reach the optional Node adapter.
export function createSourceRoute({ readers, grants }) {
  const digest = (input) => createHash('sha256').update(input).digest();
  const credentials = new Map();
  for (const [token, operations] of grants) {
    if (typeof token !== 'string' || !tokenPattern.test(token) || credentials.has(token)) {
      throw new Error('SOURCE_ACCESS_REQUIRED');
    }
    credentials.set(token, operations);
  }
  const handle = createSourceHandler({
    readers,
    authorize: (token, operation) => {
      for (const [expected, operations] of credentials) {
        if (timingSafeEqual(digest(token), digest(expected))) return operations.includes(operation);
      }
      return false;
    },
  });
  let active = 0;
  return async (req, res) => {
    const remote = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    const stop = (status) => {
      req.resume();
      res.writeHead(status, noStore);
      res.end();
    };
    if (!['127.0.0.1', '::1'].includes(remote) || req.headers.origin || req.headers['sec-fetch-site'])
      return stop(403);
    if (req.method !== 'POST') return stop(405);
    if (active >= 3) return stop(429);
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    active++;
    try {
      const request = new Request('http://127.0.0.1' + req.url, {
        method: req.method,
        headers: req.headers,
        body: Readable.toWeb(req),
        duplex: 'half',
        signal: controller.signal,
      });
      const response = await handle(request);
      if (!request.bodyUsed) await request.body.cancel();
      res.writeHead(response.status, Object.fromEntries(response.headers));
      await pipeline(Readable.fromWeb(response.body), res);
    } catch {
      if (!res.headersSent && !res.destroyed) stop(503);
      else res.destroy();
    } finally {
      active--;
    }
  };
}

// Private per-operation capabilities keep the same schema and checks without a listener.
export function createEmbeddedSource(readers) {
  const capabilities = new Map(Object.keys(readers).map((operation) => [operation, randomUUID()]));
  const serve = createSourceHandler({
    readers,
    authorize: (token, operation) => capabilities.get(operation) === token,
  });
  return createSourceClient({
    origin: 'https://embedded.invalid',
    tokenFor: (operation) => capabilities.get(operation),
    fetchImpl: (url, init) => serve(new Request(url, init)),
  });
}

export function createSourceClient({ origin, tokenFor, fetchImpl = fetch }) {
  let target;
  try {
    target = new URL(origin);
  } catch {
    throw new Error('SOURCE_ORIGIN_INVALID');
  }
  const insecure =
    target.protocol !== 'https:' && !(target.protocol === 'http:' && target.hostname === '127.0.0.1');
  if (
    insecure ||
    target.username ||
    target.password ||
    target.pathname !== '/' ||
    target.search ||
    target.hash
  ) {
    throw new Error('SOURCE_ORIGIN_INVALID');
  }
  return async (operation, params, { timeout, signal } = {}) => {
    const input = { version, requestId: randomUUID(), operation, params };
    const token = tokenFor(operation);
    if (typeof token !== 'string' || !tokenPattern.test(token)) throw new Error('SOURCE_ACCESS_REQUIRED');
    if (!valid(input)) throw new Error('SOURCE_REQUEST_INVALID');
    const deadline = AbortSignal.timeout(timeout ?? 20000);
    const response = await fetchImpl(new URL(sourcePath, target), {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify(input),
    });
    const format = operation === 'orders.snapshot' ? 'application/x-ndjson' : 'application/json';
    if (
      response.status !== 200 ||
      response.headers.get('content-type')?.split(';')[0] !== format ||
      response.headers.get('x-source-request-id') !== input.requestId ||
      response.headers.get('x-source-operation') !== operation ||
      response.headers.get('x-source-version') !== version
    ) {
      await response.body?.cancel();
      if (response.status === 409 && operation === 'orders.readiness')
        throw new Error('READINESS_SOURCE_CHANGED');
      if (response.status === 504) throw new DOMException('SOURCE_TIMEOUT', 'TimeoutError');
      throw new Error('SOURCE_READ_REJECTED');
    }
    return response;
  };
}
