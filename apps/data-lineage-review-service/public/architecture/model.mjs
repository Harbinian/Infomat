export const types = new Map([['table', '数据表'], ['field', '字段'], ['owner', '数据责任方'], ['document', '业务资料']]);
export const isContainer = row => row?.type === 'table' || row?.type === 'document';
export const natures = new Map([
  ['value_flow', '取值传递'], ['correspondence', '字段对应'], ['structural_projection', '结构投影'],
  ['validation_reference', '核验依据'], ['unspecified', '性质待核对'],
]);
export const directions = new Map([['forward', 'A → B'], ['reverse', 'B → A'], ['association', '无向关联'], ['unspecified', '方向待核对']]);
export const statuses = new Map([['candidate', '候选'], ['confirmed', '已确认']]);
const collections = ['departments', 'systems', 'elements', 'relations'];
const text = value => typeof value === 'string' && value.trim().length > 0;
export function traceForScope(scope,relation) {
  return relation && (Object.hasOwn(scope?.rowTraces || {},relation.id) ? scope.rowTraces[relation.id] : relation.rowTrace);
}
function requireValue(test, message) { if (!test) throw new Error(message); }
function header(data) {
  requireValue(data?.schemaVersion === 1, '只支持 schemaVersion 为 1 的架构文件。');
  requireValue(text(data.datasetId) && text(data.name), '请填写数据集标识 datasetId 和名称 name。');
}
function index(rows, key, label) {
  requireValue(Array.isArray(rows), key + ' 必须是数组。');
  const result = new Map();
  for (const row of rows) {
    requireValue(text(row?.id) && !result.has(row.id), label + '标识缺失或重复：' + (row?.id ?? '空'));
    result.set(row.id, row);
  }
  return result;
}
export function inventoryKey({system,table,code,name,workbookCheck}) {
  if (workbookCheck) return JSON.stringify([system,table,'workbook',workbookCheck]);
  return JSON.stringify(code ? [system,table,code] : [system,table,'',name]);
}

