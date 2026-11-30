import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

/** A checked source inventory controls browsing scope, never approval or material identity. */
export function loadReviewRound(file) {
  if (!file) return null;
  const bytes=readFileSync(file),catalog=JSON.parse(bytes.toString('utf8'));
  if(catalog.format!=='review-material-round-v1'||!catalog.label||!catalog.sourceRoot||!catalog.capturedAt||!Array.isArray(catalog.files)||
    catalog.files.some(item=>!item.sourcePath||!item.relativePath||!item.department||!/^[a-f0-9]{64}$/.test(item.sha256))||
    new Set(catalog.files.map(item=>item.sourcePath)).size!==catalog.files.length)throw new Error('Invalid review round inventory');
  if(catalog.retainedSnapshots!==undefined&&(!Array.isArray(catalog.retainedSnapshots)||catalog.retainedSnapshots.some(item=>!item.materialId||!item.sourcePath||!item.reason||!/^[a-f0-9]{64}$/.test(item.sha256))||new Set(catalog.retainedSnapshots.map(item=>item.materialId)).size!==catalog.retainedSnapshots.length))throw new Error('Invalid retained source snapshots');
  return {...catalog,digest:createHash('sha256').update(bytes).digest('hex')};
}

export function bindReviewRound(state,round) {
  if(!round)return null;
  const normalize=value=>value.replaceAll('\\','/');
  const inventoryMaterials=state.materials.filter(item=>!item.batchVersion);
  const entries=round.files.map(file=>{
    const candidates=inventoryMaterials.filter(item=>item.sha256===file.sha256);
    const exact=candidates.filter(item=>normalize(item.sourcePath)===normalize(file.sourcePath));
    const sameRound=candidates.filter(item=>normalize(item.sourcePath).startsWith(normalize(round.sourceRoot)+'/'));
    const material=exact.length===1?exact[0]:sameRound.length===1?sameRound[0]:candidates.length===1?candidates[0]:null;
    if(!material)throw new Error(`本轮材料尚未导入或快照匹配不唯一：${file.relativePath}`);
    if(material.sourceDepartment&&material.sourceDepartment!==file.department)throw new Error(`本轮提交部门与原快照不一致：${file.relativePath}`);
    return {...file,materialId:material.id};
  });
  if(new Set(entries.map(item=>item.materialId)).size!==entries.length)throw new Error('本轮多个文件匹配同一快照，请逐份核对来源');
  const retainedSnapshots=(round.retainedSnapshots||[]).map(snapshot=>{
    const material=state.materials.find(item=>item.id===snapshot.materialId);
    if(!material||material.sha256!==snapshot.sha256||normalize(material.sourcePath)!==normalize(snapshot.sourcePath)||entries.some(entry=>entry.materialId===material.id))throw new Error('保留前版与清单或原材料不一致');
    const linked=entries.some(entry=>{
      let current=state.materials.find(item=>item.id===entry.materialId);const seen=new Set();
      while(current?.predecessorId&&!seen.has(current.id)){seen.add(current.id);current=state.materials.find(item=>item.id===current.predecessorId);if(current?.id===material.id)return normalize(current.sourcePath)===normalize(entry.sourcePath);}
      return false;
    });
    if(!linked)throw new Error('保留前版必须关联当前同一来源文件的后续版本');
    return snapshot;
  });
  if(round.retainOnly){
    const admitted=new Set([...entries,...retainedSnapshots].map(item=>item.materialId));
    if(inventoryMaterials.length!==admitted.size||state.materials.some(item=>item.batchVersion&&!admitted.has(item.batchVersion.baselineId))){
      throw new Error('运行库包含本轮清单之外的材料，请先按已授权范围整理');
    }
  }
  return {label:round.label,sourceRoot:round.sourceRoot,capturedAt:round.capturedAt,digest:round.digest,retainOnly:Boolean(round.retainOnly),entries,
    materialIds:entries.map(item=>item.materialId),supportingFiles:round.supportingFiles||[],
    currentCount:entries.length,historyCount:inventoryMaterials.length-entries.length,retainedSnapshots,
    departments:[...new Set(entries.map(item=>item.department))].sort().map(department=>({department,count:entries.filter(item=>item.department===department).length}))};
}

export function withReviewRound(state,round) {
  const reviewRound=bindReviewRound(state,round);
  if(!reviewRound)return {...state,reviewRound:null};
  const sources=new Map(reviewRound.entries.map(item=>[item.materialId,item]));
  return {...state,reviewRound,materials:state.materials.map(item=>({...item,currentSource:sources.get(item.id)||null}))};
}
