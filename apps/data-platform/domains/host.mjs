// Single-scope loopback host. Domain handlers only receive a bounded reader and validated query.
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { createJournal } from '../gateway.mjs';
import { createReadGateway, createAccess } from '../inventory/api.mjs';
import { reconcile } from '../inventory/reconcile.mjs';
import { symbol, check } from '../projections/cdm.mjs';
import { hash } from '../projections/journal.mjs';
import { openStream } from './stream.mjs';

export async function serveDomain({
  root,
  scope,
  contract,
  create,
  lookup,
  summary,
  capacity,
  expectedHead,
  maxAgeMs,
}) {
  const { openapi: document, version } = contract;
  const paths = new Map(Object.entries(document.paths).map(([path, { get }]) => [get.operationId, path]));
  const category = hash([version, [...paths.values()], scope]);
  check(Object.values(scope).every(symbol), 'SCOPE');
  const epoch = () => category;
  const stream = openStream({ root, scope: category, create, capacity, expectedHead, maxAgeMs });
  const api = createJournal(join(root, 'api')),
    ops = createJournal(join(root, 'operations'));
  const access = createAccess(),
    grants = new Map();
  const read = () => {
    const view = stream.read();
    return view && { ...view, epoch };
  };
  function respond(view, grant, op, q, traceId, _sign, fail) {
    for (const [k, v] of Object.entries(scope)) {
      if (!symbol(q[k])) fail(400);
      if (q[k] !== v || !grant.allows({ category })) fail(404);
    }
    const { revision, position, mode, asOf } = view;
    if (q.minPosition !== undefined) {
      if (!/^(0|[1-9][0-9]*)$/.test(q.minPosition) || !Number.isSafeInteger(Number(q.minPosition))) fail(400);
      if (Number(q.minPosition) > position) fail(409);
    }
    const data = lookup(view, op, q, fail);
    return { meta: { traceId, contract: version, revision, position, mode, asOf }, ...data };
  }
  const server = createReadGateway({ read, access, audit: api.audit }, { document, respond });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  let closed = false;
  function connect({ app, key = randomBytes(32).toString('hex'), limit }) {
    check(!closed, 'CLOSED');
    const grant = access.grant({ app, key, categories: [category], limit }, { epoch });
    grants.set(app, grant);
    const stop = () => {
      if (grants.get(app) === grant) {
        access.revoke(app);
        grants.delete(app);
      }
    };
    async function query(op, params) {
      const path = paths.get(op),
        trace = randomUUID();
      check(path && !closed, 'OPERATION');
      const response = await fetch(origin + path + '?' + new URLSearchParams(params), {
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: { 'X-API-Key': key, 'Trace-ID': trace },
      });
      const body = await response.json();
      check(
        response.headers.get('trace-id') === trace && (body.meta?.traceId ?? body.traceId) === trace,
        'TRACE'
      );
      if (!response.ok) throw Object.assign(new Error(body.error), { status: response.status });
      check(
        body.meta.contract === version &&
          ['snapshot', 'current'].includes(body.meta.mode) &&
          body.meta.position >= Number(params.minPosition ?? 0),
        'CONTRACT'
      );
      return body;
    }
    return { query, stop };
  }
  function commit(input) {
    check(!closed, 'CLOSED');
    try {
      const result = stream.commit(input);
      ops.audit({ kind: 'commit', ...result, alert: result.pending ? 'GAP' : null });
      return result;
    } catch (error) {
      stream.heartbeat(false);
      ops.audit({
        kind: 'reject',
        position: stream.state().position,
        traceId: randomUUID(),
        reason: error.code ?? 'INVALID',
      });
      throw error;
    }
  }
  function compare(control) {
    const view = read();
    let result;
    try {
      check(view?.mode === 'current' && control.position === view.position, 'WATERMARK');
      const { rows, totals } = control;
      result = reconcile({ rows, totals }, summary(view));
    } catch (error) {
      result = { pass: false, status: 'inconclusive', reason: error.code ?? 'SCOPE' };
    }
    ops.audit({ kind: 'check', position: view?.position, ...result });
    return result;
  }
  async function close() {
    if (closed) return;
    closed = true;
    for (const app of grants.keys()) access.revoke(app);
    grants.clear();
    const done = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await done;
  }
  return {
    origin,
    connect,
    commit,
    close,
    check: compare,
    replay: stream.replay,
    hasBatch: stream.hasBatch,
    heartbeat: (ok) => {
      stream.heartbeat(ok);
      ops.audit({ kind: 'heartbeat', online: !!ok });
    },
    state: () => ({
      ...stream.state(),
      apiHead: api.head(),
      apiFile: api.file,
      opsHead: ops.head(),
      opsFile: ops.file,
    }),
  };
}
