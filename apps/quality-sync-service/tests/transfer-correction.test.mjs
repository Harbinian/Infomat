import assert from 'node:assert/strict';
import test from 'node:test';
import {createPlatform} from '../platform.mjs';
import {RequestError} from '../workflow.mjs';

const part='SC900042', target='B', actor='test-business-account';
const destinations=['kfu','qinzhe'];
function fixture() {
  const records=new Map(),events=[],applied=[];
  const state={values:['A','A'],granted:true,clock:0,evidence:'issued-1'};
  const snapshot=(key,next,original='A')=>({
    ownCardStatus:state.cardStatus || 'not_issued',
    ownCards:state.cardStatus==='issued'?[{template:'10.1',instance:'own-1',row:'1',archiveState:'archived',drawing:'another',quality:'older'}]:[],
    ownCardIssues:state.cardStatus==='uncertain'?['本件追溯行归属待核实。']:[],
    part:key,drawing:'drawing-1',rows:destinations.map((system,i)=>({system,id:system+'-row',label:system,
      sourceKey:'333/701/702',fingerprint:system+'-stable',before:state.values[i],after:next})),
    issues:[],evidence:[{part:'SC900041',template:'10.1',instance:state.evidence,row:'1',drawing:'drawing-1',quality:original}],
    targetEvidence:state.occupied===next?[{part:'SC900043',template:'10.1',instance:'new-card',row:'1',drawing:'drawing-1',quality:next}]:[],
    writeAllowed:state.granted,permissionIssues:state.granted?[]:['待授予字段权限'],
  });
  const journal={
    list:async()=>[...records.values()].map(item=>structuredClone(item)),
    pending:async()=>[...records.values()].filter(op=>!op.supersededBy && op.status!=='complete' && (op.supersedes || op.domains.some(d=>d.attempted))).map(op=>structuredClone(op)),
    async detail(_sc,id) {
      if (!records.has(id)) throw new RequestError(404,'未找到。');
      return structuredClone(records.get(id));
    },
    withPart:async(sc,action)=>action({
      get:id=>journal.detail(sc,id),pending:journal.pending,
      async save(op,event) {
        if (state.faultCheckpoint===event.action) throw new Error('journal unavailable');
        records.set(op.id,structuredClone(op));events.push(event.action);
        return op;
      },
      async replace(old,successor) {
        records.set(old.id,structuredClone(old));records.set(successor.id,structuredClone(successor));
      },
    }),
  };
  const store={operationJournal:()=>journal};
  function login(writeEnabled=true) {
    const operations={scope:'selected-part',dataset:'fixture',connectRead:()=>{throw Error();},connectWrite:()=>{throw Error();}};
    return createPlatform(store,actor,{clock:()=>state.clock,operations,
      transfer:{dataset:'fixture',writeEnabled,connect:async(key,writable)=>({
        inspect:async(next,original)=>snapshot(key,next,original),
        async apply(name,next) {
          assert.equal(writable,true);
          assert.equal(records.size>0,true);
          assert.equal(events.at(-1),'transfer_write_intent');
          if (name===state.unavailable) throw new RequestError(503,'暂时不可用。');
          if (name===state.issueBeforeWrite) {
            state.cardStatus='issued';
            throw new RequestError(409,'锁内发现已下发流转卡。');
          }
          applied.push(name);
          state.values[destinations.indexOf(name)]=next;
          if (state.lostReceipt===name) throw new Error('raw private driver detail');
        },
        close:async()=>{},
      })},
    });
  }
  return {journal,records,events,applied,state,login};
}

test('两处更正按会话、零件、目标、确认与预览期限办理，独立于原流程',async()=>{
  const f=fixture(),app=f.login();
  const draft=await app.previewTransfer(part,target);
  assert.equal(draft.status,'preview');
  assert.equal(draft.baseline,undefined);
  assert.deepEqual(draft.rows.map(r=>[r.system,r.before,r.after]),[['kfu','A','B'],['qinzhe','A','B']]);
  assert.equal(f.records.size,0);
  await assert.rejects(app.executeTransfer(part,draft.id,target,false),{status:400});
  await assert.rejects(app.executeTransfer('SC1',draft.id,target,true),{status:409});
  await assert.rejects(app.executeTransfer(part,draft.id,'C',true),{status:409});
  await assert.rejects(f.login().executeTransfer(part,draft.id,target,true),{status:409});
  await assert.rejects(app.execute(part,draft.id,target,true),{status:409});
  f.state.clock=30*60*1000;
  await assert.rejects(app.executeTransfer(part,draft.id,target,true),{status:409});
  const readOnly=f.login(false),view=await readOnly.previewTransfer(part,target);
  assert.equal(view.writeAllowed,false);
  await assert.rejects(readOnly.executeTransfer(part,view.id,target,true),{status:403});
  assert.deepEqual(f.applied,[]);
});

