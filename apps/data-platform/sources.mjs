import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { atlasDigest, snapshotPaths } from '../data-map-service/config.mjs';
import { fieldId, loadCatalog, loadFieldCatalog } from '../data-lineage-review-service/catalog-reader.mjs';
import { loadPresentation, presentFields } from '../data-lineage-review-service/presentation.mjs';
import { loadCatalogAudit } from '../data-lineage-review-service/catalog-audit.mjs';
import { loadFieldUsage } from '../data-lineage-review-service/field-usage.mjs';
import { loadOfflineCatalog, loadReviewContext } from '../data-lineage-review-service/review-context.mjs';
import { loadJsonCatalog } from '../data-lineage-review-service/json-catalog.mjs';
import { LineageGraph } from '../data-lineage-review-service/lineage-graph.mjs';
import { LineageReview } from '../data-lineage-review-service/lineage-review.mjs';
import { loadCandidates } from '../data-lineage-review-service/candidates.mjs';

const artifacts = new URL('../../artifacts/', import.meta.url);
const directory = new URL('data-lineage-review-service/', artifacts);
const path = (key) => new URL(snapshotPaths[key + '_PATH'], directory);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const requireValid = (ok, message) => {
  if (!ok) throw new Error(message);
};
const source = (id, label, { digest }) => ({ id, label, digest });
const shortLabel = (value) =>
  /^[\p{L}\p{N}（）()【】_、，%& ./-]{1,40}$/u.test(value) && !/\d{5,}/.test(value);

function loadAtlas() {
  const bytes = readFileSync(new URL('data-map-service/source/desktop-atlas-20261128.html', artifacts));
  requireValid(sha256(bytes) === atlasDigest, '概念地图快照摘要不符');
  // Only decode the concept map. The adjacent lifecycle example is outside this contract.
  const marker = Buffer.from('<script type="application/json" id="md-atlas-data">');
  const offset = bytes.indexOf(marker);
  const end = bytes.indexOf('</script>', offset + marker.length);
  requireValid(offset >= 0 && end > offset && bytes.lastIndexOf(marker) === offset, '概念地图定位失败');
  const model = JSON.parse(bytes.subarray(offset + marker.length, end).toString('utf8'));
  const sourceId = 'atlas';
  const objects = new Set(model.nodes.map((n) => n.id));
  requireValid(
    objects.size === model.nodes.length &&
      new Set(model.edges.map((e) => e.id)).size === model.edges.length &&
      model.edges.every(
        (e) => objects.has(e.s) && objects.has(e.t) && ['单据流转', '条件流转', '引用/参照'].includes(e.type)
      ),
    '概念地图标识重复、关系未知或端点缺失'
  );
  const nodes = model.nodes.flatMap(({ id, t, sys, f }) => {
    const common = { system: sys, table: t, sourceId, excluded: false };
    const parent = 'node:' + id;
    return [
      { ...common, id: parent, layer: 'object', name: t, label: t },
      ...f.map((name, i) => ({
        ...common,
        id: 'field:' + id + ':' + i,
        layer: 'attribute',
        parent,
        name,
        label: name,
      })),
    ];
  });
  const edges = model.edges.map(({ id, s, t, type }) => ({
    id: 'edge:' + id,
    source: 'node:' + s,
    target: 'node:' + t,
    sourceId,
    kind: type,
    nature: 'object_flow',
    direction: type === '引用/参照' ? 'association' : 'forward',
    status: 'mapped',
    evidence: 'md-atlas-data / edge:' + id,
  }));
  return { sources: [{ id: sourceId, label: '四系统概念地图', digest: atlasDigest }], nodes, edges };
}

