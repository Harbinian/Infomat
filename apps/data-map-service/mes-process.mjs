import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const snapshotSchema = 'mes-process-map-v1';
export const digest = value => createHash('sha256').update(value).digest('hex');
export const catalogVersionParts = [
  ['fieldCatalogDigest', 'REVIEW_FIELD_CATALOG_PATH'],
  ['fieldAddendumDigest', 'REVIEW_FIELD_ADDENDUM_PATH'],
  ['fieldExtensionDigest', 'REVIEW_FIELD_EXTENSION_PATH'],
  ['fieldAuditExtensionDigest', 'REVIEW_FIELD_AUDIT_EXTENSION_PATH']
];
export const catalogVersion = parts => digest(JSON.stringify(parts));

const physicalKey = ({ system, table, column, name }) => JSON.stringify([system, table, column ?? name]);
const fieldSpecs = [
  ['OBJ-02', '生产任务单_主表', '生产编号', ['ACT-02'], ['EV-08', 'EV-20']],
  ['OBJ-05', '产品制造大纲流转卡_主表', '类别质量编号', ['ACT-04'], ['EV-22']],
  ['OBJ-06', '生产工序信息_主表', '工序状态', ['ACT-09', 'ACT-10'], ['EV-04', 'EV-08']],
  ['OBJ-06', '生产工序信息_主表', '工序工时明细主键', ['ACT-09'], ['EV-08', 'EV-24']],
  ['OBJ-07', '单工序检验_主表', '检验意见', ['ACT-09', 'ACT-17'], ['EV-08', 'EV-25']],
  ['OBJ-07', '单工序检验_主表', '合格数量', ['ACT-09', 'ACT-17'], ['EV-08', 'EV-25']]
];

export const fieldSources = fieldSpecs.map(([object, table, column, behaviors, evidence]) => ({
  object, system: '勤哲', table: 'dbo.' + table, column, behaviors, evidence
}));

const text = value => typeof value === 'string' ? value : '';
const refs = value => text(value).split('、').filter(Boolean);
const sha256 = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const modelVersion = value => typeof value === 'string' && /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/.test(value);

function project(model, key, columns) {
  const sheet = model.layers?.[key];
  if (!Array.isArray(sheet?.columns) || !Array.isArray(sheet.rows)) throw new Error('业务底稿缺少工作表 ' + key);
  const indexes = Object.entries(columns).map(([name, title]) => [name, sheet.columns.indexOf(title)]);
  if (indexes.some(([, index]) => index < 0)) throw new Error('工作表列与模型版本不匹配 ' + key);
  return sheet.rows.map(row => {
    if (!Array.isArray(row) || row.length !== sheet.columns.length) throw new Error('工作表行与列不一致 ' + key);
    return Object.fromEntries(indexes.map(([name, index]) => [name, name === 'evidence' ? refs(row[index]) : text(row[index])]));
  });
}

export function prepareSnapshot(model, sourceWorkbookSha256, catalog, directoryDigest) {
  if (!sha256(sourceWorkbookSha256) || sourceWorkbookSha256 !== model.source_workbook_sha256) {
    throw new Error('JSON 对应的底稿摘要与 Excel 文件不一致');
  }
  const behaviors = project(model, 'behaviors', {
    id:'行为编号', title:'业务行为', role:'实际操作角色', trigger:'触发方式', prerequisite:'前置条件',
    input:'输入与定位', action:'动作及数据变化', outcome:'完成可见信号', next:'后续走向',
    scope:'适用范围', status:'核验状态', evidence:'证据编号'
  });
  const flows = project(model, 'flow', {
    id:'关系编号', from:'前序行为', to:'后续行为', kind:'关系类型', condition:'条件与路径', status:'核验状态', evidence:'证据编号'
  });
  const objects = project(model, 'logical_objects', {
    id:'对象编号', title:'业务对象', grain:'记录粒度', key:'业务标识与关键键', lifecycle:'生命周期',
    table:'主要物理表或对象', evidence:'证据编号'
  });
  const uses = project(model, 'behavior_data', {
    id:'映射编号', behavior:'行为编号', object:'对象编号', kind:'使用方式', note:'数据变化线索', status:'核验状态', evidence:'证据编号'
  });
  const handoff = project(model, 'handoff', {
    id:'事件编号', title:'核对事件', note:'观察与限定', status:'核验状态', evidence:'证据编号'
  });
  const indexed = new Map();
  for (const item of catalog) {
    const key = physicalKey(item);
    const matches = indexed.get(key) ?? new Map();
    matches.set(item.id, item);
    indexed.set(key, matches);
  }
  const fields = fieldSources.map(source => {
    const matches = [...(indexed.get(physicalKey(source))?.values() ?? [])];
    const record = matches.length === 1 ? matches[0] : null;
    const state = matches.length > 1 ? 'ambiguous' : record && !record.excluded ? 'linked' : 'missing';
    return { ...source, fieldId:record?.id ?? null, catalogDigest:record?.catalogDigest ?? null, state };
  });
  const usedEvidence = new Set([...behaviors, ...flows, ...objects, ...uses, ...handoff, ...fields].flatMap(row => row.evidence));
  const evidence = project(model, 'evidence', {id:'证据编号', title:'证据', category:'来源类别', note:'适用说明'})
    .filter(row => usedEvidence.has(row.id));
  const payload = { schema:snapshotSchema, version:model.model_version, workbookSha256:sourceWorkbookSha256,
    directoryDigest, behaviors, flows, objects, uses, handoff, fields, evidence };
  const snapshot = { ...payload, snapshotSha256:digest(JSON.stringify(payload)) };
  validateSnapshot(snapshot);
  return snapshot;
}

