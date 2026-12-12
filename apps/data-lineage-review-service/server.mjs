import http from 'node:http';
import { readFileSync } from 'node:fs';
import { allIps, isAllowedHost, json, port, send } from './http-interface.mjs';
import { batchReportCsv, batchTaskProgress } from './batch-report.mjs';
import { loadBatchPlans, loadCandidates, validateCandidateDraft } from './candidates.mjs';
import { loadPresentation, presentFields } from './presentation.mjs';
import { loadCatalogAudit, pendingNamesCsv } from './catalog-audit.mjs';
import { loadFieldUsage, filterUsageAudit } from './field-usage.mjs';
import { loadOfflineCatalog, loadReviewContext } from './review-context.mjs';
import { loadJsonCatalog } from './json-catalog.mjs';
import { LineageGraph } from './lineage-graph.mjs';
import { LineageReview, relationRegistryDigest } from './lineage-review.mjs';
import { architectureReview } from './architecture-review.mjs';
import { fieldId, fieldsAt, lineageTarget, loadCatalog, loadFieldCatalog, loadPositionCatalog,
  ReviewError, Store, validateMatrixSubmission, validateSubmission } from './store.mjs';

const material = loadCatalog(process.env.REVIEW_CATALOG_PATH);
const positions = loadPositionCatalog(process.env.REVIEW_POSITION_CATALOG_PATH);
const fieldCatalog = process.env.REVIEW_FIELD_CATALOG_PATH
  ? loadFieldCatalog(process.env.REVIEW_FIELD_CATALOG_PATH, material) : null;
const fieldAddendum = process.env.REVIEW_FIELD_ADDENDUM_PATH
  ? loadFieldCatalog(process.env.REVIEW_FIELD_ADDENDUM_PATH, material, fieldCatalog) : null;
const fieldExtension = process.env.REVIEW_FIELD_EXTENSION_PATH
  ? loadFieldCatalog(process.env.REVIEW_FIELD_EXTENSION_PATH, material, fieldCatalog) : null;
const auditExtension = process.env.REVIEW_FIELD_AUDIT_EXTENSION_PATH
  ? loadFieldCatalog(process.env.REVIEW_FIELD_AUDIT_EXTENSION_PATH, material, fieldCatalog) : null;
const fieldCatalogs = [fieldCatalog, fieldAddendum, fieldExtension, auditExtension].filter(Boolean);
if (auditExtension && [fieldCatalog, fieldAddendum, fieldExtension].some(snapshot =>
  !auditExtension.catalog.precedingDigests?.includes(snapshot.digest))) throw new Error('Audit extension does not preserve previous snapshots');
const { catalog, digest, items } = material;
const baseFields = fieldCatalog?.fields ?? material.fields;
const physicalFields = new Map(baseFields);
for (const snapshot of [fieldAddendum, fieldExtension, auditExtension].filter(Boolean)) {
  for (const [id, field] of snapshot.fields) {
    if (physicalFields.has(id)) throw new Error('Supplemental field overlaps an existing review identity');
    physicalFields.set(id, field);
  }
}
const presentation = loadPresentation(process.env.REVIEW_FIELD_PRESENTATION_PATH, physicalFields);
const fields = presentFields(physicalFields, presentation);
const systemVisibleFields = [...fields.values()].filter(field =>
  !(field.system === '勤哲' && (/^dbo\.ES/i.test(field.table) || /ExcelServer/i.test(field.name))));