function readTypes(audit, fields, sources) {
  const root = new URL('full-audit-20261112/', directory);
  const types = new Map();
  for (const [prefix, system, db] of [
    ['mes', '勤哲', 'CXSYSYS'],
    ['u8', '用友U8', 'UFDATA_333_2025'],
    ['kfu', 'KFU8QZ', 'KFU8QZ'],
  ]) {
    const file = prefix + '-scope-columns.ndjson';
    const bytes = readFileSync(new URL(file, root));
    const receipt = JSON.parse(readFileSync(new URL(file + '.audit.json', root), 'utf8').trim());
    const matches = audit.sources.filter((s) => s.file === file);
    const digest = sha256(bytes);
    const query = prefix + '-scope-columns.sql';
    requireValid(
      matches.length === 1 &&
        matches[0].system === prefix &&
        matches[0].sha256 === digest &&
        receipt.source === prefix &&
        receipt.status === 'succeeded' &&
        receipt.sha256 === digest &&
        receipt.queryFile === query &&
        matches[0].queryFile === query &&
        receipt.querySha256 === matches[0].querySha256 &&
        receipt.querySha256 === sha256(readFileSync(new URL('sql/' + query, root))),
      '列元数据或查询摘要不符'
    );
    const lines = bytes.toString('utf8').trim().split(/\r?\n/);
    requireValid(lines.length === receipt.count, '列元数据数量不符');
    const sourceId = 'columns-' + prefix;
    sources.push({ id: sourceId, label: system + ' 物理列结构', digest });
    for (const [i, line] of lines.entries()) {
      const row = JSON.parse(line);
      const id = fieldId(system, 'dbo.' + row.object_name, row.column_name);
      requireValid(
        row.database_name === db &&
          row.schema_name === 'dbo' &&
          ['U', 'V'].includes(row.object_type.trim()) &&
          typeof row.data_type === 'string' &&
          row.data_type.trim() &&
          !types.has(id),
        '列结构身份无效或重复'
      );
      if (system === '勤哲' && /ExcelServer/i.test(row.column_name)) continue;
      const field = fields.get(id);
      requireValid(
        field &&
          field.identity === (row.is_identity === 'True') &&
          field.computed === (row.is_computed === 'True') &&
          field.primaryKeyOrdinal === Number(row.primary_key_ordinal),
        '物理列身份或属性不符'
      );
      types.set(id, { sourceId, dataType: row.data_type, locator: file + '#' + (i + 1) });
    }
  }
  requireValid(types.size === fields.size, '物理列类型覆盖不全');
  return types;
}

function loadPhysical(sources, nodes) {
  const review = loadCatalog(path('CATALOG'));
  const base = loadFieldCatalog(path('FIELD_CATALOG'), review);
  const catalogs = [base];
  sources.push(source('review', '既有评审目录', review), source('physical', '物理字段目录', base));
  const all = new Map(base.fields);
  for (const [key, id, label] of [
    ['FIELD_ADDENDUM', 'supplement', '物理字段增补'],
    ['FIELD_EXTENSION', 'extension', '用友结构增补'],
    ['FIELD_AUDIT_EXTENSION', 'completion', '审计结构补全'],
  ]) {
    const entry = loadFieldCatalog(path(key), review, base);
    for (const [fieldId, field] of entry.fields) {
      requireValid(!all.has(fieldId), '物理字段身份重复');
      all.set(fieldId, field);
    }
    catalogs.push(entry);
    sources.push(source(id, label, entry));
  }
  const prior = catalogs.at(-1).catalog.precedingDigests;
  requireValid(
    prior?.length === catalogs.length - 1 && catalogs.slice(0, -1).every((s) => prior.includes(s.digest)),
    '物理目录摘要链不完整'
  );
  const presentation = loadPresentation(path('FIELD_PRESENTATION'), all);
  const fields = presentFields(all, presentation);
  for (const [id, f] of fields) {
    if (f.system === '勤哲' && (/^dbo\.ES/i.test(f.table) || /ExcelServer/i.test(f.name))) fields.delete(id);
  }
  const visible = [...fields.values()];
  for (const { objectKind, parentReference: origin } of visible) {
    if (!origin) continue;
    const expectedId = fieldId(origin.system, origin.table, origin.name);
    requireValid(
      objectKind === 'view' && (!origin.fieldId || (origin.fieldId === expectedId && fields.has(expectedId))),
      '视图列来源标识与物理目录不一致'
    );
  }
  const audit = loadCatalogAudit(path('CATALOG_AUDIT'), visible, presentation);
  const usage = loadFieldUsage(path('FIELD_USAGE'), visible, presentation);
  requireValid(
    usage.catalog.planDigest ===
      sha256(readFileSync(new URL('field-usage-20261113/query-plan.json', directory))),
    '使用汇总查询计划摘要不符'
  );
  sources.push(
    source('presentation', '字段显示与视图来源', presentation),
    source('audit', '结构覆盖审核', audit),
    source('usage', '物理字段使用汇总', usage)
  );
  const types = readTypes(audit.catalog, fields, sources);
  const excludedIds = new Set();
  for (const f of visible) {
    const { id, system, table, name } = f;
    const status = usage.entries.get(id).status;
    const excluded = status === 'all_empty';
    if (excluded) excludedIds.add(id);
    nodes.push({
      id,
      system,
      table,
      name,
      label: shortLabel(f.displayName) ? f.displayName : name,
      layer: 'physical',
      usage: status,
      excluded,
      ...types.get(id),
    });
  }
  const candidateFile = path('CANDIDATE_CATALOG');
  const candidates = loadCandidates(candidateFile, new Set(fields.keys()), new Set());
  requireValid(candidates.source.sha256 === catalogs[1].catalog.candidateSourceDigest, '同名候选来源不符');
  for (const target of candidates.targets) {
    requireValid(
      target.fieldId &&
        target.references.every(({ parent }) =>
          fields.has(fieldId(parent.system, parent.table, target.name))
        ),
      '同名候选端点缺失'
    );
  }
  sources.push({ id: 'same-name', label: '同名候选统计', digest: sha256(readFileSync(candidateFile)) });
  const sameName = {
    targets: candidates.targets.length,
    references: candidates.targets.reduce((n, t) => n + t.references.length, 0),
  };
  return { fields, review, base, catalogs, presentation, audit, usage, excludedIds, sameName };
}

