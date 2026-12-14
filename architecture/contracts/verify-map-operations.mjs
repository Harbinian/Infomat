// Synthetic inputs for the map and responsibility service. No source snapshot or business data.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { snapshotPaths } from '../../apps/data-map-service/config.mjs';
import {
  catalogVersion,
  catalogVersionParts,
  digest,
  snapshotSchema,
} from '../../apps/data-map-service/mes-process.mjs';
import { loadCatalog } from '../../apps/data-lineage-review-service/catalog-reader.mjs';

export async function configureCatalog({ root, write, catalog, table, column, id }) {
  const material = loadCatalog(catalog);
  assert.equal(material.fields.size, 2);
  const labels = Array.from(material.fields.values(), (f) => ({
    ...f,
    displayName: '示例编码',
    tableLabel: '示例对象',
    labelSource: '待核示例',
    labelStatus: 'needs_verification',
    evidence: [],
  }));
  const target = labels.find((f) => f.id === id);
  const source = labels.find((f) => f.id !== id);
  const model = {
    datasetId: 'test-structure',
    systems: [{ id: 'erp', name: target.system }],
    elements: [
      { id: 'table', type: 'table', code: table },
      { id: 'column', systemId: 'erp', type: 'field', tableId: 'table', code: column, name: '示例编码' },
    ],
    relations: [],
  };
  const arch = snapshotPaths.ARCHITECTURE_PATH;
  await mkdir(dirname(join(root, arch)), { recursive: true });
  const presentation = await write('labels.json', { format: 'review-field-presentation-v2', fields: labels });
  const audit = await write('audit.json', {
    format: 'review-catalog-audit-v1',
    expectedSelectableFields: 2,
    tables: labels.map(({ system, table }) => ({ system, table, completeFields: 1 })),
  });
  const candidates = await write('candidates.json', {
    format: 'same-name-lineage-candidates-v1',
    source: { file: 'synthetic', sha256: digest('synthetic') },
    links: [
      {
        id: 'C01',
        name: column,
        parent: { system: source.system, table: source.table },
        target: { system: target.system, table },
        evidenceStatus: 'needs_verification',
        evidence: '合成依据',
        pending: '待核关系',
      },
    ],
  });
  // The optional MES reader compares the hashes of all four directory inputs.
  const parts = [];
  for (const [, entry] of catalogVersionParts) {
    const name = snapshotPaths[entry.slice('REVIEW_'.length)];
    await mkdir(dirname(join(root, name)), { recursive: true });
    const path = await write(name, { entry, fields: entry === 'REVIEW_FIELD_CATALOG_PATH' ? labels : [] });
    parts.push(digest(await readFile(path)));
  }
  const ref = { evidence: ['ref'] };
  const mes = {
    schema: snapshotSchema,
    version: 'fixture-v1',
    workbookSha256: digest('sample'),
    directoryDigest: catalogVersion(parts),
    behaviors: [
      { id: 'read', title: '核对', ...ref },
      { id: 'check', title: '复核', ...ref },
    ],
    objects: [{ id: 'row', title: '示例对象', ...ref }],
    evidence: [{ id: 'ref' }],
    uses: [{ id: 'use', behavior: 'read', object: 'row', ...ref }],
    flows: [{ id: 'flow', from: 'read', to: 'check', ...ref }],
    handoff: [{ id: 'handoff', ...ref }],
    fields: [
      {
        object: 'row',
        system: target.system,
        table,
        column,
        fieldId: id,
        catalogDigest: material.digest,
        state: 'linked',
        behaviors: ['read'],
        ...ref,
      },
    ],
  };
  return {
    REVIEW_FIELD_PRESENTATION_PATH: presentation,
    REVIEW_CATALOG_AUDIT_PATH: audit,
    REVIEW_CANDIDATE_CATALOG_PATH: candidates,
    REVIEW_ARCHITECTURE_PATH: await write(arch, model),
    DATA_MAP_MES_PROCESS_PATH: await write('mes.json', {
      ...mes,
      snapshotSha256: digest(JSON.stringify(mes)),
    }),
    DATA_MAP_ATLAS_PATH: join(root, 'no-external-atlas.html'),
  };
}

// Supply the decoded model in the isolated process. Never read or render the original atlas.
export function atlasSnapshot() {
  const item = {
    id: 'node:fixture',
    label: '合成模型',
    kind: '对象',
    description: '合成目录',
    search: 'fixture',
  };
  return {
    source: 'synthetic',
    systems: ['ERP'],
    items: new Map([[item.id, item]]),
    itemLayers: new Map([[item.id, ['ERP']]]),
    mesItems: [],
    details: new Map(),
    relations: [],
  };
}