export function readModel(data) {
  header(data);
  if (data.inputInventory !== undefined) {
    const inv=data.inputInventory, refs=inv?.sources;
    requireValue(refs && typeof refs==='object' && !Array.isArray(refs) &&
      Object.values(refs).every(s=>text(s?.path) && /^[a-f\d]{64}$/i.test(s.sha256)) &&
      Array.isArray(inv.rows) && inv.rows.every(row=>row && ['system','table','name','kind','layer'].every(k=>text(row[k])) &&
        typeof row.code==='string' && typeof row.approval==='boolean' && (!row.form || text(row.form)) &&
        (row.workbookCheck===undefined || text(row.workbookCheck)) &&
        (row.businessMethod===undefined || (text(row.businessMethod) && text(row.businessName) && typeof row.businessRole==='string')) &&
        (row.usageStatus===undefined || ['has_values','all_empty','unknown'].includes(row.usageStatus)) &&
        (row.databaseDefault===undefined || text(row.databaseDefault)) &&
        (row.hasDatabaseDefault===undefined || (typeof row.hasDatabaseDefault==='boolean' && (row.hasDatabaseDefault || row.databaseDefault===undefined))) &&
        (row.contextTables===undefined || (Array.isArray(row.contextTables) && row.contextTables.every(text))) &&
        (!row.metadata || Object.hasOwn(refs,row.metadata)) && Array.isArray(row.proofs) && row.proofs.every(p=>
          p && Object.hasOwn(refs,p.source) && text(p.locator) && text(p.detail))),
      '填写与审批清单的字段、证据或出处无效。');
    const physicalFields=new Set(inv.rows.filter(r=>r.layer==='物理列' && r.code).map(r=>JSON.stringify([r.system,r.table,r.code])));
    for(const r of inv.rows){
      if(r.physicalField===undefined)continue;
      requireValue(physicalFields.has(JSON.stringify(r.physicalField)), '表单项引用的物理列未收录：'+r.table+'.'+r.name);
    }
    if(inv.stages!==undefined){
      const objects=new Set(inv.rows.map(row=>row.system+' / '+row.table));
      for(const stage of index(inv.stages,'stages','填写环节').values()){
        requireValue(text(stage.name) && Array.isArray(stage.objects) && stage.objects.length>0 &&
          stage.objects.every(key=>objects.has(key)), '填写环节须指向已收录的表单或表：'+stage.id);
      }
    }
  }
  const departments = index(data.departments, 'departments', '部门');
  const systems = index(data.systems, 'systems', '系统');
  const elements = index(data.elements, 'elements', '元素');
  const relations = index(data.relations, 'relations', '关系');
  const inventoryObjects=new Set((data.inputInventory?.rows ?? []).map(row=>row.system+' / '+row.table));
  const scopes = index(data.scopes === undefined ? [] : data.scopes, 'scopes', '浏览范围');
  const scopedTraces=new Map();
  if (data.defaultView!==undefined) {
    requireValue(data.defaultView && scopes.has(data.defaultView.scopeId) && ['system','table','field'].includes(data.defaultView.level),
      '默认视图须指定已收录的浏览范围和层级。');
  }
  for (const s of scopes.values()) {
    requireValue(text(s.name) && (s.note == null || text(s.note)) &&
      Array.isArray(s.elementIds) && s.elementIds.every(id=>elements.has(id)) &&
      Array.isArray(s.relationIds) && s.relationIds.every(id=>relations.has(id)), '浏览范围含无效名称或引用：' + s.id);
    if (s.rowTraces!==undefined) {
      requireValue(s.rowTraces && typeof s.rowTraces==='object' && !Array.isArray(s.rowTraces),'范围样本格式无效：'+s.id);
      for (const [id,trace] of Object.entries(s.rowTraces)) {
        requireValue(s.relationIds.includes(id),'范围样本的关系未纳入当前范围：'+id);
        if (!scopedTraces.has(id)) scopedTraces.set(id,[]);
        scopedTraces.get(id).push(trace);
      }
    }
    if (s.gaps !== undefined) {
      requireValue(Array.isArray(s.gaps) && s.gaps.every(g=>elements.get(g?.tableId)?.type==='table' &&
        text(g.title) && text(g.detail) && (g.evidence===undefined || (Array.isArray(g.evidence) && g.evidence.length>0 &&
          g.evidence.every(ref=>ref && text(ref.title) && text(ref.detail) && text(ref.source))))),
        '依据缺口须指向数据表，并填写标题、说明及所附核查材料的出处：' + s.id);
    }
    if (s.tablePositions !== undefined) {
      const included = new Set(s.elementIds);
      for (const id of s.relationIds) {
        const r = relations.get(id);
        included.add(elements.get(r.source)?.tableId);
        included.add(elements.get(r.target)?.tableId);
      }
      requireValue(s.tablePositions && !Array.isArray(s.tablePositions) && typeof s.tablePositions === 'object' &&
        [...included].filter(id=>isContainer(elements.get(id))).every(id=>Object.hasOwn(s.tablePositions,id)) &&
        Object.entries(s.tablePositions).every(([id,p])=>included.has(id) && isContainer(elements.get(id)) &&
          Array.isArray(p) && p.length===2 && p.every(n=>Number.isFinite(n) && Math.abs(n)<=100)),
        '表级布局须逐项定位范围内的表：'+s.id);
    }
  }
  requireValue(data.scopeNote == null || text(data.scopeNote), '范围说明须为文本。');
  const colors = new Set();
  for (const d of departments.values()) {
    requireValue(text(d.name) && /^#[\da-f]{6}$/i.test(d.color), '部门名称或六位色值无效：' + d.id);
    const key = d.color.toLowerCase();
    requireValue(!colors.has(key) && key !== '#8392a5', '请为每个部门使用独立色值，灰色 #8392a5 保留给待补部门。');
    colors.add(key);
  }
  for (const s of systems.values()) requireValue(text(s.name) && (s.code == null || text(s.code)), '系统名称或代号格式无效：' + s.id);
  for (const e of elements.values()) {
    if(e.inventoryObject!==undefined)requireValue(e.type==='document' && inventoryObjects.has(e.inventoryObject),
      '业务资料的填写依据须引用已收录的表单：'+e.id);
    requireValue(text(e.name) && types.has(e.type) && systems.has(e.systemId), '元素名称、类型或所属系统无效：' + e.id);
    requireValue(e.departmentId == null || departments.has(e.departmentId), '找不到元素引用的部门：' + e.id);
    if (e.type === 'field') {
      const parent = elements.get(e.tableId);
      requireValue(isContainer(parent) && parent.systemId === e.systemId, '字段必须引用同一区域的数据表或业务资料：' + e.id);
    } else requireValue(e.tableId == null, '只有字段可指定 tableId：' + e.id);
    if (e.ownerIds !== undefined) {
      requireValue(e.type !== 'owner' && Array.isArray(e.ownerIds) && new Set(e.ownerIds).size === e.ownerIds.length &&
        e.ownerIds.every(id => elements.get(id)?.type === 'owner'), '数据责任方引用无效：' + e.id);
    }
    for (const k of ['code', 'dataType', 'note']) requireValue(e[k] == null || text(e[k]), '元素属性格式有误：' + e.id + ' / ' + k);
    if (e.reviewReferences !== undefined) {
      requireValue(Array.isArray(e.reviewReferences) && e.reviewReferences.every(ref =>
        text(ref?.title) && text(ref.detail) && text(ref.source)), '核对材料须填写标题、说明和出处：' + e.id);
    }
  }
  const inputFields=new Set((data.inputInventory?.rows || []).filter(row=>row.code)
    .map(row=>JSON.stringify([row.system,row.table,row.code])));
  const reviewItems=new Map();
  for (const row of data.inputInventory?.rows ?? []) {
    const key=inventoryKey(row);
    reviewItems.set(key,reviewItems.has(key)?null:row);
  }
  function validateCrossChecks(links,relationId) {
    if (links===undefined) return;
    requireValue(Array.isArray(links) && links.every(link=>{
      const scope=scopes.get(link?.scopeId);
      const other=traceForScope(scope,relations.get(link?.relationId));
      return text(link?.label) && text(link.rowKey) && scope?.relationIds.includes(link.relationId) &&
        Array.isArray(other?.rows) && other.rows.some(sample=>sample?.key===link.rowKey);
    }), '行级对照须指向指定范围内已有的样本行：'+relationId);
  }
  for (const r of relations.values()) {
    requireValue([r.source, r.target].every(id => elements.get(id)?.type === 'field') && r.source !== r.target, '关系两端须引用两个不同字段：' + r.id);
    requireValue(natures.has(r.nature) && directions.has(r.direction) && statuses.has(r.status), '关系性质、方向或状态无效：' + r.id);
    requireValue(r.evidence == null || text(r.evidence), '关系依据须为文本：' + r.id);
    const traces=scopedTraces.get(r.id) || [];
    if (r.rowTrace!==undefined) traces.push(r.rowTrace);
    for (const t of traces) {
      requireValue(t && ['date','parentKey','referenceKey','childKey','parentLabel','childLabel','condition'].every(k=>text(t[k])) &&
        Array.isArray(t.sources) && t.sources.length && t.sources.every(text) && Array.isArray(t.rows) && t.rows.length,
        '行级样本须填写字段、条件、归档日期和出处：'+r.id);
      requireValue(t.recordKey===undefined || text(t.recordKey),'行级样本的来源记录标识字段无效：'+r.id);
      if (t.relatedScopes!==undefined) {
        requireValue(Array.isArray(t.relatedScopes) && t.relatedScopes.every(link=>link && text(link.label) && scopes.has(link.scopeId)),
          '行级样本关联的表级范围无效：'+r.id);
      }
      const parents=new Set(), children=new Map();
      for (const row of t.rows) {
        validateCrossChecks(row?.crossChecks,r.id);
        requireValue(text(row?.key) && text(row.label) && !parents.has(row.key) && Array.isArray(row.matches),
          '行级样本的来源行无效或重复：'+r.id);
        requireValue(row.note===undefined || text(row.note),'行级样本说明无效：'+r.id);
        parents.add(row.key);
        const lookup=row.lookupValue ?? row.key, localChildren=new Set();
        requireValue(row.lookupValue===undefined || (text(row.lookupValue) && text(t.recordKey)), '行级样本的匹配值或来源记录标识字段无效：'+r.id);
        for (const match of row.matches) {
          requireValue(text(match?.id) && !localChildren.has(match.id) && (!children.has(match.id) || children.get(match.id)===lookup) &&
            text(match.label) && match.reference===lookup && (match.detail===undefined || text(match.detail)),
            '行级样本的明细标识重复或引用不符：'+r.id);
          localChildren.add(match.id); children.set(match.id,lookup);
          validateCrossChecks(match.crossChecks,r.id);
          if (match.reviewInputs!==undefined) {
            requireValue(Array.isArray(match.reviewInputs) && match.reviewInputs.length>0 &&
              match.reviewInputs.every(ref=>ref && (text(ref.code) && ref.name===undefined || text(ref.name) && ref.code===undefined) &&
                reviewItems.get(inventoryKey(ref))?.proofs.length) &&
              new Set(match.reviewInputs.map(inventoryKey)).size===match.reviewInputs.length,
              '办理依据须唯一对应清单中有来源的字段或表单项目：'+r.id);
          }
          if (match.observations !== undefined) {
            const o=match.observations;
            requireValue(o && text(o.title) && text(o.source) && (!o.note || text(o.note)) &&
              Array.isArray(o.fields) && o.fields.length && o.fields.every(f=>f && text(f.label) && text(f.value) &&
                (f.inputField===undefined ? relations.has(f.relationId) && scopes.get(f.scopeId)?.relationIds.includes(f.relationId) :
                  f.relationId===undefined && f.scopeId===undefined && inputFields.has(JSON.stringify(f.inputField)))),
              '明细字段的归档值、出处或下钻关系无效：'+r.id);
          }
        }
      }
      if (t.follow!==undefined) {
        requireValue(Array.isArray(t.follow) && t.follow.every(step=>{
          const next=traceForScope(scopes.get(step?.scopeId),relations.get(step?.relationId));
          if (!next || !Array.isArray(next.rows) || !text(step.label) || !scopes.get(step.scopeId)?.relationIds.includes(step.relationId)) return false;
          const keys=new Set(next.rows.map(row=>row.key));
          return [...children.keys()].every(id=>keys.has(id));
        }), '行级下钻的目标关系或明细标识无效：'+r.id);
      }
    }
  }
  return { data, departments, systems, elements, relations, scopes };
}

// Property order is immaterial when a previously loaded record is supplied again.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
export function extendModel(current, patch) {
  header(patch);
  requireValue(patch.datasetId === current.data.datasetId, '追加文件须属于当前数据集。其他数据集请使用“打开文件”。');
  const next = { ...current.data };
  if (patch.defaultView!==undefined) {
    requireValue(!next.defaultView || JSON.stringify(canonical(next.defaultView))===JSON.stringify(canonical(patch.defaultView)),
      '默认视图冲突，请核对完整文件后重新打开。');
    next.defaultView=patch.defaultView;
  }
  if (patch.inputInventory!==undefined) {
    requireValue(next.inputInventory===undefined || JSON.stringify(canonical(next.inputInventory))===JSON.stringify(canonical(patch.inputInventory)),
      '填写与审批清单存在冲突，请核对完整文件后重新打开。');
    next.inputInventory=patch.inputInventory;
  }
  const keys = current.data.scopes !== undefined || patch.scopes !== undefined ? [...collections,'scopes'] : collections;
  for (const key of keys) {
    const merged = new Map(current[key]);
    for (const [id, row] of index(patch[key] === undefined ? [] : patch[key], key, key)) {
      requireValue(!merged.has(id) || JSON.stringify(canonical(merged.get(id))) === JSON.stringify(canonical(row)),
        '已有标识的内容冲突：' + id + '。请核对完整文件后重新打开。');
      merged.set(id, row);
    }
    next[key] = [...merged.values()];
  }
  return readModel(next);
}

export function fromTrace(trace) {
  const systems = new Map(), elements = new Map();
  for (const f of trace.nodes) {
    const systemId = JSON.stringify(['system', f.system]);
    const tableId = JSON.stringify(['table', f.system, f.table, f.materialId || '', f.sourceFile || '', f.sourceSha256 || '']);
    systems.set(systemId, { id: systemId, name: f.system });
    elements.set(tableId, { id: tableId, name: f.tableLabel, code: f.table, type: 'table', systemId });
    elements.set(f.id, { id: f.id, name: f.label, code: f.technicalName, type: 'field', systemId, tableId,
      catalogDigest: f.catalogDigest, excluded: f.excluded, sourceFile: f.sourceFile, sourceLocation: f.sourceLocation, sourcePointer: f.sourcePointer });
  }
  return readModel({
    schemaVersion: 1, datasetId: 'trace-' + trace.basisDigest, name: '字段追溯 · ' + trace.root.label,
    systems: [...systems.values()], elements: [...elements.values()], departments: [],
    relations: trace.edges.map(({ id, source, target, nature, direction, status, assertion, review }) =>
      ({ id, source, target, nature, direction, status, evidence: review?.evidence || assertion })),
  });
}
