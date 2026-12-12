/** Reorder an existing plan in a new isolated database copy using an explicit user chain; preserve batch IDs, records and history. */
import {DatabaseSync,backup} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import path from 'node:path';
import {Store} from '../store.mjs';
import {activeBatchVersion} from '../public/batch-versions.js';
import {materialWalkEdits} from '../public/walk-edits.js';
const arg=name=>{const i=process.argv.indexOf(name);return i<0?undefined:process.argv[i+1];};
const source=arg('--source'),file=arg('--manifest'),output=arg('--output-dir');
if(!source||!file||!output)throw Error('Required: --source <backup.sqlite> --manifest <user-chain-plan.json> --output-dir <new directory>');
const targetDir=path.resolve(output),target=path.join(targetDir,'review.sqlite');
if(path.resolve(source)===target||existsSync(target))throw Error('Refusing to overwrite an existing database');
const plan=JSON.parse(readFileSync(file,'utf8'));
if(plan.status!=='reviewed-order'||!plan.mainChainBasis?.stages?.length||!plan.orderingBasis)throw Error('An explicit user chain and full ordering basis are required');
for(const [index,item] of plan.items.entries()){
  if(item.mainChainStageName && [...item.mainChainStageName].length>5){
    throw Error(`第 ${index+1} 项的议题类型超过五个字，请缩短类型名称。`);
  }
}
const base=new DatabaseSync(path.resolve(source),{readOnly:true});
const baseline=JSON.parse(base.prepare('SELECT value FROM state WHERE id=1').get().value);
if(baseline.revision!==plan.sourceRevision||!baseline.reviewPriorityPlan)throw Error('Existing plan or reviewed revision differs');
mkdirSync(targetDir,{recursive:true});await backup(base,target);base.close();const store=new Store({dataDir:targetDir});
try {
  store.transaction(baseline.revision,'local-pmo','batch.priority_reorder',s=>{
    const old=s.reviewPriorityPlan,ids=new Set(old.batchIds),selected=s.batches.filter(b=>ids.has(b.id));
    if(selected.length!==plan.items.length||selected.some(b=>b.status!=='planned'||b.materialIds.length!==1))throw Error('Assigned plan membership or frozen state changed');
    const before=selected.map(b=>({id:b.id,title:b.title,priorityPlan:structuredClone(b.priorityPlan)})),at=new Date().toISOString(),seen=new Set();
    const ordered=plan.items.map((item,index)=>{
      const material=s.materials.find(m=>m.id===item.materialId&&m.sha256===item.sha256&&m.sourcePath===item.sourcePath);
      if(!material)throw Error('Material reference differs from reviewed source');
      const batch=selected.find(b=>b.materialIds[0]===material.id);if(!batch||seen.has(batch.id))throw Error('Missing or duplicate existing plan');seen.add(batch.id);
      const prior={title:batch.title,priorityPlan:structuredClone(batch.priorityPlan)};
      batch.title=`${String(index+1).padStart(2,'0')} · ${item.mainChainStageName?`【${item.mainChainStageName}】`:''}${material.name}（明示${item.departmentCount}部门${item.unresolvedActors.length?'，含待核对主体':''}）`;
      batch.priorityPlan={...batch.priorityPlan,position:index+1,category:item.priorityCategory,basis:item.priorityReason,mainChainStage:item.mainChainStage,mainChainStageName:item.mainChainStageName};
      if (item.departmentScope) {
        const scope = item.departmentScope;
        const activeId = activeBatchVersion(batch, material.id);
        const active = s.materials.find(record => record.id === activeId);
        const lastEdit = materialWalkEdits(s.audit, activeId).at(-1)?.id ?? null;
        const departments = item.departments;
        if (scope.materialId !== activeId || scope.sha256 !== active?.sha256 || scope.lastWalkEditId !== lastEdit ||
            !Array.isArray(departments) || !departments.every(name => typeof name === 'string' && name.trim()) ||
            new Set(departments).size !== item.departmentCount || departments.length !== item.departmentCount) {
          throw Error('Department scope differs from the selected material, walkthrough or reviewed department list');
        }
        const summary = departments.length ? departments.join('、') : '具体部门待核对';
        batch.title = `${String(index + 1).padStart(2,'0')} · 【${item.mainChainStageName}】${active.name}（${summary}）`;
        Object.assign(batch.priorityPlan, {departments, departmentCount: departments.length,
          unresolvedActorCount: item.unresolvedActors.length, departmentScope: scope});
      }
      batch.history.push({id:`priority-${batch.id}-${s.revision+1}`,at,actorId:'local-pmo',operation:'batch.priority_reorder',before:prior,after:{title:batch.title,priorityPlan:structuredClone(batch.priorityPlan)}});
      return batch;
    });
    s.batches=[...ordered,...s.batches.filter(b=>!ids.has(b.id))];
    const previous={batchIds:old.batchIds,orderingBasis:old.orderingBasis,mainChainBasis:old.mainChainBasis};
    s.reviewPriorityPlan={...old,at,orderingBasis:plan.orderingBasis,mainChainBasis:plan.mainChainBasis,batchIds:ordered.map(b=>b.id),history:[...(old.history||[]),{at,actorId:'local-pmo',before:previous,after:{batchIds:ordered.map(b=>b.id),orderingBasis:plan.orderingBasis,mainChainBasis:plan.mainChainBasis}}]};
    return {detail:{scheduleId:old.id,reason:plan.orderingBasis,userStages:plan.mainChainBasis.stages,before,after:ordered.map(b=>({id:b.id,title:b.title,priorityPlan:b.priorityPlan})),rehearsal:true}};
  });
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');const s=store.read();writeFileSync(path.join(targetDir,'reorder-result.json'),JSON.stringify({status:'prepared',sourceRevision:baseline.revision,targetRevision:s.revision,batches:s.reviewPriorityPlan.batchIds.length,first:s.batches[0].title},null,2));console.log(JSON.stringify({status:'prepared',revision:s.revision,first:s.batches[0].title,second:s.batches[1].title}));
} finally {store.close();}
