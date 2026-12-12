import { ReviewError } from '../data-lineage-review-service/store.mjs';

const uuid=/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
function text(value,max) {
  if (typeof value!=='string' || value.length>max) throw new ReviewError(400,'填写内容格式或长度无效。');
  return value.trim();
}

// The original mixed revisions stay immutable; only newly recorded governance entries use this separate item.
export async function fieldGovernance(request, context, fieldId) {
  const {store, fields,reviewDigest,lineageByField,excludedIds,readSubmission}=context;
  const field=fields.get(fieldId);
  if(!field) throw new ReviewError(404,'找不到所选字段。');
  const digest=reviewDigest(field), id='FIELD-GOV:'+field.id;
  const legacyHistory=store.history(field.id,digest).map(row=>({
    version:row.version,savedAt:row.savedAt,masterData:row.masterData,lineageNotes:row.lineageNotes,originalCompleted:row.completed
  }));
  const history=store.history(id,digest);
  const references=lineageByField.get(field.id)||[];
  const legacy=legacyHistory[0];
  const review=history[0] || (legacy ? {version:0,masterData:legacy.masterData===true,lineageNotes:legacy.lineageNotes || {},legacyVersion:legacy.version} : null);
  if(request.method==='GET') return {catalogDigest:digest,field:{id:field.id,name:field.displayName||field.name,table:field.table,system:field.system},
    references,excluded:excludedIds.has(field.id),review,history,legacyHistory};
  if(excludedIds.has(field.id)) throw new ReviewError(409,'字段已经退出当前评审范围，保留历史记录。');
  const body=await readSubmission(request);
  if(body?.catalogDigest!==digest) throw new ReviewError(409,'字段来源版本已变化，请核对最新依据。');
  if(!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<0||!uuid.test(body.submissionId)||typeof body.masterData!=='boolean')
    throw new ReviewError(400,'提交版本或待认定标记无效。');
  if(!body.lineageNotes || Array.isArray(body.lineageNotes) || typeof body.lineageNotes!=='object') throw new ReviewError(400,'取值说明格式无效。');
  const referenceIds=new Set(references.map(ref=>ref.id));
  const lineageNotes={};
  for(const [key,value] of Object.entries(body.lineageNotes)) {
    if(!referenceIds.has(key)||!value) throw new ReviewError(409,'字段的取值依据已变化。');
    lineageNotes[key]={writeRule:text(value.writeRule,2000),changeRule:text(value.changeRule,2000)};
  }
  // Omitting an already tracked reference must not erase its prior notes.
  for(const key of Object.keys(review?.lineageNotes||{})) {
    if(!Object.hasOwn(lineageNotes,key)) throw new ReviewError(409,'提交缺少已有取值说明，请核对后保存。');
  }
  const reviewer=text(body.reviewer,100);
  if(!reviewer) throw new ReviewError(400,'请填写记录人。');
  return {review:store.save(id,{...body,record:{reviewer,masterData:body.masterData,lineageNotes}},digest)};
}

export function governanceExport({store}) {
  const architectureHistory=[],relationHistory=[],fieldHistory=[],itemHistory=[],legacyFieldHistory=[];
  for(const event of store.db.prepare('SELECT catalog_digest,item_id,version,saved_at,record FROM review_events ORDER BY catalog_digest,item_id,version').iterate()) {
    const record=JSON.parse(event.record);
    const identity={catalogDigest:event.catalog_digest,itemId:event.item_id,version:event.version,savedAt:event.saved_at};
    if(event.item_id.startsWith('ARCH:')) architectureHistory.push({...record,...identity});
    else if(event.item_id.startsWith('REL-')) relationHistory.push({...record,...identity});
    else if(event.item_id.startsWith('FIELD-GOV:')) fieldHistory.push({...record,...identity});
    else if(Object.hasOwn(record,'matrix')||Object.hasOwn(record,'positionSelections')||Object.hasOwn(record,'masterData')||Object.hasOwn(record,'lineageNotes')) {
      legacyFieldHistory.push({...identity,masterData:record.masterData,lineageNotes:record.lineageNotes,originalCompleted:record.completed});
    } else itemHistory.push({...record,...identity});
  }
  return {format:'data-map-governance-export-v1',exportedAt:new Date().toISOString(),architectureHistory,relationHistory,fieldHistory,itemHistory,legacyFieldHistory,
    desktopAtlasExport:'/api/atlas/export',lineageGraphExport:'/api/lineage/export'};
}