const usage = loadFieldUsage(process.env.REVIEW_FIELD_USAGE_PATH, systemVisibleFields, presentation);
const offline = loadOfflineCatalog(process.env.REVIEW_OFFLINE_CATALOG_PATH, digest);
if (offline) {
  fieldCatalogs.push(offline);
  for (const [id, field] of offline.fields) {
    if (fields.has(id)) throw new Error('Offline field overlaps a system field');
    fields.set(id, field);
  }
}
const jsonCatalog = loadJsonCatalog(process.env.REVIEW_JSON_CATALOG_PATH, digest);
const jsonAddendum = loadJsonCatalog(process.env.REVIEW_JSON_CATALOG_ADDENDUM_PATH, digest);
if (jsonAddendum && !jsonCatalog) throw new Error('JSON catalog addendum requires a base catalog');
const jsonCatalogs = [jsonCatalog, jsonAddendum].filter(Boolean);
const jsonSources = new Set();
const jsonFields = new Map();
for (const snapshot of jsonCatalogs) {
  fieldCatalogs.push(snapshot);
  for (const source of snapshot.catalog.sources) {
    if (jsonSources.has(source.materialId)) throw new Error('JSON material overlaps an existing snapshot');
    jsonSources.add(source.materialId);
  }
  for (const [id, field] of snapshot.fields) {
    if (fields.has(id)) throw new Error('JSON field overlaps an existing review identity');
    fields.set(id, field);
    jsonFields.set(id, field);
  }
}
const jsonSummary = jsonAddendum ? Object.fromEntries(Object.entries(jsonCatalog.catalog.summary)
  .map(([key, count]) => [key, count + jsonAddendum.catalog.summary[key]])) : jsonCatalog?.catalog.summary;
const jsonMetadata = { jsonCatalogDigest: jsonCatalog?.digest, jsonCatalogAddendumDigest: jsonAddendum?.digest, jsonSummary };
const visibleFields = [...systemVisibleFields, ...(offline ? [...offline.fields.values()] : []), ...jsonFields.values()];
const selectableFields = visibleFields.filter(field => usage?.entries.get(field.id)?.status !== 'all_empty')
  .map(field => usage ? { ...field, usageStatus: usage.entries.get(field.id)?.status ?? field.usageStatus } : field);