test('本件已下发或归属不清时禁止仅更正两处，既有预览在执行时也要复核',async()=>{
  for (const status of ['issued','uncertain']) {
    const f=fixture(),app=f.login();
    const valid=await app.previewTransfer(part,target);
    f.state.cardStatus=status;
    const held=await app.previewTransfer(part,target);
    assert.equal(held.status,'needs_review');
    assert.equal(held.writeAllowed,false);
    assert.equal(held.ownCardStatus,status);
    await assert.rejects(app.executeTransfer(part,held.id,target,true),{status:409});
    const conflict=await app.executeTransfer(part,valid.id,target,true);
    assert.equal(conflict.status,'conflict');
    assert.equal(conflict.ownCardStatus,status);
    assert.equal(conflict.writeAllowed,false);
    assert.deepEqual(f.applied,[]);
  }
});

test('锁内发现新卡后终止两处更正，部分写入只允许重新确认三库调整',async()=>{
  for (const domain of destinations) {
    const f=fixture(),app=f.login();
    const draft=await app.previewTransfer(part,target);
    f.state.issueBeforeWrite=domain;
    const blocked=await app.executeTransfer(part,draft.id,target,true);
    assert.equal(blocked.status,'conflict');
    assert.equal(blocked.ownCards[0].instance,'own-1');
    assert.equal(blocked.writeAllowed,false);
    assert.deepEqual(f.applied,domain==='kfu'?[]:['kfu']);
    await assert.rejects(f.login().executeTransfer(part,draft.id,target,true),{status:409});
    assert.equal((await app.previewTransfer(part,'C')).status,'needs_review');
    const previous=f.records.get(draft.id);
    previous.updatedAt='2026-12-01T00:00:00.000Z';
    const fresh='2026-12-01T00:00:01.000Z';
    assert.equal(await app.recovery(part,target,previous.updatedAt),false);
    assert.equal(await app.recovery(part,'OTHER',fresh),false);
    assert.equal(await app.recovery(part,target,fresh),true);
    previous.operator='someone-else';
    assert.equal(await app.recovery(part,target,fresh),false);
  }
});

test('旧单缺少下发信息时，续办必须重读本件流转卡，归属存疑期间暂停写入',async()=>{
  const f=fixture(),app=f.login();
  const draft=await app.previewTransfer(part,target);
  f.state.unavailable='qinzhe';
  await app.executeTransfer(part,draft.id,target,true);
  const legacy=f.records.get(draft.id);
  for (const field of ['ownCardStatus','ownCards','ownCardIssues']) {
    delete legacy[field];
    delete legacy.baseline[field];
  }
  delete f.state.unavailable;
  f.state.cardStatus='uncertain';
  const held=await f.login().executeTransfer(part,draft.id,target,true);
  assert.equal(held.status,'partial');
  assert.equal(held.writeAllowed,false);
  assert.deepEqual(f.applied,['kfu']);
  f.state.cardStatus='issued';
  const conflict=await f.login().executeTransfer(part,draft.id,target,true);
  assert.equal(conflict.status,'conflict');
  assert.equal(conflict.ownCardStatus,'issued');
  assert.deepEqual(f.applied,['kfu']);
});

