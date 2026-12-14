import { randomUUID } from 'node:crypto';
import {
  authenticate,
  canRead,
  ChangeError,
  check,
  nonempty,
  uuid,
  validHash,
  verifyWebhook,
} from './security.mjs';
import { openRuntime } from './runtime.mjs';
import { schemaFor, scopedCatalog, visiblePayload } from './gateway.mjs';
import { createDelivery } from './delivery.mjs';
import { actionsFor, applicationFields } from './policy.mjs';
import { cloneable, draft, editable, movement, position, update } from './domain.mjs';
import { canSeeEvaluation, filterEvidence } from './evidence.mjs';

async function bytes(req, max = 262144) {
  const pieces = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    check(length <= max, 413, 'FILE_TOO_LARGE');
    pieces.push(chunk);
  }
  check(length > 0);
  return Buffer.concat(pieces);
}
function parse(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ChangeError(400, 'INVALID_JSON');
  }
  check(data && typeof data === 'object' && !Array.isArray(data));
  return data;
}
function page(params) {
  const { page = '1', size = '20' } = params;
  check(/^[1-9]\d{0,5}$/.test(page) && /^[1-9]\d{0,2}$/.test(size) && Number(size) <= 100);
  return { offset: (page - 1) * size, limit: Number(size) };
}
function publicTicket(t, actor, writable) {
  const { files: _files, delivery, applicant, ...rest } = t;
  if (!canSeeEvaluation(t, actor)) delete rest.rating;
  if (delivery?.reconciliation_issue && actor.roles.some((r) => ['IT', 'AUDITOR'].includes(r)))
    rest.reconciliation_issue = delivery.reconciliation_issue;
  const { id, department, line, name } = applicant;
  return {
    ...rest,
    applicant: { id, department, line, name },
    payload: visiblePayload(t),
    dead_letter: !!delivery?.dead_letter,
    can_edit: writable && editable(t, actor),
    can_clone: writable && !!cloneable(t, actor),
  };
}
// Read with the stricter of today's policy and the submission policy. Never rewrite history.
function protect(t, catalog) {
  const table = catalog?.tables.find((x) => x.id === t.payload.table);
  const field = table?.fields.find((x) => x.id === t.payload.field);
  return t.sensitive || !field || field.sensitive ? { ...t, sensitive: true } : t;
}
async function details(tx, t, actor, catalog, writable) {
  const ticket = publicTicket(protect(t, catalog), actor, writable);
  const events = await tx.events(t.id);
  const allowed = filterEvidence(t, actor, events);
  ticket.downloadable = writable ? [...allowed] : [];
  if (ticket.sensitive)
    for (const { detail } of events) {
      for (const image of [detail.before_snapshot, detail.after_snapshot]) {
        if (image) for (const key of Object.keys(image)) image[key] = '••••';
      }
      for (const p of [detail.payload, detail.request?.body]) if (p) p.before_value = p.after_value = '••••';
    }
  return { ticket, events, actions: writable ? actionsFor(t, actor) : [] };
}
function csv(items) {
  function cell(value) {
    let s = String(value ?? '');
    if (/^[\s]*[=+@-]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  }
  const rows = [
    [
      '申请编号',
      '表名',
      '字段',
      '原值',
      '拟更正值',
      '原因分类',
      '执行状态',
      '办理环节',
      '申请时间',
      '追踪编号',
    ],
  ];
  for (const t of items) {
    const p = visiblePayload(t);
    rows.push([
      t.id,
      p.table,
      p.field,
      p.before_value,
      p.after_value,
      p.reason,
      t.state,
      t.stage_label,
      t.created_at,
      t.trace_id,
    ]);
  }
  return '\uFEFF' + rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
async function list(store, actor, params, exporting, res, catalog, writable) {
  const { mine, ...query } = params;
  check(
    Object.keys(query).every((k) =>
      ['page', 'size', 'id', 'table', 'state', 'reason', 'from', 'to', 'trace_id'].includes(k)
    )
  );
  for (const key of ['from', 'to'])
    if (query[key] !== undefined) {
      query[key] = Date.parse(query[key]);
      check(Number.isSafeInteger(query[key]));
    }
  check(!(query.from > query.to));
  const limits = exporting ? { limit: 5000, offset: 0 } : page(query);
  const actionable = mine === '1' ? (t) => actionsFor(t, actor).length > 0 : undefined;
  const result = await store.search(actor, query, { ...limits, actionable });
  const items = result.items.map((t) => protect(t, catalog)),
    total = result.total;
  if (!exporting) return { items: items.map((t) => publicTicket(t, actor, writable)), total };
  check(total <= limits.limit, 422, 'EXPORT_LIMIT');
  res.setHeader('Content-Disposition', 'attachment; filename="changes.csv"');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  return Buffer.from(csv(items));
}

export function createControl({
  store,
  gateway,
  identitySecret,
  webhookSecret,
  principal,
  expectedOrigin,
  mode = 'active',
  clock = Date.now,
  worker = {},
}) {
  check(
    (principal ? [webhookSecret] : [identitySecret, webhookSecret]).every(
      (s) => nonempty(s, 4096) && s.length >= 32
    ) && identitySecret !== webhookSecret,
    500,
    'INVALID_KEYS'
  );
  const identify = principal?.identify ?? ((headers, now) => authenticate(headers, identitySecret, now));
  const writable = mode === 'active';
  const delivery = createDelivery({ store, gateway, clock, ...worker, reconcileOnly: !writable });
  async function route(req, res, url) {
    const path = url.pathname.slice('/api/changes'.length);
    const post = req.method === 'POST',
      mime = req.headers['content-type']?.split(';')[0];
    check(post || req.method === 'GET', 405, 'METHOD_NOT_ALLOWED');
    if (post && path === '/webhook') {
      check(mode !== 'preview', 503, 'CHANGE_READ_ONLY');
      check(mime === 'application/json', 415, 'INVALID_CONTENT');
      const raw = await bytes(req, 16384);
      verifyWebhook(req.headers, raw, webhookSecret, clock());
      const receipt = parse(raw);
      check(receipt.trace_id === req.headers['x-trace-id'], 409, 'INVALID_RECEIPT');
      await delivery.callback(receipt);
      return { accepted: true };
    }
    const current = () => identify(req.headers, clock());
    const { client_ip, ...actor } = await current();
    if (expectedOrigin && (post || req.headers.origin))
      check(req.headers.origin === expectedOrigin, 403, 'FORBIDDEN');
    check(
      !req.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(req.headers['sec-fetch-site']),
      403,
      'FORBIDDEN'
    );
    const trace = req.headers['x-trace-id'] ?? randomUUID();
    check(uuid(trace));
    res.setHeader('X-Trace-Id', trace);
    if (post) {
      check(writable, 503, 'CHANGE_READ_ONLY');
      check(!expectedOrigin || client_ip, 403, 'CLIENT_IP_REQUIRED');
      check(req.headers['x-change-request'] === '1', 403, 'FORBIDDEN');
      if (path === '/files') {
        check(mime === 'application/octet-stream', 415, 'INVALID_CONTENT');
        check(
          actor.roles.some((r) => r !== 'AUDITOR'),
          403,
          'FORBIDDEN'
        );
        const file = await bytes(req, 5 * 1024 * 1024);
        await current();
        return { file_hash: await store.put(actor.id, file) };
      }
      check(mime === 'application/json', 415, 'INVALID_CONTENT');
    }
    const params = Object.fromEntries(url.searchParams);
    check(
      url.searchParams.size === Object.keys(params).length &&
        Object.values(params).every((s) => s.length <= 256)
    );
    if (!post && (path === '/tickets' || path === '/export'))
      return list(
        store,
        actor,
        params,
        path === '/export',
        res,
        await gateway.catalog(trace).catch(() => null),
        writable
      );
    if (!post && ['/catalog', '/records', '/snapshot'].includes(path)) {
      const c = await gateway.catalog(trace);
      const applicant = actor.roles.includes('APPLICANT');
      if (path === '/catalog')
        return {
          ...scopedCatalog(c, actor),
          actor,
          applicationFields,
          mode,
          can_create: writable && applicant,
          ttl_ms: gateway.ttl,
        };
      check(applicant, 403, 'FORBIDDEN');
      const table = schemaFor(c, actor, params.table);
      if (path === '/snapshot') {
        check(nonempty(params.record_id, 256));
        return gateway.snapshot(actor, table, params.record_id, trace, c.version);
      }
      page(params);
      const { q = '', page: n = '1', size = '20' } = params;
      const result = await gateway.cached('records', { table: table.id, q, page: n, size }, trace);
      return {
        total: result.total,
        items: result.items.map(({ record_id, label }) => ({ record_id, label })),
      };
    }
    const match = path.match(
      /^\/tickets\/([\da-f-]+)(?:\/(submit|edit|clone|decide|files\/([a-f0-9]{64})))?$/
    );
    const [, id, operation, digest] = match || [];
    const creating = post && path === '/tickets';
    check(creating || (uuid(id) && post === !!(operation && !digest)), 404, 'NOT_FOUND');
    const body = post && parse(await bytes(req));
    const approving = operation === 'decide' && ['assess', 'approve'].includes(body.action);
    const catalog =
      creating || ['edit', 'submit'].includes(operation) || approving
        ? await gateway.catalog(trace, { force: approving })
        : await gateway.catalog(trace).catch(() => null);
    return store.transaction(async (tx) => {
      const t = creating ? undefined : await tx.get(id, post);
      // Reading the request, refreshing the catalog or waiting for a lock may outlive a grant.
      if (post || digest) await current();
      const ctx = { actor, trace, now: clock(), gateway, catalog, ip: client_ip ?? req.socket.remoteAddress };
      if (creating) return details(tx, await draft(tx, ctx, body), actor, catalog, writable);
      check(canRead(t, actor), 404, 'NOT_FOUND');
      if (digest) {
        check(writable, 503, 'CHANGE_READ_ONLY');
        check(
          validHash(digest) && filterEvidence(t, actor, await tx.events(t.id)).has(digest),
          404,
          'NOT_FOUND'
        );
        const file = await tx.object(t.files[digest], digest);
        await tx.append(t, [
          movement(t, position(t), actor.id, ctx.now, 'download', '查阅凭证', {
            file_hash: digest,
            client_ip: ctx.ip,
          }),
        ]);
        res.setHeader('Content-Disposition', 'attachment; filename="' + digest + '.bin"');
        res.setHeader('Content-Type', 'application/octet-stream');
        return file;
      }
      const result = post ? await update(tx, t, ctx, operation, body) : t;
      res.setHeader('X-Trace-Id', result.trace_id);
      return details(tx, result, actor, catalog, writable);
    });
  }
  let timer;
  return {
    delivery,
    async visible(headers) {
      try {
        await identify(headers, clock());
        return true;
      } catch {
        return false;
      }
    },
    async handle(req, res, url) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      try {
        const data = await route(req, res, url);
        res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data));
      } catch (error) {
        const known = error instanceof ChangeError;
        res.writeHead(known ? error.status : 503, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: known ? error.message : 'CHANGE_UNAVAILABLE' }));
      }
    },
    start() {
      if (mode === 'preview') return;
      timer ??= setInterval(
        () => delivery.tick().catch(() => console.error('CHANGE_WORKER_UNAVAILABLE')),
        1000
      );
      timer.unref();
    },
    async close() {
      clearInterval(timer);
      try {
        await delivery.drain();
      } finally {
        await store.close();
      }
    },
  };
}

export async function configuredControl(env) {
  if (env.CHANGE_ENABLED !== '1') return;
  const runtime = await openRuntime(env);
  try {
    return createControl(runtime);
  } catch (error) {
    await runtime.store.close();
    throw error;
  }
}
