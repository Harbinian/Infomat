import { createHash } from 'node:crypto';
import { ReviewError, validateMatrixSubmission } from './store.mjs';
import { responsibilityReportCsv } from './batch-report.mjs';

const scope = 'field-responsibility-v1';
const snapshots = new Map();
function responsibilitySnapshot(sourceDigest) {
  if (!snapshots.has(sourceDigest)) {
    const digest = createHash('sha256').update(scope + '\0' + sourceDigest).digest('hex');
    snapshots.set(sourceDigest, { digest, catalog: { format: scope, sourceCatalogDigest: sourceDigest } });
  }
  return snapshots.get(sourceDigest);
}

// Old joint confirmations describe both the matrix and its lineage workload.
// Carry over the actual positions, leaving independent completion for the reviewer.
function inheritedMatrix(legacy) {
  if (!legacy?.matrix) return null;
  return { itemId: legacy.itemId, matrix: legacy.matrix, positionSelections: legacy.positionSelections,
    positionCatalogDigest: legacy.positionCatalogDigest, version: 0, completed: false, legacyVersion: legacy.version };
}

function reviewState(record) {
  if (!record?.matrix) return 'unreviewed';
  return record.completed === true ? 'completed' : 'pending';
}

function currentRecords({ store, digest, fieldCatalogs, reviewDigest }) {
  const sources = [digest, ...fieldCatalogs.map(item => item.digest)];
  const bySource = new Map(sources.map(source => {
    const current = new Map(store.current(source).filter(row => row.matrix).map(row => [row.itemId, inheritedMatrix(row)]));
    for (const row of store.current(responsibilitySnapshot(source).digest)) current.set(row.itemId, row);
    return [source, current];
  }));
  return field => bySource.get(reviewDigest(field))?.get(field.id) ?? null;
}

function counts() { return { total: 0, completed: 0, pending: 0, unreviewed: 0 }; }

function progress(context) {
  const current = currentRecords(context);
  const total = counts(), systems = new Map(), fieldStates = Object.create(null);
  for (const field of context.selectableFields) {
    if (!systems.has(field.system)) systems.set(field.system, counts());
    const system = systems.get(field.system);
    const record = current(field);
    const status = reviewState(record);
    fieldStates[field.id] = { status, version: record?.version ?? 0 };
    system.total++; system[status]++;
    total.total++; total[status]++;
  }
  const batches = Object.fromEntries(context.batches.map(batch => {
    const group = { ...counts(), tasks: Object.create(null) };
    for (const id of batch.fieldIds) {
      const state = fieldStates[id]?.status;
      if (!state) continue;
      group.tasks[id] = state;
      group.total++; group[state]++;
    }
    return [batch.id, group];
  }));
  return { scope, total, systems: [...systems].map(([system, values]) => ({ system, ...values })),
    batches, batch: batches['outline-revision'], fieldStates, usage: context.usage?.summary };
}

export async function handleResponsibility(request, response, url, context) {
  const { store, fields, positions, reviewDigest, readSubmission, json, send, usage } = context;
  const path = url.pathname;
  const result = data => { json(response, 200, data); return true; };
  if (path === '/api/progress' && request.method === 'GET') return result(progress(context));
  const csvRoute = /^\/api\/collection-batches\/([a-z0-9-]+)\/report\.csv$/.exec(path);
  if (csvRoute && request.method === 'GET') {
    const batch = context.batches.find(entry => entry.id === csvRoute[1]);
    if (!batch) throw new ReviewError(404, '评审清单不存在。');
    const current = currentRecords(context);
    const tasks = batch.fieldIds.map(id => ({ field: fields.get(id), review: current(fields.get(id)) }));
    send(response, 200, 'text/csv; charset=utf-8', responsibilityReportCsv(batch, tasks, new Date().toISOString()),
      { 'Content-Disposition': 'attachment; filename="field-responsibility-' + batch.id + '.csv"' });
    return true;
  }
  if (path === '/api/responsibilities/export' && request.method === 'GET') {
    const sources = [context.digest, ...context.fieldCatalogs.map(snapshot => snapshot.digest)];
    const sourceCatalogs = sources.map(sourceCatalogDigest => {
      const snapshot = responsibilitySnapshot(sourceCatalogDigest);
      return { sourceCatalogDigest, responsibilityDigest: snapshot.digest,
        history: store.exportRecords(snapshot.digest),
        inheritedPositions: store.current(sourceCatalogDigest).filter(row => fields.has(row.itemId) && row.matrix)
          .map(inheritedMatrix) };
    });
    json(response, 200, { format: scope, exportedAt: new Date().toISOString(), sourceCatalogs },
      { 'Content-Disposition': 'attachment; filename="field-responsibilities.json"' });
    return true;
  }
  const route = /^\/api\/fields\/([^/]+)\/matrix$/.exec(path);
  if (!route || !['GET', 'POST'].includes(request.method)) {
    if (request.method === 'POST') throw new ReviewError(409, '这项治理操作已移至数据地图，请从数据地图打开。');
    return false;
  }
  const field = fields.get(decodeURIComponent(route[1]));
  if (!field) throw new ReviewError(404, '字段不存在。');
  const source = reviewDigest(field);
  const snapshot = responsibilitySnapshot(source);
  const inherited = inheritedMatrix(store.latest(field.id, source));
  const excluded = usage?.entries.get(field.id)?.status === 'all_empty';
  if (request.method === 'GET') {
    if (url.searchParams.get('history') === '1') {
      return result({ scope, history: store.history(field.id, snapshot.digest),
        jointHistory: store.history(field.id, source).filter(row => row.matrix).map(row => ({
          version: row.version, savedAt: row.savedAt, matrix: row.matrix, completed: row.completed === true,
        })) });
    }
    return result({ scope, excluded, usage: usage?.entries.get(field.id),
      review: store.latest(field.id, snapshot.digest) ?? inherited });
  }
  if (request.headers.origin !== url.origin) throw new ReviewError(403, '请通过当前矩阵页面保存。');
  if (excluded) throw new ReviewError(409, '此字段已退出当前评审范围，可以查看已有记录。');
  const body = await readSubmission(request);
  if (body?.scope !== scope || 'lineageNotes' in body || 'masterData' in body || !body.selections || typeof body.completed !== 'boolean') {
    throw new ReviewError(409, '此入口仅保存当前职责矩阵，请保留填写并打开新版工作台。');
  }
  const submission = validateMatrixSubmission(body, source, positions,
    version => store.version(field.id, version, snapshot.digest), [], inherited);
  if (inherited) submission.record.legacyVersion = inherited.legacyVersion;
  store.registerCatalog(snapshot);
  return result({ review: store.save(field.id, submission, snapshot.digest) });
}
