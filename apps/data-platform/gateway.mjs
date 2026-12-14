// The gateway receives an immutable ADS release, never a SQL connection or ingestion adapter.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, HubError, isDigest } from './catalog.mjs';

const fail = (status, message) => {
  throw new HubError(message, status);
};
const deny = () => fail(403, '无权使用该数据范围。');
const invalid = () => fail(400, '请核对参数或列名。');
const actorName = (value) => typeof value === 'string' && /^[\p{L}\p{N}_.:-]{1,100}$/u.test(value);
const hash = (object) => digest(JSON.stringify(object));

export function createJournal(directory) {
  mkdirSync(directory, { recursive: true });
  const session = randomUUID();
  const file = join(directory, session + '.ndjson');
  let last = null;
  const audit = (event) => {
    const record = { session, previous: last, event };
    const checksum = hash(record);
    appendFileSync(file, JSON.stringify({ ...record, checksum }) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
      flush: true,
    });
    last = checksum;
  };
  return { file, audit, head: () => last };
}

export function verifyJournal(file, expectedHead) {
  let previous = null;
  const records = [];
  for (const line of readFileSync(file, 'utf8').trimEnd().split('\n')) {
    const { checksum, ...record } = JSON.parse(line);
    if (record.previous !== previous || hash(record) !== checksum)
      throw new HubError('审计记录顺序或内容已变化。');
    records.push(record.event);
    previous = checksum;
  }
  if (expectedHead !== undefined && expectedHead !== previous) throw new HubError('审计尾部摘要不符。');
  return records;
}

function integer(value, fallback, max) {
  if (value === null) return fallback;
  if (!/^\d{1,9}$/.test(value) || Number(value) > max) invalid();
  return Number(value);
}
function accessFor(policy, view) {
  if (!Object.hasOwn(policy.views, view.id)) return [];
  const allow = policy.views[view.id];
  if (!Array.isArray(allow)) deny();
  return view.columns
    .filter((c) => allow.includes(c.name))
    .map((c) => ({
      name: c.name,
      type: c.type,
      fieldIds: c.fieldIds,
      masked:
        c.sensitive !== false &&
        !(Array.isArray(policy.clear) && policy.clear.includes(view.id + '.' + c.name)),
    }));
}

export function createGateway({ release, policies, authenticate, audit, now = () => Date.now() }) {
  const { revision, version, mode } = release;
  if (
    !isDigest(revision) ||
    !isDigest(version) ||
    typeof audit !== 'function' ||
    typeof authenticate !== 'function'
  )
    throw new HubError('缺少已核对的版本、身份验证或调用审计。');
  const views = new Map();
  for (const view of structuredClone(release.models.ads)) {
    if (views.has(view.id) || !actorName(view.id) || view.rows.some((r) => !actorName(r.ownerDepartment))) {
      throw new HubError('应用视图缺少有效的身份或部门范围。');
    }
    const partitions = new Map();
    for (const row of view.rows) {
      if (!partitions.has(row.ownerDepartment)) partitions.set(row.ownerDepartment, []);
      partitions.get(row.ownerDepartment).push(row);
    }
    views.set(view.id, { ...view, partitions });
  }
  const pages = new Map();
  const routes = new Map([
    ['/api/v1/views', 'views'],
    ['/api/v1/query', 'query'],
  ]);
  return createServer(async (req, res) => {
    const start = performance.now();
    const entry = {
      at: new Date(now()).toISOString(),
      requestId: randomUUID(),
      revision,
      route: 'unknown',
      rows: 0,
      cacheHit: false,
    };
    let status = 200;
    let payload;
    try {
      const host = '127.0.0.1:' + req.socket.localPort;
      if (
        req.headers.host !== host ||
        (req.headers.origin && req.headers.origin !== 'http://' + host) ||
        !['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site'])
      )
        deny();
      if (req.method !== 'GET') fail(405, '共享出口只接受 GET。');
      if (!/^\/(?!\/)/.test(req.url) || req.url.length > 3072 || req.url.includes('\\')) invalid();
      const url = new URL(req.url, 'http://' + host);
      entry.route = routes.get(url.pathname) || 'unknown';
      const principal = await authenticate(req.headers.authorization);
      if (!principal || !['subject', 'app', 'role', 'department'].every((key) => actorName(principal[key])))
        fail(401, '需要有效的应用身份。');
      const { subject, app, role, department } = principal;
      Object.assign(entry, { subject, app, role, department });
      if (!Object.hasOwn(policies, role)) deny();
      const policy = policies[role];
      if (!Array.isArray(policy?.apps) || !policy.apps.includes(app) || !policy.views) deny();
      if (entry.route === 'unknown') fail(404, '未找到该服务。');
      const params = url.searchParams;
      if (entry.route === 'views') {
        if (params.size) invalid();
        const items = [];
        for (const view of views.values()) {
          const columns = accessFor(policy, view);
          if (columns.length)
            items.push({ id: view.id, name: view.name, columns, metricIds: view.metricIds, revision });
        }
        payload = { scope: mode, version, revision, items };
      } else {
        for (const key of params.keys()) {
          if (
            !['id', 'revision', 'columns', 'offset', 'limit'].includes(key) ||
            params.getAll(key).length > 1
          )
            invalid();
        }
        if (params.get('revision') !== revision) fail(409, '供数版本已变化，请重新取得视图说明。');
        const view = views.get(params.get('id'));
        if (!view) deny();
        entry.view = view.id;
        const names = params.get('columns')?.split(',');
        if (!names?.length || names.includes('') || names.length !== new Set(names).size) invalid();
        const allowed = new Map(accessFor(policy, view).map((col) => [col.name, col]));
        const columns = names.map((key) => allowed.get(key) || deny());
        const offset = integer(params.get('offset'), 0, 999999999),
          limit = integer(params.get('limit'), 30, 100);
        if (!limit) invalid();
        entry.columns = names;
        entry.masked = columns.filter((c) => c.masked).map((c) => c.name);
        const key = JSON.stringify([revision, role, app, department, view.id, columns, offset, limit]);
        if (pages.has(key)) {
          payload = pages.get(key);
          entry.cacheHit = true;
        } else {
          const visible = view.partitions.get(department) || [];
          const rows = visible
            .slice(offset, offset + limit)
            .map((row) =>
              Object.fromEntries(columns.map(({ name, masked }) => [name, masked ? '***' : row[name]]))
            );
          payload = {
            id: view.id,
            scope: mode,
            version,
            revision,
            offset,
            limit,
            total: visible.length,
            columns,
            rows,
          };
          if (pages.size >= 256) pages.delete(pages.keys().next().value);
          pages.set(key, payload);
        }
        entry.rows = payload.rows.length;
      }
    } catch (error) {
      status = error instanceof HubError ? error.status : 503;
      payload = { error: error instanceof HubError ? error.message : '共享服务暂不可用。' };
    }
    let body = JSON.stringify(payload);
    try {
      await audit({
        ...entry,
        status,
        bytes: Buffer.byteLength(body),
        durationMs: performance.now() - start,
      });
    } catch {
      status = 503;
      body = JSON.stringify({ error: '调用审计不可用，暂停供数。' });
    }
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    res.end(body);
  });
}
