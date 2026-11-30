import { isContainer, natures, traceForScope } from './model.mjs';

export const levelNames = new Map([['field','字段级'], ['table','表级'], ['system','系统级']]);
export const relationLabel = r => r.systemPair ? (r.source===r.target?'系统内关系':'系统间关系') : natures.get(r.nature);

export function scopeModel(full, id) {
  const scope=full.scopes.get(id);
  if (!scope) return full;
  const elements=new Map(), relations=new Map(), systems=new Map();
  function include(key) {
    if (elements.has(key)) return;
    const e=full.elements.get(key);
    elements.set(key,e); systems.set(e.systemId,full.systems.get(e.systemId));
    if (e.tableId) include(e.tableId);
    for (const owner of e.ownerIds || []) include(owner);
  }
  for (const key of scope.elementIds) include(key);
  for (const key of scope.relationIds) {
    const r=full.relations.get(key), trace=traceForScope(scope,r);
    relations.set(key,trace===r.rowTrace ? r : {...r,rowTrace:trace});
    include(r.source); include(r.target);
  }
  const gapsByTable=new Map();
  for (const gap of scope.gaps || []) {
    include(gap.tableId);
    if (!gapsByTable.has(gap.tableId)) gapsByTable.set(gap.tableId,[]);
    gapsByTable.get(gap.tableId).push(gap);
  }
  return {...full,elements,relations,systems,gapsByTable,tablePositions:scope.tablePositions};
}

// A view is disposable. Membership refers to source relation IDs, never to inferred higher-level facts.
export function project(model, level, {combineSystemPairs=false}={}) {
  if (level === 'field') return { ...model, level };
  if (!levelNames.has(level)) throw new Error('未知的上卷层级。');
  const elements = new Map();
  if (level === 'table') {
    for (const row of model.elements.values()) if (isContainer(row)) elements.set(row.id, row);
  } else {
    for (const s of model.systems.values()) {
      elements.set(s.id, { id:s.id, name:s.name, code:s.code, kind:s.kind, type:'system', systemId:s.id });
    }
  }
  const relations = new Map(), groupByRelation = new Map();
  const parentKey = level === 'table' ? 'tableId' : 'systemId';
  const systemPair=level==='system' && combineSystemPairs;
  for (const record of model.relations.values()) {
    let source = model.elements.get(record.source)[parentKey], target = model.elements.get(record.target)[parentKey];
    let direction = systemPair ? undefined : record.direction;
    if (direction === 'reverse') {
      [source,target] = [target,source];
      direction = 'forward';
    }
    if (systemPair || direction === 'association' || direction === 'unspecified') {
      if (source > target) [source,target] = [target,source];
    }
    const nature=systemPair ? undefined : record.nature;
    const id = JSON.stringify([level, source, target, direction, nature]);
    if (!relations.has(id)) relations.set(id, { id, source, target, direction, nature, systemPair,
      members:[], counts:{candidate:0, confirmed:0} });
    const group = relations.get(id);
    group.members.push(record.id);
    if (!model.businessRelations || model.businessRelations.has(record.id)) group.counts[record.status]++;
    else group.hasTraceKeys=true;
    groupByRelation.set(record.id,id);
  }
  return { level, elements, relations, groupByRelation, systems:model.systems, departments:model.departments, gapsByTable:model.gapsByTable,
    tablePositions:level==='table' ? model.tablePositions : undefined,
    systemOrder:model.data.systems.map(s=>s.id) };
}

export function selectionAt(model, view, anchor) {
  if (!anchor) return [];
  if (anchor.relation) {
    return [...new Set(anchor.members.map(id => view.level === 'field' ? id : view.groupByRelation.get(id)))].filter(id => view.relations.has(id));
  }
  const e = anchor.element;
  if (view.level === 'system') return [e.systemId];
  if (e.type === 'system') {
    const children = [...view.elements.values()].filter(row => row.systemId === e.systemId);
    return children.filter(row => row.type !== 'field').map(row => row.id);
  }
  if (view.level === 'field' || isContainer(e)) return [e.id];
  if (e.type === 'field') return [e.tableId];
  const owned = [...model.elements.values()].filter(row => row.ownerIds?.includes(e.id));
  return [...new Set(owned.map(row => row.tableId || row.id))];
}
