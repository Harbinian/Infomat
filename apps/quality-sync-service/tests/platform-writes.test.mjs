import assert from 'node:assert/strict';
import test from 'node:test';
import {createPlatform} from '../platform.mjs';
import {createReadOnlyPreview,journalEvent,RequestError,systems} from '../workflow.mjs';

const part='SC90000000042';
function fixture() {
  const actor='seat-42',partLock=new Set(),records=new Map(),applied=[];
  const rows=systems.map(name=>[{id:name,value:'OLD',sourceKey:'333/1/2',fingerprint:name+'-identity'}]);
  rows[2].push({id:'q-detail',label:'组合字段',value:'OLD',storedValue:'COMP-OLD',prefix:'COMP-',fingerprint:'q-child'});
  const state={writeOpens:0,readOpens:0};
  const pending = () => [...records.values()].filter(op=>!op.supersededBy && op.status!=='complete' &&
    (op.readbackOnly || op.sqlVerifiedAt || op.domains.some(d=>d.attempted))).map(structuredCloneSafe);
  const adapters=systems.map((name,i)=>({
    name,validateTarget:async()=>[],
    inspect:async()=>({rows:structuredClone(rows[i]),issues:[]}),
    async apply(sc,target) {
      const durable=[...records.values()].find(op=>op.status==='running');
      assert.equal(durable.domains[i].attempted,true,'域执行意图必须已经提交给中台');
      if (i) assert.ok(durable.domains[i-1].confirmedAt,'上一域回读必须先持久化');
      if (state.failDomain===name) throw new Error('连接中断');
      for (const row of rows[i]) {row.value=target;if(row.prefix)row.storedValue=row.prefix+target;}
      applied.push(name);
      return this.inspect(sc);
    },
  }));
  const journal={
    pending,
    list:async()=>[...records.values()].map(structuredCloneSafe),detail:async(_,id)=>structuredClone(records.get(id)),
    async withPart(sc,action) {
      if(partLock.has(sc)) throw new RequestError(409,'办理中');
      partLock.add(sc);
      try {
        return await action({
          async get(id){if(!records.has(id))throw new RequestError(404,'未找到调整单。');return structuredClone(records.get(id));},
          async save(op,audit) {
            await Promise.resolve();
            journalEvent(op,actor,audit);
            if(state.rejectIntent && op.domains.some(d=>d.attempted) && !op.domains.some(d=>d.confirmedAt))throw new Error('中台事务中断');
            records.set(op.id,structuredClone(op));return op;
          },
          pending,
        });
      } finally {partLock.delete(sc);}
    },
  };
  const store={operationJournal:()=>journal};
  const create=()=>createPlatform(store,actor,{operations:{part,dataset:'factory-A',
    async connectWrite(){state.writeOpens++;if(state.denied)throw new RequestError(403,'目标字段没有更新权限。');return {adapters,close:async()=>{}};},
    async connectRead(){state.readOpens++;return {adapters:adapters.map(({name,inspect,validateTarget})=>({name,inspect,validateTarget})),close:async()=>{}};},
  }});
  let app=create();
  async function preview(target) {const view=await createReadOnlyPreview(adapters)(part,target);return {id:app.remember(view),view};}
  return {state,rows,applied,records,adapters,get app(){return app;},restart:()=>{app=create();},preview};
}
function structuredCloneSafe(value){return structuredClone(value);}

test('确认仅接受当次展示的件、目标、绑定身份和有变更的预览',async()=>{
  const f=fixture(),{id,view}=await f.preview('NEW');
  assert.equal(JSON.stringify(view).includes('q-child'),false);
  await assert.rejects(f.app.execute(part,id,'NEW',false),{status:400});
  await assert.rejects(f.app.execute(part,id,'OTHER',true),{status:409});
  await assert.rejects(f.app.execute('SC43',id,'NEW',true),{status:403});
  const equal=await f.preview('OLD');
  await assert.rejects(f.app.execute(part,equal.id,'OLD',true),{status:409});
  const copied=f.app.remember(structuredClone(view));
  await assert.rejects(f.app.execute(part,copied,'NEW',true),{status:409});
  assert.equal(f.state.writeOpens,0);
  f.rows[2][1].fingerprint='moved';
  assert.equal((await f.app.execute(part,id,'NEW',true)).status,'conflict');
  assert.equal(f.applied.length,0);
});

test('MySQL 检查点失败阻止下一次源库写；进程重启能续办且成功回单可重放',async()=>{
  const f=fixture(),{id}=await f.preview('NEW');
  f.state.rejectIntent=true;
  await assert.rejects(f.app.execute(part,id,'NEW',true),/中台事务中断/);
  assert.equal(f.applied.length,0);
  assert.equal(f.records.get(id).status,'running');
  f.state.rejectIntent=false;f.restart();
  assert.equal((await f.app.execute(part,id,'NEW',true)).status,'complete');
  assert.deepEqual(f.applied,systems);
  const opens=f.state.writeOpens;
  f.restart();
  assert.equal((await f.app.execute(part,id,'NEW',true)).status,'complete');
  assert.equal(f.state.writeOpens,opens);
});