const excludedFields = visibleFields.filter(field => usage?.entries.get(field.id)?.status === 'all_empty');
const selectableIds = new Set(selectableFields.map(field => field.id));
const physicalIds = new Set(visibleFields.map(field => field.id));
const physicalCatalogAudit = loadCatalogAudit(process.env.REVIEW_CATALOG_AUDIT_PATH, systemVisibleFields, presentation);
const catalogAudit = filterUsageAudit(physicalCatalogAudit, systemVisibleFields, usage);
const store = new Store(process.env.REVIEW_DATA_DIR, material, ...fieldCatalogs);
const reviewContext = loadReviewContext(process.env.REVIEW_CONTEXT_PATH, digest, offline, fields);
const lineageItems = catalog.items.filter(item => item.group === 'lineage');
const lineageByField = new Map();
for (const item of lineageItems) {
  for (const { table, name } of fieldsAt(lineageTarget(item))) {
    const id = fieldId(item.system, table, name);
    if (!physicalIds.has(id)) throw new Error('A lineage target is missing from the physical catalog');
    if (!lineageByField.has(id)) lineageByField.set(id, []);
    lineageByField.get(id).push(item);
  }
}
const allCandidates = loadCandidates(process.env.REVIEW_CANDIDATE_CATALOG_PATH, physicalIds, lineageByField);
const firstBatch = { id: 'outline-revision', name: '制造大纲升版', fieldIds: [...lineageByField.keys()] };
const allBatches = loadBatchPlans(process.env.REVIEW_BATCH_PLANS_PATH, allCandidates, firstBatch, lineageByField);
if (reviewContext) {
  const assigned = new Set(allBatches.flatMap(batch => batch.fieldIds));
  for (const [id, references] of reviewContext.references) {
    const field = fields.get(id);
    // Existing collection requirements and saved confirmations retain their
    // original scope; the supplementary evidence remains available separately.
    const previous = store.latest(id, reviewDigest(field));
    const sameRequirements = references.every(reference => Object.hasOwn(previous?.lineageNotes ?? {}, reference.id));
    if (!lineageByField.has(id) && (!previous?.matrix || sameRequirements)) lineageByField.set(id, references);
    if (lineageByField.get(id) !== references) {
      const selectable = selectableFields.find(item => item.id === id);
      if (selectable) selectable.contextReferences = references;
    }
  }
  for (const batch of reviewContext.catalog.batches) {
    const fieldIds = batch.fieldIds.filter(id => !assigned.has(id) && lineageByField.has(id));
    if (fieldIds.length) {
      if (allBatches.some(b => b.id === batch.id)) throw new Error('Duplicate evidence batch');
      allBatches.push({ ...batch, fieldIds });
      fieldIds.forEach(id => assigned.add(id));
    }
  }
}
const jsonBatches = new Map();
for (const snapshot of jsonCatalogs) {
  for (const [id, references] of snapshot.references) lineageByField.set(id, references);
  for (const batch of snapshot.catalog.batches) {
    const previous = jsonBatches.get(batch.id);
    if (previous && previous.name !== batch.name) throw new Error('Conflicting JSON review batch name');
    jsonBatches.set(batch.id, previous ? { ...previous, fieldIds: [...previous.fieldIds, ...batch.fieldIds] } : batch);
  }
}
for (const batch of jsonBatches.values()) {
  if (allBatches.some(existing => existing.id === batch.id)) throw new Error('Duplicate JSON review batch');
  allBatches.push(batch);
}
const materialBatchPath = process.env.REVIEW_JSON_MATERIAL_BATCH_PATH;
if (materialBatchPath) {
  const { id, name, materialId, sourceSha256 } = JSON.parse(readFileSync(materialBatchPath, 'utf8'));
  if (typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id) || typeof name !== 'string' || !name.trim() ||
      allBatches.some(batch => batch.id === id)) throw new Error('Invalid JSON material review batch');
  const snapshot = jsonCatalogs.find(entry => entry.catalog.sources.some(source =>
    source.materialId === materialId && source.sha256 === sourceSha256));
  if (!snapshot) throw new Error('JSON material review batch source does not match a catalog snapshot');
  const materialFields = [...snapshot.fields.values()].filter(field => field.materialId === materialId && field.jsonKind === 'data_field');
  const groups = snapshot.catalog.tables.filter(table => table.materialId === materialId && table.kind === 'data_field')
    .map(table => ({ id: table.id, name: table.name, fieldIds: materialFields.filter(field => field.table === table.id).map(field => field.id) }))
    .filter(group => group.fieldIds.length);
  const fieldIds = groups.flatMap(group => group.fieldIds);
  if (!fieldIds.length || fieldIds.length !== materialFields.length || fieldIds.some(id => !selectableIds.has(id) || !lineageByField.has(id))) {
    throw new Error('Incomplete JSON material review batch coverage');
  }
  allBatches.unshift({ id, name, fieldIds, groups });
}
const candidates = { ...allCandidates,
  targets: allCandidates.targets.filter(target => usage?.entries.get(target.id)?.status !== 'all_empty'),
  excludedTargets: allCandidates.targets.filter(target => usage?.entries.get(target.id)?.status === 'all_empty') };
const batches = allBatches.map(batch => ({ ...batch, fieldIds: batch.fieldIds.filter(id => selectableIds.has(id)),
  excludedFields: batch.fieldIds.filter(id => !selectableIds.has(id)).length }));
const excludedItemIds = new Set(catalog.items.filter(item => fieldsAt(item.group === 'lineage' ? lineageTarget(item) : item.target)
  .every(({ table, name }) => usage?.entries.get(fieldId(item.system, table, name))?.status === 'all_empty')).map(item => item.id));
const lineageGraph = new LineageGraph({fields:new Map(visibleFields.map(field=>[field.id,field])),fieldDigest:reviewDigest,catalog,jsonCatalog,reviewContext,
  excludedIds:new Set(excludedFields.map(field=>field.id)),inputDigests:{review:digest,json:jsonCatalog?.digest,offline:offline?.digest,
    context:reviewContext?.digest,presentation:presentation?.digest,usage:usage?.digest,fieldCatalogs:fieldCatalogs.map(snapshot=>snapshot.digest)}});