test('已写一处后新号出现真实占用时可重新确认合规目标，旧单和临时故障不能越权接替',async()=>{
  const f=fixture(),app=f.login();
  const first=await app.previewTransfer(part,target);
  f.state.unavailable='qinzhe';
  assert.equal((await app.executeTransfer(part,first.id,target,true)).status,'partial');
  assert.equal((await app.previewTransfer(part,'C')).status,'needs_review');
  delete f.state.unavailable;
  f.state.occupied=target;
  const conflict=await app.executeTransfer(part,first.id,target,true);
  assert.equal(conflict.status,'partial');assert.equal(conflict.observedConflict.targetEvidence[0].quality,target);
  assert.equal((await app.previewTransfer(part,target)).status,'needs_review');
  const next=await app.previewTransfer(part,'C');
  assert.equal(next.status,'preview');assert.equal(next.supersedes,first.id);
  // Another recheck changes the conflict version, even when the target is the same.
  await app.executeTransfer(part,first.id,target,true);
  await assert.rejects(app.executeTransfer(part,next.id,'C',true),{status:409});
  const confirmed=await app.previewTransfer(part,'C');
  f.state.granted=false;
  await assert.rejects(app.executeTransfer(part,confirmed.id,'C',true),{status:403});
  assert.equal(f.records.get(first.id).supersededBy,undefined);
  f.state.granted=true;
  assert.equal((await app.executeTransfer(part,confirmed.id,'C',true)).status,'complete');
  assert.deepEqual(f.state.values,['C','C']);
  assert.equal(f.records.get(first.id).supersededBy,confirmed.id);
  await assert.rejects(app.executeTransfer(part,first.id,target,true),{status:409});
});

test('更正执行前复查两处权限、证据及原值，拒绝漂移，已开始的三库调整挡住本件',async()=>{
  const f=fixture(),app=f.login();
  const intent=await app.previewTransfer(part,target);
  f.state.granted=false;
  await assert.rejects(app.executeTransfer(part,intent.id,target,true),{status:403});
  const denied=await app.previewTransfer(part,target);
  assert.equal(denied.writeAllowed,false);
  assert.deepEqual(f.events,[]);
  f.state.granted=true;
  await assert.rejects(app.executeTransfer(part,denied.id,target,true),{status:403});
  assert.equal((await app.previewTransfer(part,target)).writeAllowed,true);
  f.state.evidence='new-issued-card';
  const changed=await app.executeTransfer(part,intent.id,target,true);
  assert.equal(changed.status,'conflict');
  const draft=await app.previewTransfer(part,target);
  f.records.set('three',{part,target,id:'three',status:'partial',domains:[{name:'u8',attempted:true}]});
  await assert.rejects(app.executeTransfer(part,draft.id,target,true),{status:409});
  f.records.delete('three');
  f.state.values[0]='EXTERNAL';
  assert.equal((await app.executeTransfer(part,draft.id,target,true)).status,'conflict');
  assert.deepEqual(f.applied,[]);
});

test('只有持久化本域意图后才可写，回执丢失重登可从原单续办且原三域入口拒绝该单',async()=>{
  const f=fixture(),app=f.login();
  const draft=await app.previewTransfer(part,target);
  f.state.faultCheckpoint='transfer_write_intent';
  await assert.rejects(app.executeTransfer(part,draft.id,target,true),/journal unavailable/);
  assert.deepEqual(f.applied,[]);
  delete f.state.faultCheckpoint;f.state.lostReceipt='kfu';
  const interrupted=await app.executeTransfer(part,draft.id,target,true);
  assert.equal(interrupted.status,'failed');
  assert.ok(!JSON.stringify(interrupted).includes('private'));
  assert.deepEqual(f.state.values,['B','A']);
  assert.deepEqual(await app.operations(part),[]);
  await assert.rejects(app.operation(part,draft.id),{status:409});
  await assert.rejects(app.execute(part,draft.id,target,true),{status:409});
  await assert.rejects(app.recheck(part,draft.id),{status:409});
  const unrelated=await app.previewTransfer(part,'C');
  await assert.rejects(app.executeTransfer(part,unrelated.id,'C',true),{status:409});
  assert.equal(await app.recovery(part,target,new Date().toISOString()),false);
  delete f.state.lostReceipt;
  const second=f.login();
  const done=await second.executeTransfer(part,draft.id,target,true);
  assert.equal(done.status,'complete');
  assert.deepEqual(f.applied,['kfu','qinzhe']);
  assert.deepEqual(done.rows.map(r=>r.readback),['B','B']);
  assert.deepEqual((await second.transferHistory(part)).map(op=>op.id),[draft.id]);
  assert.equal((await second.transferDetail(part,draft.id)).status,'complete');
  await second.executeTransfer(part,draft.id,target,true);
  assert.deepEqual(f.applied,['kfu','qinzhe']);
});