export async function verifyMapOperations({ map, web, id, call, json, download }) {
  const metadata = await json(map, '/architecture/dataset?model=main');
  assert.equal(metadata.source, 'configured');
  assert.equal(metadata.data.datasetId, 'test-structure');
  const architecture =
    '/api/architecture/reviews?' +
    new URLSearchParams({ model: 'main', digest: metadata.digest, kind: 'element', id: 'column' });
  const archBody = {
    expectedVersion: 0,
    submissionId: randomUUID(),
    reviewer: '合成记录人',
    evidence: '示例',
    question: '待核',
    decision: '',
  };
  let relation;
  for (const source of [map, web]) {
    const label = await json(source, '/api/fields/' + id + '/name-reference');
    assert.equal(label.id, id);
    assert.equal(label.displayName, '示例编码');
    await call(source, '/api/fields/missing/name-reference', { status: 404 });
    const csv = await call(source, '/api/catalog-audit/pending-names.csv');
    assert.match(csv.headers.get('content-disposition'), /attachment/);
    assert((await csv.text()).includes(id));
    const review = await json(source, architecture);
    assert.equal(review.matrixField, id);
    assert.deepEqual(review.history, []);
    await call(source, architecture.replace(metadata.digest, 'obsolete'), { status: 409 });
    const trace = await json(source, '/api/lineage/trace?field=' + id + '&depth=2');
    const edge = trace.edges[0];
    assert(edge);
    const path = '/api/lineage/relations/' + edge.id;
    const detail = await json(source, path);
    assert.equal(detail.edge.id, edge.id);
    assert.equal(detail.history.length, 0);
    relation = { path, detail };
  }
  await call(web, architecture, { body: archBody, status: 409, absent: true });
  await call(map, architecture, { body: archBody, origin: web.origin, status: 403 });
  await call(map, architecture, { body: { ...archBody, evidence: '', decision: '待核' }, status: 400 });
  const saved = await json(map, architecture, { body: archBody });
  assert.equal(saved.review.version, 1);
  assert.equal((await json(map, architecture)).history.length, 1);
  assert.equal((await json(web, architecture)).history.length, 0);
  const { path, detail } = relation;
  const { edge } = detail;
  const common = {
    basisDigest: detail.basisDigest,
    submissionId: randomUUID(),
    expectedVersion: 0,
    reviewer: '合成记录人',
    reason: '合成核对',
    evidence: '示例',
  };
  const note = {
    ...common,
    edgeFingerprint: edge.fingerprint,
    status: 'candidate',
    nature: edge.nature,
    direction: edge.direction,
    method: '',
    joinKey: '',
    timing: '',
    changeRule: '',
  };
  await call(web, path, { body: note, status: 409, absent: true });
  await call(map, path, { body: { ...note, edgeFingerprint: 'obsolete' }, status: 409 });
  const revised = (await json(map, path, { body: note })).review;
  assert.equal(revised.version, 1);
  assert.equal((await json(map, path)).history.length, 1);
  assert.equal((await json(web, path)).history.length, 0);
  const reverse = {
    ...common,
    submissionId: randomUUID(),
    sourceFieldId: edge.target,
    targetFieldId: edge.source,
  };
  const proposed = (await json(map, '/api/lineage/relations', { body: reverse })).review;
  assert.notEqual(proposed.itemId, revised.itemId);
  assert.equal((await json(map, '/api/lineage/relations/' + proposed.itemId)).history.length, 1);
  const candidates = await json(map, '/api/lineage-candidates');
  const draft = {
    format: 'field-review-batch-draft-v1',
    source: candidates.source,
    targets: candidates.targets,
  };
  const validate = '/api/lineage-candidates/validate';
  assert.equal((await json(map, validate, { body: draft })).targets[0].id, id);
  await call(map, validate, { body: { ...draft, source: { sha256: 'obsolete' } }, status: 409 });
  await call(map, validate, { body: '{', invalid: 'json', status: 400 });
  const material = await json(map, '/api/catalog');
  const record = {
    catalogDigest: material.catalogDigest,
    expectedVersion: 0,
    submissionId: randomUUID(),
    status: 'draft',
    recorder: '合成记录人',
    decision: '',
    writeRule: '',
    changeRule: '',
    followUp: '',
    raci: { create: '不允许带入' },
  };
  const item = '/api/items/MO-01/reviews';
  await call(web, item, { body: record, status: 409, absent: true });
  assert.equal((await json(map, item, { body: record })).review.raci.create, '');
  assert.equal((await json(map, item)).history.length, 1);
  assert.equal((await json(web, item)).history.length, 0);
  const exported = await download(map, '/api/governance/export');
  assert.deepEqual(
    [exported.architectureHistory.length, exported.relationHistory.length, exported.itemHistory.length],
    [1, 2, 1]
  );
  const mes = await json(map, '/api/mes-process');
  assert.equal(mes.fields[0].state, 'linked');
  const slice = await json(map, '/api/mes-process?field=' + id + '&version=' + mes.version);
  assert.equal(slice.behaviors[0].behavior, 'read');
  assert.equal(slice.fields, undefined);
  await call(map, '/api/mes-process?version=obsolete', { status: 404 });
  const found = await json(map, '/api/atlas/search?q=fixture&scope=model&systems=ERP');
  assert.equal(found.total, 1);
  const subject = encodeURIComponent(found.items[0].id);
  const location = '/api/atlas/item?subject=' + subject;
  assert.equal((await json(map, location)).subject.id, 'node:fixture');
  await call(map, '/api/atlas/item?subject=missing', { status: 404 });
  await call(map, '/api/atlas/search?scope=unknown', { status: 400 });
  const history = '/api/atlas/reviews?subject=' + subject;
  const entry = await json(map, history);
  assert.equal(entry.history.length, 0);
  const body = {
    digest: entry.digest,
    expectedVersion: 0,
    submissionId: randomUUID(),
    action: 'question',
    note: '合成待核事项',
    reviewer: '示例',
    evidence: '',
  };
  await call(map, history, { body, origin: web.origin, status: 403 });
  await call(map, history, { body: { ...body, digest: 'obsolete' }, status: 409 });
  await call(map, history, { body: { ...body, note: '' }, status: 400 });
  const savedAtlas = (await json(map, history, { body })).review;
  assert.equal(savedAtlas.version, 1);
  assert.deepEqual((await json(map, history)).history, [savedAtlas]);
  assert.deepEqual((await download(map, '/api/atlas/export')).history, [savedAtlas]);
}