const lineageReview = new LineageReview(lineageGraph,store, { directEvidence: process.env.DATA_MAP_EMBEDDED === '1' });
async function readSubmission(request) {
  if (request.headers['content-type']?.split(';', 1)[0].trim() !== 'application/json') {
    throw new ReviewError(415, '请通过当前评审页面提交。');
  }
  let length = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 64 * 1024) {
      request.resume();
      throw new ReviewError(413, '提交内容过长。');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ReviewError(400, '提交内容无法读取。');
  }
}

function reviewDigest(field) {
  return field?.catalogDigest ?? (field?.supplemental ? fieldCatalog.digest : digest);
}

function publicField(field) {
  if (!field.jsonKind) return field;
  const {rawDefinition, behaviorLinks, objectSourceRelations, jsonRelations, ...metadata} = field;
  return metadata;
}

function currentReviews() {
  const records = new Map([digest, ...fieldCatalogs.map(snapshot => snapshot.digest)].map(snapshot =>
    [snapshot, new Map(store.current(snapshot).map(record => [record.itemId, record]))]));
  return field => records.get(reviewDigest(field)).get(field.id);
}

function reviewProgress() {
  const currentReview = currentReviews();
  const emptyCounts = () => ({ total: 0, completed: 0, pending: 0, unreviewed: 0 });
  const total = emptyCounts();
  const fieldStates = {};
  const systems = new Map();
  const batchCounts = Object.fromEntries(batches.map(batch => [batch.id, {
    ...emptyCounts(), tasks: {}, lineagePending: 0, missingLineage: {},
  }]));
  for (const field of selectableFields) {
    if (!systems.has(field.system)) systems.set(field.system, emptyCounts());
    const system = systems.get(field.system);
    const record = currentReview(field);
    const state = record?.completed === true ? 'completed' : record?.matrix ? 'pending' : 'unreviewed';
    fieldStates[field.id] = { status: state, version: record?.version ?? 0,
      ...(record?.masterData === true ? { masterData: true } : {}) };
    system.total++;
    system[state]++;
    total.total++;
    total[state]++;
  }
  for (const { id, fieldIds } of batches) {
    const batch = batchCounts[id];
    for (const fieldId of fieldIds) {
      const references = lineageByField.get(fieldId);
      if (!references) continue;
      const { status: batchState, missing } = batchTaskProgress(currentReview(fields.get(fieldId)), references);
      batch.total++;
      batch[batchState]++;
      batch.tasks[fieldId] = batchState;
      if (batchState === 'pending' && missing.length) {
        batch.lineagePending++;
        batch.missingLineage[fieldId] = missing.length;
      }
    }
  }
  return { total, systems: [...systems].map(([system, counts]) => ({ system, ...counts })), usage: usage?.summary, fieldUsageDigest: usage?.digest,
    batch: batchCounts[firstBatch.id], batches: batchCounts, fieldStates };
}

const responsibilityOnly = process.env.REVIEW_RESPONSIBILITY_ONLY === '1';
const handleResponsibility = responsibilityOnly ? (await import('./responsibility-routes.mjs')).handleResponsibility : null;

