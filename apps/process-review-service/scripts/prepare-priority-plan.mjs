/** Prepare a new isolated copy from an explicit backup and reviewed ordering manifest; never modify the source database. */
import {DatabaseSync,backup} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
import {Store} from '../store.mjs';
import {importMaterials} from '../domain.mjs';
import {loadReviewRound,bindReviewRound} from '../review-round.mjs';

const arg=name=>{const i=process.argv.indexOf(name);return i<0?undefined:process.argv[i+1];};
const source=arg('--source'),manifestFile=arg('--manifest'),materialFile=arg('--material'),roundFile=arg('--round'),output=arg('--output-dir');
if(!source||!manifestFile||!materialFile||!roundFile||!output)throw Error('Required: --source <backup.sqlite> --manifest <priority.json> --material <review-process.json> --round <inventory.json> --output-dir <new directory>');
const targetDir=path.resolve(output),target=path.join(targetDir,'review.sqlite'),sourcePath=path.resolve(source);
if(target===sourcePath||existsSync(target))throw Error('Refusing to overwrite an existing database');
const manifest=JSON.parse(readFileSync(manifestFile,'utf8')),round=loadReviewRound(roundFile);
if(manifest.status!=='reviewed-order'||!manifest.orderingBasis||!manifest.mainChainBasis||!Array.isArray(manifest.items))throw Error('The first process, main-chain basis and complete order must be explicit before preparing the operational plan');
const rawText=readFileSync(materialFile,'utf8'),sha=createHash('sha256').update(rawText).digest('hex');
if(sha!==manifest.firstSourceSha256||manifest.items[0]?.sha256!==sha||!manifest.items[0]?.first)throw Error('First material differs from the explicit review-process source');
const sourceDb=new DatabaseSync(sourcePath,{readOnly:true});
const before=JSON.parse(sourceDb.prepare('SELECT value FROM state WHERE id=1').get().value);
if(before.revision!==manifest.sourceRevision)throw Error('Reviewed plan no longer matches the source revision');
mkdirSync(targetDir,{recursive:true});await backup(sourceDb,target);sourceDb.close();
const store=new Store({dataDir:targetDir});
try {
  if(before.materials.some(m=>m.sourcePath===manifest.items[0].sourcePath))throw Error('Existing source snapshot requires explicit version handling');
  importMaterials(store,{actorId:'local-pmo',expectedRevision:before.revision,files:[{sourcePath:manifest.items[0].sourcePath,content:rawText}]});
  const state=store.read(),bySha=new Map();
  for(const material of state.materials){const matches=bySha.get(material.sha256)||[];matches.push(material);bySha.set(material.sha256,matches);}
  const selected=manifest.items.map(item=>{
    const matches=(bySha.get(item.sha256)||[]).filter(m=>m.sourcePath===item.sourcePath);
    if(matches.length!==1)throw Error(`Material not uniquely bound: ${item.sourcePath}`);
    return {item,material:matches[0]};
  });
  if(selected.length!==state.materials.length||new Set(selected.map(x=>x.material.id)).size!==selected.length)throw Error('Plan must cover every retained snapshot exactly once');
  if(state.batches.some(b=>b.materialIds.length||b.status!=='planned'))throw Error('Existing assigned or frozen plans require separate conflict handling');
  const scheduleId=`priority-plan-${randomUUID()}`,at=new Date().toISOString();
  store.transaction(state.revision,'local-pmo','batch.priority_plan',s=>{
    const actor=s.users.find(u=>u.id==='local-pmo');if(!actor?.roles.includes('pmo'))throw Error('Missing PMO actor');
    for(const theme of [{id:'T13',name:'评审机制与成果交接',description:'用户指定先评审评审流程的组织分组，不赋予业务确认或权限'}, {id:'T00',name:'待明确评审主题',description:'材料尚未明确主题，保留待确认事实'}])if(!s.themes.some(t=>t.id===theme.id))s.themes.push(theme);
    const first=s.materials.find(m=>m.id===selected[0].material.id);first.themeId='T13';
    const originalBatches=structuredClone(s.batches);
    const plans=selected.map(({item,material},index)=>{
      const position=index+1,unknown=item.unresolvedActors.length;
      return {id:`batch-${randomUUID()}`,title:`${String(position).padStart(2,'0')} · ${material.name}（明示${item.departmentCount}部门${unknown?'，含待核对主体':''}）`,themeId:material.id===first.id?'T13':material.themeId||'T00',materialIds:[material.id],memberIds:[],leadId:'',recorderId:'',requiredDepartments:[],status:'planned',coverage:{[material.id]:{status:'pending',note:'',feedbackByDepartment:{}}},presenter:{materialId:'',nodeRef:''},createdBy:actor.id,createdAt:at,history:[],priorityPlan:{scheduleId,position,category:item.priorityCategory,departmentCount:item.departmentCount,departments:item.departments,unresolvedActorCount:unknown,sourceSha256:item.sha256,basis:item.priorityReason}};
    });
    s.batches=[...plans,...s.batches];
    s.reviewPriorityPlan={format:'review-priority-plan-v1',id:scheduleId,at,actorId:actor.id,orderingBasis:manifest.orderingBasis,mainChainBasis:manifest.mainChainBasis,inventoryDigest:round.digest,sourceRevision:before.revision,batchIds:plans.map(p=>p.id),preservedTemplateIds:originalBatches.map(b=>b.id)};
    return {detail:{scheduleId,reason:manifest.orderingBasis,mainChainBasis:manifest.mainChainBasis,inventoryDigest:round.digest,beforeBatchIds:originalBatches.map(b=>b.id),afterBatchIds:s.batches.map(b=>b.id),positions:plans.map(p=>({batchId:p.id,materialId:p.materialIds[0],...p.priorityPlan})),rehearsal:true}};
  });
  const after=store.read();bindReviewRound(after,round);
  if(after.materials.length!==before.materials.length+1||after.batches.length!==before.batches.length+selected.length)throw Error('Prepared plan counts differ');
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  writeFileSync(path.join(targetDir,'preparation-result.json'),JSON.stringify({status:'prepared',sourceRevision:before.revision,targetRevision:after.revision,sourceMaterials:before.materials.length,targetMaterials:after.materials.length,scheduledPlans:selected.length,preservedTemplates:before.batches.length,firstMaterialId:after.batches[0].materialIds[0],schedule:after.reviewPriorityPlan},null,2));
  console.log(JSON.stringify({status:'prepared',targetRevision:after.revision,scheduledPlans:selected.length,first:after.batches[0].title}));
} finally {store.close();}