export function validateSnapshot(snapshot) {
  const { snapshotSha256, ...payload } = snapshot;
  if (payload.schema !== snapshotSchema || !modelVersion(payload.version) || !sha256(payload.workbookSha256) ||
      !sha256(payload.directoryDigest) || snapshotSha256 !== digest(JSON.stringify(payload))) {
    throw new Error('MES 业务流快照的版本或摘要无效');
  }
  const index = rows => {
    if (!Array.isArray(rows) || !rows.length) throw new Error('MES 业务流快照缺少数据');
    const ids = new Set(rows.map(row => row.id));
    if (ids.size !== rows.length || ids.has('') || ids.has(undefined)) throw new Error('MES 业务流快照的编号无效');
    return ids;
  };
  const behaviors = index(payload.behaviors), objects = index(payload.objects), evidence = index(payload.evidence);
  index(payload.flows);
  index(payload.uses);
  index(payload.handoff);
  if (payload.flows.some(row => !behaviors.has(row.from) || !behaviors.has(row.to)) ||
      payload.uses.some(row => !behaviors.has(row.behavior) || !objects.has(row.object))) {
    throw new Error('MES 业务流快照的关系端点无效');
  }
  for (const row of payload.fields) {
    if (!objects.has(row.object) || !row.behaviors.every(behavior =>
      payload.uses.some(use => use.behavior === behavior && use.object === row.object)) ||
      (row.state === 'linked' && (!/^FIELD-[a-f0-9]{64}$/.test(row.fieldId) || !sha256(row.catalogDigest)))) {
      throw new Error('MES 字段绑定的行为或物理字段编号无效');
    }
  }
  for (const row of [...payload.behaviors, ...payload.flows, ...payload.objects, ...payload.uses, ...payload.fields, ...payload.handoff]) {
    if (!row.evidence.every(id => evidence.has(id))) throw new Error('MES 业务流快照的证据引用无效');
  }
}

export async function loadMesProcess(file, { fields, excludedIds, reviewDigest, directoryDigest }) {
  const snapshot = JSON.parse(await readFile(file, 'utf8'));
  validateSnapshot(snapshot);
  const byPhysical = new Map();
  const wanted = new Set(snapshot.fields.map(physicalKey));
  for (const item of fields.values()) {
    const key = physicalKey(item);
    if (!wanted.has(key)) continue;
    const matches = byPhysical.get(key) ?? [];
    matches.push(item);
    byPhysical.set(key, matches);
  }
  const checkedFields = snapshot.fields.map(binding => {
    const matches = byPhysical.get(physicalKey(binding)) ?? [];
    const current = matches[0];
    let state = binding.state;
    if (matches.length > 1) state = 'ambiguous';
    else if (!current || excludedIds.has(current.id)) state = 'missing';
    else if (directoryDigest !== snapshot.directoryDigest || current.id !== binding.fieldId ||
        reviewDigest(current) !== binding.catalogDigest || binding.state !== 'linked') state = 'directory_changed';
    return { ...binding, state };
  });
  const model = { ...snapshot, fields:checkedFields };
  const byBehavior = new Map(model.behaviors.map(row => [row.id, row]));
  return {
    model,
    forField(id) {
      const binding = checkedFields.find(row => row.fieldId === id);
      if (!binding) return [];
      return binding.behaviors.map(behavior => ({
        behavior, title:byBehavior.get(behavior).title, object:binding.object, state:binding.state
      }));
    }
  };
}
