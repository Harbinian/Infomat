// BFF-only loopback contract for isolated exercises. No external database adapters.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { sampleCatalog, sampleRecords } from './fixtures.mjs';
import { identifier, openStore, RequestError } from './store.mjs';

const hash = (value) => createHash('sha256').update(value).digest();
const invalid = () => {
  throw new RequestError(400, 'INVALID_REQUEST');
};

function query(params, keys) {
  for (const [key, value] of params) {
    if (!keys.includes(key) || params.getAll(key).length !== 1 || value.length > 256 || value.includes('\0'))
      invalid();
  }
  return Object.fromEntries(params);
}

function positive(value, max) {
  if (!/^[1-9]\d{0,8}$/.test(value) || Number(value) > max) invalid();
  return Number(value);
}

async function readCommand(request) {
  const mime = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (mime !== 'application/json') throw new RequestError(415, 'JSON_REQUIRED');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 65536) throw new RequestError(413, 'COMMAND_TOO_LARGE');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    invalid();
  }
}

function callbackTarget(webhookUrl, secret) {
  if (!webhookUrl) return null;
  const url = new URL(webhookUrl);
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    !(typeof secret === 'string' || Buffer.isBuffer(secret)) ||
    !secret.length
  )
    throw new Error('INVALID_LOCAL_WEBHOOK');
  return url;
}

async function notify(url, secret, receipt, shutdown, clock) {
  const body = JSON.stringify(receipt);
  for (const backoff of [0, 100, 200, 400]) {
    if (backoff) await delay(backoff, undefined, { signal: shutdown }).catch(() => {});
    if (shutdown.aborted) return;
    const timestamp = String(clock());
    const signature = createHmac('sha256', secret)
      .update(timestamp + '.' + body)
      .digest('hex');
    try {
      const result = await fetch(url, {
        method: 'POST',
        body,
        redirect: 'error',
        signal: AbortSignal.any([shutdown, AbortSignal.timeout(2000)]),
        headers: {
          'Content-Type': 'application/json',
          'X-Trace-Id': receipt.trace_id,
          'X-Change-Timestamp': timestamp,
          'X-Change-Signature': signature,
        },
      });
      await result.body?.cancel();
      if (result.ok) return;
    } catch {
      // The committed receipt remains available by key, even if every callback fails.
    }
  }
}

export function createCorrectionServer({
  database = ':memory:',
  token,
  webhookUrl,
  webhookSecret,
  catalog = sampleCatalog(),
  records = sampleRecords(),
  clock = Date.now,
} = {}) {
  if (typeof token !== 'string' || !/^\S+$/.test(token)) throw new Error('MISSING_SERVICE_TOKEN');
  const expected = hash('Bearer ' + token);
  const callback = callbackTarget(webhookUrl, webhookSecret);
  const shutdown = new AbortController();
  const store = openStore(database, catalog, records, clock);
  const server = createServer({ requestTimeout: 10000 }, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    const send = (status, body) => {
      response.writeHead(status);
      response.end(JSON.stringify(body));
    };
    try {
      const host = '127.0.0.1:' + request.socket.localPort;
      if (
        request.headers.host !== host ||
        request.socket.remoteAddress !== '127.0.0.1' ||
        request.headers.origin ||
        request.headers['sec-fetch-site']
      )
        throw new RequestError(403, 'LOCAL_BFF_ONLY');
      if (!timingSafeEqual(hash(request.headers.authorization || ''), expected))
        throw new RequestError(401, 'UNAUTHORIZED');
      const trace = request.headers['x-trace-id'];
      if (
        !identifier(trace) ||
        !/^\/(?!\/)/.test(request.url) ||
        request.url.length > 4096 ||
        request.url.includes('\\')
      )
        invalid();
      response.setHeader('X-Trace-Id', trace);
      const { pathname, searchParams } = new URL(request.url, 'http://' + host);
      const verb = pathname === '/v1/commands' ? 'POST' : 'GET';
      if (request.method !== verb) {
        response.setHeader('Allow', verb);
        throw new RequestError(405, 'METHOD_NOT_ALLOWED');
      }
      if (pathname === '/v1/records') {
        const {
          table,
          q = '',
          page = '1',
          size = '20',
        } = query(searchParams, ['table', 'q', 'page', 'size']);
        if (!table) invalid();
        return send(200, store.search(table, q.trim(), positive(page, 1000000), positive(size, 100)));
      }
      if (pathname === '/v1/snapshot') {
        const { table, record_id } = query(searchParams, ['table', 'record_id']);
        if (!table || !record_id) invalid();
        return send(200, store.snapshot(table, record_id));
      }
      if (searchParams.size) invalid();
      if (pathname === '/v1/catalog') {
        const tag = '"' + hash(JSON.stringify(catalog)).toString('hex') + '"';
        response.setHeader('ETag', tag);
        if (request.headers['if-none-match'] === tag) return send(304);
        return send(200, catalog);
      }
      if (pathname === '/v1/commands') {
        const key = request.headers['idempotency-key'];
        const receipt = store.execute(await readCommand(request), key, trace);
        if (receipt.status === 'FAILED_CONFLICT') return send(409, receipt);
        if (receipt.status === 'FAILED_SYSTEM') return send(200, receipt);
        if (callback)
          response.once('finish', () => {
            void notify(callback, webhookSecret, receipt, shutdown.signal, clock);
          });
        return send(202, { status: 'EXECUTING', idempotency_key: key });
      }
      if (pathname.startsWith('/v1/commands/')) {
        let key;
        try {
          key = decodeURIComponent(pathname.slice('/v1/commands/'.length));
        } catch {
          invalid();
        }
        if (!identifier(key)) invalid();
        return send(200, store.receipt(key));
      }
      throw new RequestError(404, 'UNKNOWN_ENDPOINT');
    } catch (error) {
      if (error instanceof RequestError) return send(error.status, { error: error.message });
      send(503, { error: 'DATA_PLANE_UNAVAILABLE' });
    }
  });
  server.once('close', () => {
    shutdown.abort();
    store.close();
  });
  return server;
}