function loadOccurrences(physical, sources, nodes) {
  const { fields, review, catalogs } = physical;
  const offline = loadOfflineCatalog(path('OFFLINE_CATALOG'), review.digest);
  const json = loadJsonCatalog(path('JSON_CATALOG'), review.digest);
  const supplement = loadJsonCatalog(path('JSON_CATALOG_ADDENDUM'), review.digest);
  const materialIds = new Set();
  let maskedLabels = 0;
  for (const [entry, sourceId, title] of [
    [offline, 'offline', '线下表单字段位置'],
    [json, 'json', '流程 JSON 字段与表单项'],
    [supplement, 'json-addendum', '流程 JSON 追加字段'],
  ]) {
    const isForm = entry === offline;
    const layer = isForm ? 'offline' : 'json';
    catalogs.push(entry);
    sources.push(source(sourceId, title, entry));
    if (!isForm)
      for (const { materialId } of entry.catalog.sources) {
        requireValid(!materialIds.has(materialId), '流程材料身份重复');
        materialIds.add(materialId);
      }
    for (const [id, f] of entry.fields) {
      requireValid(!fields.has(id), '字段目录身份冲突');
      fields.set(id, f);
      // Offline table identities contain paths. Do not publish filenames or free-form extracted text.
      const table = isForm ? 'offline-table:' + sha256(f.table).slice(0, 28) : f.table;
      requireValid(isForm || /^json-[a-zA-Z0-9:_-]+$/.test(table), '流程表标识不符');
      const named =
        (!isForm || f.extractionStatus === '表头已定位，业务含义待确认') && shortLabel(f.displayName);
      const label = named ? f.displayName : (isForm ? '表单标签 ' : '流程字段 ') + id.slice(-10);
      if (!named) maskedLabels++;
      nodes.push({
        id,
        layer,
        system: f.system,
        table,
        name: label,
        label,
        sourceId,
        excluded: false,
        usage: f.usageStatus,
        locator: 'fields/' + id,
      });
    }
  }
  const context = loadReviewContext(path('CONTEXT'), review.digest, offline, fields);
  sources.push(source('context', '跨来源结构定位', context));
  return { offline, json, context, materialCount: materialIds.size, maskedLabels };
}

