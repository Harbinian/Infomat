import {isContainer} from './model.mjs';

const controlKinds=new Set(['勤哲系统字段','模板字段配置','系统配置','工作流节点配置','工作流路线配置','系统枚举字典']);
const lowerCaseIds=new Set(['u8autoid','iaoids','iimid','forecastdid','icurpartid','iflowid','modid','sodid','localeid','iproorderid','iorderdid','body_outid']);
const templateTables=/^ES_(?:v_)?(?:Tmp|Rtfs|Rtts|Rules|RuleFill|RuleNewCase|URuleFillRt|URuleFill|RuleUpd|DataTable|DataField|WftFld|RTF_STD|FillStd|WftDeadline)$/i;
const key=(system,table,code)=>JSON.stringify([system,table.replace(/^dbo\./i,'').toLowerCase(),code.toLowerCase()]);

export function excludedBusinessFields(model) {
  const inventory=new Map();
  for (const row of model.data.inputInventory?.rows || []) {
    if (row.layer==='物理列' && row.code) inventory.set(key(row.system,row.table,row.code),row);
  }
  const excluded=new Map();
  for (const field of model.elements.values()) {
    if (field.type!=='field') continue;
    const table=model.elements.get(field.tableId);
    if (!isContainer(table)) continue;
    const code=field.code || '', system=model.systems.get(field.systemId).name;
    const tableName=(table.code || table.name).replace(/^dbo\./i,'');
    const row=table.type==='table' ? inventory.get(key(system,tableName,code)) : undefined;
    let reason;
    if (row?.usageStatus==='all_empty' || field.excluded===true) reason='全空字段';
    else if (controlKinds.has(row?.kind) || /^ExcelServer/i.test(code) ||
      (system==='勤哲' && templateTables.test(tableName)) ||
      /^(?:timestamp|rowversion)$/i.test(field.dataType || '') ||
      /^(?:dufts|ufts|rowversion|LockInServer|SetNStateInServer|CommitByDataWriter|LockDeleteInServer)$/i.test(code)) reason='系统控制字段';
    else if (/^(?:id|guid)$/i.test(code) || /(?:Id|ID|Guid|GUID)s?(?:Dest)?$/.test(code) ||
      lowerCaseIds.has(code.toLowerCase()) || /主键|外键|内码/.test(code) || field.dataType?.toLowerCase()==='uniqueidentifier') reason='ID 类字段';
    if (reason) excluded.set(field.id,reason);
  }
  return excluded;
}

// Keep the original dataset, review states and scope membership available for evidence drill-down.
export function businessScope(scope,excluded) {
  const elements=new Map(scope.elements), relations=new Map(), hiddenTables=new Set();
  for (const e of scope.elements.values()) if (excluded.has(e.id)) {
    elements.delete(e.id); hiddenTables.add(e.tableId);
  }
  for (const e of elements.values()) if (e.tableId) hiddenTables.delete(e.tableId);
  for (const id of hiddenTables) if (!scope.gapsByTable?.has(id)) elements.delete(id);
  for (const [id,r] of scope.relations) if (elements.has(r.source) && elements.has(r.target)) relations.set(id,r);
  return {...scope,elements,relations};
}

export function withSampleKeys(business,scope) {
  const elements=new Map(business.elements), relations=new Map(business.relations);
  for (const [id,r] of scope.relations) {
    if (relations.has(id) || !r.rowTrace) continue;
    relations.set(id,r);
    for (const fieldId of [r.source,r.target]) {
      const field=scope.elements.get(fieldId);
      elements.set(fieldId,field); elements.set(field.tableId,scope.elements.get(field.tableId));
    }
  }
  return {...business,elements,relations,businessRelations:business.relations};
}

// Project one hop from the original selections. A newly included endpoint is not a new starting point.
function neighborhood(model,fieldIds,table) {
  const elements=new Map(), relations=new Map();
  const include=e=>{
    if (elements.has(e.id)) return;
    elements.set(e.id,e);
    if (e.tableId) include(model.elements.get(e.tableId));
    for (const owner of e.ownerIds || []) include(model.elements.get(owner));
  };
  if (table) include(table);
  for (const id of fieldIds) {
    const field=model.elements.get(id);
    if (field?.type==='field') include(field);
  }
  for (const r of model.relations.values()) {
    if (!fieldIds.has(r.source) && !fieldIds.has(r.target)) continue;
    include(model.elements.get(r.source)); include(model.elements.get(r.target)); relations.set(r.id,r);
  }
  const systemIds=new Set([...elements.values()].map(e=>e.systemId));
  return {...model,elements,relations,systems:new Map([...model.systems].filter(([id])=>systemIds.has(id)))};
}

export function fieldNeighborhood(model,fieldIds) {
  return {...neighborhood(model,fieldIds),pickedFields:fieldIds};
}

export function tableNeighborhood(model,tableId,fieldId) {
  const table=model.elements.get(tableId);
  if (!isContainer(table)) return model;
  const fields=new Set([...model.elements.values()].filter(e=>e.tableId===tableId && (!fieldId || e.id===fieldId)).map(e=>e.id));
  return neighborhood(model,fields,table);
}