test('无字段权限时原单可重试；已部分提交时其它目标不能越过原单',async()=>{
  const f=fixture(),{id}=await f.preview('NEW');
  f.state.denied=true;
  await assert.rejects(f.app.execute(part,id,'NEW',true),{status:403});
  assert.equal(f.records.get(id).status,'failed');
  assert.equal(f.applied.length,0);
  f.state.denied=false;f.state.failDomain='kfu';
  assert.equal((await f.app.execute(part,id,'NEW',true)).status,'partial');
  const other=await f.preview('OTHER');
  await assert.rejects(f.app.execute(part,other.id,'OTHER',true),{status:409});
  await assert.rejects(f.app.recheck(part,id),{status:409});
  assert.deepEqual(f.applied,['u8']);
  f.state.failDomain=null;
  assert.equal((await f.app.execute(part,id,'NEW',true)).status,'complete');
});

test('在办证书待核验持续阻挡不同目标，重读仅借用只读连接',async()=>{
  const f=fixture();
  const cert={id:'cert42',rcId:'rc42',part,templateId:'10.1',rowNo:'1',component:'C42',
    ordinaryFieldId:2066,qualityFieldId:4066,ordinaryPictureId:'A',qualityPictureId:'B'};
  const inspect=f.adapters[2].inspect;
  f.adapters[2].inspect=async()=>({...await inspect(),certificates:[{...cert,quality:f.rows[2][0].value}]});
  const {id}=await f.preview('NEW');
  assert.equal((await f.app.execute(part,id,'NEW',true)).status,'certificate_pending');
  const other=await f.preview('OTHER');
  await assert.rejects(f.app.execute(part,other.id,'OTHER',true),{status:409});
  f.restart();f.state.denied=true;
  assert.equal((await f.app.recheck(part,id)).status,'certificate_pending');
  assert.equal(f.state.writeOpens,1);assert.equal(f.state.readOpens,1);
});

test('部分提交后发生归属冲突，仅同目标的新预览可接替，旧调整单仍可追溯',async()=>{
  const f=fixture(),{id}=await f.preview('NEW');
  f.state.failDomain='kfu';
  await f.app.execute(part,id,'NEW',true);
  f.state.failDomain=null;
  f.rows[1][0].fingerprint='replaced';
  const conflict=await f.app.execute(part,id,'NEW',true);
  assert.equal(conflict.status,'partial');
  assert.equal(conflict.domains[1].status,'conflict');
  // Ensure the following preview is strictly newer even at millisecond resolution.
  await new Promise(resolve=>setTimeout(resolve,3));
  const later=await f.preview('NEW');
  assert.equal((await f.app.execute(part,later.id,'NEW',true)).status,'complete');
  assert.equal(f.records.get(id).supersededBy,later.id);
  await assert.rejects(f.app.execute(part,id,'NEW',true),{status:409});
});

test('三库均已提交，末次回读暂时失败时可用只读连接续办',async()=>{
  const f=fixture(),{id}=await f.preview('NEW');
  const inspect=f.adapters[0].inspect;
  f.adapters[0].inspect=async()=>{
    if(f.applied.length===3)throw new Error('暂时读不到用友');
    return inspect();
  };
  const interim=await f.app.execute(part,id,'NEW',true);
  assert.equal(interim.status,'partial');
  assert.equal(interim.sqlVerifiedAt,undefined);
  assert.ok(interim.domains.every(d=>d.confirmedAt));
  f.adapters[0].inspect=inspect;f.state.denied=true;f.restart();
  assert.equal((await f.app.recheck(part,id)).status,'complete');
  assert.deepEqual(f.applied,systems);
  assert.equal(f.state.writeOpens,1);
});

test('旧单发生归属冲突而新范围已全部达标时，已确认的新预览只做回读',async()=>{
  const f=fixture(),{id}=await f.preview('NEW');
  f.state.failDomain='qinzhe';
  assert.equal((await f.app.execute(part,id,'NEW',true)).status,'partial');
  f.state.failDomain=null;
  f.rows[2][0].fingerprint='new-range';
  for (const row of f.rows[2]) {row.value='NEW';if(row.prefix)row.storedValue=row.prefix+'NEW';}
  const conflict=await f.app.execute(part,id,'NEW',true);
  assert.equal(conflict.domains[2].status,'conflict');
  await new Promise(resolve=>setTimeout(resolve,3));
  const latest=await f.preview('NEW');
  assert.equal(await f.app.recovery(part,'NEW',latest.view.queriedAt),true);
  assert.equal(await f.app.recovery(part,'OTHER',latest.view.queriedAt),false);
  f.state.denied=true;
  const recovered=await f.app.execute(part,latest.id,'NEW',true);
  assert.equal(recovered.status,'complete');assert.equal(recovered.readbackOnly,true);
  assert.equal(f.state.readOpens,1);assert.deepEqual(f.applied,['u8','kfu']);
  assert.equal(f.records.get(id).supersededBy,latest.id);
});