export const reviewContextForMap = { store, fields, reviewDigest, lineageByField, readSubmission, excludedIds: new Set(excludedFields.map(field => field.id)) };
export async function handleReviewRequest(request, response) {
  try {
    const host = request.headers.host;
    if (!isAllowedHost(host)) throw new ReviewError(403, '请通过评审服务的 IP 地址和端口打开页面。');
    const url = new URL(request.url, `http://${host}`), pathname = url.pathname;
    if (handleResponsibility && await handleResponsibility(request, response, url, {store,fields,batches,selectableFields,publicField,positions,reviewDigest,reviewProgress,readSubmission,json,send,usage,fieldCatalogs,digest})) return;
    if (pathname === '/api/architecture/reviews' && ['GET','POST'].includes(request.method)) {
      if (request.method === 'POST' && request.headers.origin !== `http://${host}`) throw new ReviewError(403, '请从当前模型页保存。');
      const submission = request.method === 'POST' ? await readSubmission(request) : undefined;
      return json(response, 200, await architectureReview(store, fields, url.searchParams, submission));
    }
    if (request.method === 'GET') {
      if (pathname === '/api/health') {
        return json(response, 200, { service: 'data-lineage-review-service', scope: allIps ? 'all-ip' : 'local', storage: 'sqlite',
          catalogDigest: digest, fieldCatalogDigest: fieldCatalog?.digest,
          fieldAddendumDigest: fieldAddendum?.digest,
          fieldExtensionDigest: fieldExtension?.digest, fieldPresentationDigest: presentation?.digest,
          fieldAuditExtensionDigest: auditExtension?.digest, catalogAuditDigest: catalogAudit?.digest,
          auditedObjects: catalogAudit?.catalog.tables.length, namingCounts: presentation?.countsBySystem,
          fieldUsageDigest: usage?.digest, fieldUsage: usage?.summary, physicalFieldItems: systemVisibleFields.length,
          offlineFieldItems: offline?.fields.size ?? 0, offlineCatalogDigest: offline?.digest, reviewContext: reviewContext?.summary,
          jsonFieldItems: jsonFields.size, ...jsonMetadata,
          lineageTrace: lineageReview.summary(),
          u8LabelCounts: presentation?.countsBySystem?.['用友U8'] ?? presentation?.counts,
          lineageItems: lineageItems.length, keyItems: items.size - lineageItems.length, fieldItems: selectableFields.length,
          positionItems: positions.options.size, candidateTargets: candidates.targets.length, collectionBatches: batches.length });
      }
      if (pathname === '/api/fields') {
        return json(response, 200, { catalogDigest: digest, fieldCatalogDigest: fieldCatalog?.digest,
          fieldAddendumDigest: fieldAddendum?.digest, fieldExtensionDigest: fieldExtension?.digest,
          fieldPresentationDigest: presentation?.digest, responsibilityOnly, dataMapPort: Number(process.env.REVIEW_DATA_MAP_PORT || 9997), fields: selectableFields.map(publicField),
          excludedFields, usage: usage?.summary, fieldUsageDigest: usage?.digest,
          offlineCatalogDigest: offline?.digest, reviewContext: reviewContext?.summary,
          ...jsonMetadata,
          collection: { name: firstBatch.name, tasks: responsibilityOnly ? {} : Object.fromEntries([...lineageByField].filter(([id]) => selectableIds.has(id))), batches },
          positionCatalog: { digest: positions.digest, source: positions.source, options: [...positions.options.values()] } });
      }
      if (pathname === '/api/progress') return json(response, 200, reviewProgress());
      if (pathname === '/api/lineage/summary') return json(response,200,lineageReview.summary());
      if (pathname === '/api/lineage/search') return json(response,200,{fields:lineageGraph.search(url.searchParams.get('q')||'',url.searchParams.get('system')||'')});
      if (pathname === '/api/lineage/trace') return json(response,200,lineageReview.trace(url.searchParams.get('field'),{
        direction:url.searchParams.get('direction')||'both',depth:Number(url.searchParams.get('depth')||2),
        confirmedOnly:url.searchParams.get('status')==='confirmed',includeReferences:url.searchParams.get('references')==='true'}));
      if (pathname === '/api/lineage/export') return json(response,200,lineageReview.export(),{'Content-Disposition':'attachment; filename="field-lineage-trace.json"'});
      const relationRoute=/^\/api\/lineage\/relations\/(REL-[a-f0-9]{32})$/.exec(pathname);
      if(relationRoute)return json(response,200,lineageReview.detail(relationRoute[1]));
      if (pathname === '/api/catalog-audit') return json(response, 200, catalogAudit ?
        { ...catalogAudit.catalog, namingCounts: presentation.countsBySystem, pendingNameCount: catalogAudit.pendingFields.length,
          auditDigest: catalogAudit.digest, fieldUsageDigest: usage?.digest } : { available: false });
      if (pathname === '/api/catalog-audit/pending-names.csv' && catalogAudit) {
        return send(response, 200, 'text/csv; charset=utf-8', pendingNamesCsv(catalogAudit),
          { 'Content-Disposition': 'attachment; filename="field-names-to-verify.csv"' });
      }
      const nameRoute = /^\/api\/fields\/([^/]+)\/name-reference$/.exec(pathname);
      if (nameRoute && offline?.fields.has(decodeURIComponent(nameRoute[1]))) return json(response, 200, offline.fields.get(decodeURIComponent(nameRoute[1])));
      if (nameRoute && jsonFields.has(decodeURIComponent(nameRoute[1]))) return json(response, 200, jsonFields.get(decodeURIComponent(nameRoute[1])));
      if (nameRoute && presentation?.labels.has(nameRoute[1])) return json(response, 200, presentation.labels.get(nameRoute[1]));
      const batchReport = /^\/api\/collection-batches\/([a-z0-9-]+)\/report\.csv$/.exec(pathname);
      if (batchReport) {
        const batch = batches.find(item => item.id === batchReport[1]);
        if (!batch) throw new ReviewError(404, '收集批次不存在。');
        const currentReview = currentReviews();
        const tasks = batch.fieldIds.map(id => {
          const field = fields.get(id);
          return { field, references: lineageByField.get(id), review: currentReview(field) };
        });
        return send(response, 200, 'text/csv; charset=utf-8', batchReportCsv(batch, tasks, new Date().toISOString()),
          { 'Content-Disposition': `attachment; filename="field-review-${batch.id}.csv"` });
      }
      if (pathname === '/api/lineage-candidates') return json(response, 200, candidates);
      if (pathname === '/api/catalog') {
        return json(response, 200, { ...catalog, items: catalog.items.filter(item => !excludedItemIds.has(item.id)),
          catalogDigest: digest, usage: usage?.summary, current: store.current().filter(record => items.has(record.itemId) && !excludedItemIds.has(record.itemId)) });
      }
      if (pathname === '/api/export') {
        const records = store.exportRecords();
        return json(response, 200, { format: 'field-lineage-review-export-v1', exportedAt: new Date().toISOString(),
          catalogDigest: digest, catalog, fieldCatalogDigest: fieldCatalog?.digest, fieldCatalog: fieldCatalog?.catalog,
          fieldAddendumDigest: fieldAddendum?.digest, fieldAddendum: fieldAddendum?.catalog,
          fieldExtensionDigest: fieldExtension?.digest, fieldExtension: fieldExtension?.catalog,
          fieldPresentationDigest: presentation?.digest, fieldPresentation: presentation?.catalog,
          fieldAuditExtensionDigest: auditExtension?.digest, fieldAuditExtension: auditExtension?.catalog,
          catalogAuditDigest: physicalCatalogAudit?.digest, catalogAudit: physicalCatalogAudit?.catalog,
          fieldUsageDigest: usage?.digest, fieldUsage: usage?.catalog,
          offlineCatalogDigest: offline?.digest, offlineCatalog: offline?.catalog,
          jsonCatalogDigest: jsonCatalog?.digest, jsonCatalog: jsonCatalog?.catalog,
          jsonCatalogAddendumDigest: jsonAddendum?.digest, jsonCatalogAddendum: jsonAddendum?.catalog,
          reviewContextDigest: reviewContext?.digest, reviewContext: reviewContext?.catalog,
          architectureReviewHistory:store.architectureHistory(),
          lineageBasisDigest:lineageGraph.digest,lineageSummary:lineageReview.summary(),relationHistory:store.exportRecords(relationRegistryDigest),
          history: records.filter(record => items.has(record.itemId)),
          matrixHistory: [
            ...records.filter(record => fields.has(record.itemId))
              .map(record => ({ ...record, catalogDigest: digest, field: fields.get(record.itemId) })),
            ...fieldCatalogs.flatMap(snapshot => store.exportRecords(snapshot.digest)
              .map(record => ({ ...record, catalogDigest: snapshot.digest, field: fields.get(record.itemId) }))),
          ] },
        { 'Content-Disposition': 'attachment; filename="field-lineage-review-results.json"' });
      }
    }
    if(request.method==='POST'&&pathname.startsWith('/api/lineage/relations')){
      if(request.headers.origin!==`http://${host}`)throw new ReviewError(403,'请通过当前字段追溯页面保存关系。');
      const body=await readSubmission(request);
      if(pathname==='/api/lineage/relations')return json(response,200,{review:lineageReview.propose(body)});
      const route=/^\/api\/lineage\/relations\/(REL-[a-f0-9]{32})$/.exec(pathname);
      if(route)return json(response,200,{review:lineageReview.save(route[1],body)});
    }
    if (pathname === '/api/lineage-candidates/validate' && request.method === 'POST') {
      if (request.headers.origin !== `http://${host}`) throw new ReviewError(403, '请通过当前评审页面核验草案。');
      const draft = await readSubmission(request);
      if (Array.isArray(draft?.targets) && draft.targets.some(target => usage?.entries.get(target?.id)?.status === 'all_empty')) {
        throw new ReviewError(409, '草案含全表为空、已退出当前评审范围的字段。请保留原草案备查，按当前范围重新拟选。');
      }
      return json(response, 200, validateCandidateDraft(draft, candidates));
    }
    const matrixRoute = /^\/api\/fields\/([^/]+)\/matrix$/.exec(pathname);
    const field = matrixRoute && fields.get(decodeURIComponent(matrixRoute[1]));
    const matrixDigest = field ? reviewDigest(field) : null;
    if (field && request.method === 'GET') return json(response, 200, { review: store.latest(field.id, matrixDigest),
      jsonEvidence: field.jsonKind ? {jsonRelations:field.jsonRelations,behaviorLinks:field.behaviorLinks,objectSourceRelations:field.objectSourceRelations} : undefined,
      excluded: usage?.entries.get(field.id)?.status === 'all_empty', usage: usage?.entries.get(field.id) });
    if (field && request.method === 'POST') {
      if (request.headers.origin !== `http://${host}`) throw new ReviewError(403, '请通过当前矩阵页面保存。');
      if (usage?.entries.get(field.id)?.status === 'all_empty') throw new ReviewError(409, '此字段全表为空，已退出当前评审范围。已有记录保留，本次未保存填写请自行保留后核对。');
      const submission = validateMatrixSubmission(await readSubmission(request), matrixDigest, positions,
        version => store.version(field.id, version, matrixDigest), lineageByField.get(field.id));
      return json(response, 200, { review: store.save(field.id, submission, matrixDigest) });
    }
    const match = /^\/api\/items\/([^/]+)\/reviews$/.exec(pathname);
    const item = match && items.get(match[1]);
    if (item && request.method === 'GET') return json(response, 200, { history: store.history(item.id) });
    if (item && request.method === 'POST') {
      if (request.headers.origin !== `http://${host}`) throw new ReviewError(403, '写入请求必须来自当前评审页面。');
      if (excludedItemIds.has(item.id)) throw new ReviewError(409, '此条目的目标字段全表为空，已退出当前评审范围。历史记录保留。');
      const body = await readSubmission(request);
      if (process.env.DATA_MAP_EMBEDDED === '1' && body && typeof body === 'object') {
        body.raci = store.latest(item.id)?.raci || {create:'',read:'',update:'',retire:''};
      }
      const submission = validateSubmission(body, item, digest);
      return json(response, 200, { review: store.save(item.id, submission) });
    }
    throw new ReviewError(404, '评审接口或条目不存在。');
  } catch (error) {
    if (error instanceof ReviewError) return json(response, error.status, { message: error.message });
    console.error(error);
    return json(response, 500, { message: '本地服务暂时无法确认保存。输入可以保留后重试。' });
  }
}

if (process.env.DATA_MAP_EMBEDDED !== '1') {
  const server = http.createServer(handleReviewRequest);
  server.listen(port, '0.0.0.0');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(() => store.close()));
}