function gapDescription(reason, sourceId) {
  if (reason.startsWith('既有材料')) return ['review', '既有材料未唯一定位逐字段对应或版本'];
  if (reason.startsWith('已声明视图')) return ['presentation', '视图来源列未进入本轮范围'];
  if (reason.startsWith('模板派生')) return ['context', '模板派生关系未唯一定位'];
  if (reason.startsWith('三层字段')) return ['context', '跨来源字段未唯一定位'];
  if (reason.startsWith('对象级来源')) return [sourceId, '对象级声明缺少逐字段对应'];
  return [sourceId, '原始声明未定位唯一源字段'];
}

function loadRelations(physical, occurrences, nodes, edges) {
  const { fields, review, base, catalogs, presentation, usage, excludedIds } = physical;
  const { offline, json, context } = occurrences;
  // Preserve the original digest chain and evidence fingerprints, including old field identities.
  const graph = new LineageGraph({
    fields,
    catalog: review.catalog,
    jsonCatalog: json,
    reviewContext: context,
    excludedIds,
    fieldDigest: (field) => field.catalogDigest ?? (field.supplemental ? base.digest : review.digest),
    inputDigests: {
      review: review.digest,
      json: json.digest,
      offline: offline.digest,
      context: context.digest,
      presentation: presentation.digest,
      usage: usage.digest,
      fieldCatalogs: catalogs.map((c) => c.digest),
    },
  });
  // Only the snapshot evidence classifier is used. No runtime database, manual records or approval state.
  const classifier = new LineageReview(
    graph,
    { registerCatalog() {}, current: () => [] },
    { directEvidence: true }
  );
  const origins = new Map(nodes.map((n) => [n.id, n.sourceId]));
  for (const edge of classifier.edges(true).values()) {
    const { id, source, target, kind, nature, direction } = edge;
    const refs = {
      json_form_reference: [origins.get(target), '表单项字段引用'],
      json_source_declaration: [origins.get(target), '字段来源声明'],
      derived_template_correspondence: ['context', '模板派生位置'],
      offline_json_candidate: ['context', '线下与流程字段对应候选'],
      json_system_candidate: ['context', '流程与物理列对应候选'],
      json_physical_mention: ['context', '物理列名提及'],
      view_projection: ['presentation', '视图列投影'],
      legacy_lineage_candidate: ['review', '历史字段定位候选'],
    };
    requireValid(
      Object.hasOwn(refs, kind) && origins.has(source) && origins.has(target),
      '字段关系未知或端点缺失'
    );
    const [sourceId, label] = refs[kind];
    const status = edge.confirmationBasis === 'direct_evidence' ? 'direct' : 'candidate';
    edges.push({
      id,
      source,
      target,
      kind,
      nature,
      direction,
      status,
      sourceId,
      evidence: label + ' / ' + id,
    });
  }
  const gaps = [];
  for (const [nodeId, entries] of graph.gaps) {
    requireValid(origins.has(nodeId), '待核实项端点缺失');
    for (const entry of entries) {
      const [sourceId, reason] = gapDescription(entry.reason, origins.get(nodeId));
      gaps.push({ nodeId, sourceId, reason: reason + ' / ' + entry.key.slice(0, 16) });
    }
  }
  return { gaps, lineage: classifier.summary() };
}

function assembleSources() {
  const { sources, nodes, edges } = loadAtlas();
  const physical = loadPhysical(sources, nodes);
  const occurrences = loadOccurrences(physical, sources, nodes);
  const { gaps, lineage } = loadRelations(physical, occurrences, nodes, edges);
  const { materialCount, maskedLabels } = occurrences;
  const meta = {
    usage: physical.usage.summary,
    materialCount,
    maskedLabels,
    sameName: physical.sameName,
    physicalTables: physical.audit.catalog.tables.length,
    pendingNames: physical.audit.pendingFields.length,
    lineage,
  };
  return { sources, nodes, edges, gaps, meta };
}

export async function loadSources() {
  try {
    return assembleSources();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  // The parser's message and cause can include source bytes. Discard both at this boundary.
  throw new Error('目录 JSON 格式无效，请核对本机快照');
}
