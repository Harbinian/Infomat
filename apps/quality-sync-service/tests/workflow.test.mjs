import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createHash } from 'node:crypto';
import { createWorkflow, systems } from '../workflow.mjs';
import { createApp } from '../server.mjs';

const part='SC90000000012';
function fixture(t) {
  const directory=mkdtempSync(join(tmpdir(),'quality-flow-'));
  const data=systems.map(name => [{id:name,label:name,value:'原编号',sourceKey:'333/7001/7102'}]);
  const adapters=systems.map((name,i) => ({
    name, async inspect(){return {rows:structuredClone(data[i]),issues:[]};},
    async apply(part,target){for (const row of data[i]) row.value=target;return this.inspect(part);}
  }));
  const open=(extra={})=>createWorkflow({adapters,directory,dataset:'fixture',operator:'test',writeEnabled:true,...extra});
  let workflow=open();
  t.after(()=>{workflow.close();rmSync(directory,{recursive:true,force:true});});
  return {data,adapters,get flow(){return workflow;},restart(extra){workflow.close();workflow=open(extra);}};
}

test('仅将需写入的字段送交目标校验，已达新号的行仍纳入执行前原值核对',async t=>{
  const f=fixture(t), target='新编号', checked=[];
  f.data[0][0].value=target;
  f.data[2].push({id:'other-card',label:'另一张卡',value:target});
  for (const adapter of f.adapters) adapter.validateTarget=async(_part,_target,rows)=>{
    checked.push([adapter.name,rows.map(r=>r.id)]);
    return rows.some(r=>r.value===target)?['未变行不应触发写入资格校验']:[];
  };
  const plan=await f.flow.preview(part,target);
  assert.equal(plan.status,'preview');
  assert.deepEqual(checked,[['kfu',['kfu']],['qinzhe',['qinzhe']]]);
  assert.equal(plan.domains[2].rows.length,2);
  f.data[2][1].value='别人改过';
  assert.equal((await f.flow.execute(plan.id)).status,'conflict');
  assert.equal(f.data[1][0].value,'原编号');
});

test('销售来源查询失败时仍可独立办理子件，预览、提交和最终回读不再读取销售单',async t=>{
  const f=fixture(t);
  let salesReads=0;
  f.adapters[0].readSalesReference=async()=>{
    salesReads++;
    throw new Error('unavailable fixture');
  };
  const snapshot=await f.flow.lookup(part);
  assert.equal(snapshot.salesReference.status,'unavailable');
  assert.equal(f.flow.list().length,0);
  assert.ok(snapshot.domains.every(d=>!d.issues.length));
  const preview=await f.flow.preview(part,'SUBPART-2');
  assert.equal(preview.status,'preview');
  const result=await f.flow.execute(preview.id);
  assert.equal(result.status,'complete');
  assert.ok(result.domains.every(d=>d.after.every(r=>r.value==='SUBPART-2')));
  assert.equal(salesReads,1);
});

function certificateFixture(t) {
  const f=fixture(t);
  f.data.forEach(rows=>{rows[0].value='JOINT-2';});
  const cert={id:'active-card/1',rcId:'active-card',templateId:'10.1',rowNo:'1',part,component:'outline-1',
    ordinaryFieldId:2066,qualityFieldId:4066,ordinaryPictureId:'P1',qualityPictureId:'P2'};
  const qinzhe=f.adapters[2], inspect=qinzhe.inspect;
  qinzhe.inspect=async()=>({...await inspect(),certificates:[{...cert,quality:f.data[2][0].value}]});
  const writes=[];
  for (const adapter of f.adapters) {
    const apply=adapter.apply;
    adapter.apply=async function(...args){writes.push(adapter.name); return apply.call(this,...args);};
  }
  const picture=name=>readFileSync(new URL('./fixtures/joint-'+name+'.png',import.meta.url));
  const pixels={rcId:cert.rcId,part,image:picture('old'),leftImage:picture('left')};
  const reader={read:async()=>pixels};
  return {f,cert,pixels,picture,reader,writes};
}

test('无取图接口时可确认三库改号，未扫码的单据重启后仍待验，取得原图后只读办结',async t=>{
  const {f,pixels,picture,reader,writes}=certificateFixture(t);
  const plan=await f.flow.preview(part,'JOINT-CERT');
  assert.equal(plan.status,'preview');
  assert.equal(plan.certificateChecks[0].deferred,true);
  assert.equal(plan.certificateChecks[0].read,false);
  assert.match(plan.message,/确认执行.*三库/);
  assert.deepEqual(writes,[]);
  const pending=await f.flow.execute(plan.id);
  assert.equal(pending.status,'certificate_pending');
  assert.ok(pending.sqlVerifiedAt);
  assert.equal(pending.verifiedAt,undefined);
  assert.ok(pending.domains.every(d=>d.status==='complete' && d.after[0].value==='JOINT-CERT'));
  f.restart({writeEnabled:false});
  assert.equal((await f.flow.execute(plan.id)).status,'certificate_pending');
  f.restart({writeEnabled:false,certificateReader:reader});
  const old=await f.flow.execute(plan.id);
  assert.equal(old.status,'certificate_pending');
  assert.equal(old.certificateChecks[0].quality,'JOINT-2');
  pixels.image=picture('current');
  const done=await f.flow.execute(plan.id);
  assert.equal(done.status,'complete');
  assert.equal(done.certificateChecks[0].quality,'JOINT-CERT');
  assert.ok(done.verifiedAt);
  assert.deepEqual(writes,systems);
});

test('缺失或漂移的图片绑定、跨库来源冲突仍然阻止写入，旧阻断单保持原状态',async t=>{
  const {f,cert,writes}=certificateFixture(t);
  delete cert.ordinaryPictureId;
  const blocked=await f.flow.preview(part,'JOINT-CERT');
  assert.equal(blocked.status,'blocked');
  assert.match(blocked.domains[2].issues.join(' '),/唯一定位/);
  cert.ordinaryPictureId='P1';
  f.restart();
  assert.equal(f.flow.get(blocked.id).status,'blocked');
  await assert.rejects(f.flow.execute(blocked.id),e=>e.status===409);
  f.data[1][0].sourceKey='333/7001/9999';
  const mismatch=await f.flow.preview(part,'JOINT-CERT');
  assert.equal(mismatch.status,'blocked');
  assert.ok(!mismatch.certificateChecks[0].deferred);
  f.data[1][0].sourceKey='333/7001/7102';
  const plan=await f.flow.preview(part,'JOINT-CERT');
  cert.qualityPictureId='P3';
  assert.equal((await f.flow.execute(plan.id)).status,'conflict');
  assert.deepEqual(writes,[]);
});

test('已配置取图接口时，错证、错组件、坏图及执行前图像变化均不放行',async t=>{
  const {f,pixels,picture,reader,writes}=certificateFixture(t);
  f.restart({certificateReader:reader});
  const actual={...pixels};
  for (const change of [{rcId:'another-card'},{image:picture('left')},{image:Buffer.from('bad')}]) {
    Object.assign(pixels,actual,change);
    const blocked=await f.flow.preview(part,'JOINT-CERT');
    assert.equal(blocked.status,'blocked');
    assert.ok(!blocked.certificateChecks[0].deferred);
  }
  Object.assign(pixels,actual);
  const plan=await f.flow.preview(part,'JOINT-CERT');
  assert.equal(plan.certificateChecks[0].quality,'JOINT-2');
  pixels.image=picture('current');
  assert.equal((await f.flow.execute(plan.id)).status,'conflict');
  Object.assign(pixels,actual);
  const prior=await f.flow.preview(part,'JOINT-CERT');
  f.restart();
  assert.equal((await f.flow.execute(prior.id)).status,'conflict');
  assert.deepEqual(writes,[]);
});

test('上游部分提交后，勤哲动笔前再次扫出的不同编号不能在第二次重试时冒充预览原值',async t=>{
  const {f,pixels,picture,reader,writes}=certificateFixture(t);
  f.restart({certificateReader:reader});
  const plan=await f.flow.preview(part,'JOINT-CERT');
  const apply=f.adapters[1].apply;
  f.adapters[1].apply=async()=>{throw new Error('测试连接中断');};
  assert.equal((await f.flow.execute(plan.id)).status,'partial');
  f.adapters[1].apply=apply;
  pixels.image=picture('current');
  for (let attempt=0;attempt<2;attempt++) {
    const blocked=await f.flow.execute(plan.id);
    assert.equal(blocked.status,'partial');
    assert.equal(blocked.domains[2].status,'conflict');
  }
  assert.deepEqual(writes,['u8']);
  assert.equal(f.data[2][0].value,'JOINT-2');
});
test('preflight rejects a source mismatch, changed value, and known destination conflict before the first commit',async t=>{
  const f=fixture(t);
  const a=await f.flow.preview(part,'新编号');
  f.data[2][0].value='外部修改';
  assert.equal((await f.flow.execute(a.id)).status,'conflict');assert.equal(f.data[0][0].value,'原编号');
  f.data[2][0].sourceKey='333/7001/7103';
  assert.equal((await f.flow.preview(part,'新编号')).status,'blocked');
  f.data[2][0].sourceKey='333/7001/7102';
  f.adapters[2].validateTarget=async()=>['目标在该大纲已经存在'];
  assert.equal((await f.flow.preview(part,'新编号')).domains[2].issues[0],'目标在该大纲已经存在');
  await assert.rejects(f.flow.preview(part,' 空格 '));
});
test('a lost commit response is recovered after restart without reverting to the original value',async t=>{
  const f=fixture(t);const p=await f.flow.preview(part,'指定号');
  const run=f.adapters[1].apply;
  f.adapters[1].apply=async function(...args){await run.call(this,...args);throw new Error('模拟提交后断开');};
  assert.equal((await f.flow.execute(p.id)).status,'partial');
  assert.deepEqual(f.data.map(s=>s[0].value),['指定号','指定号','原编号']);
  f.adapters[1].apply=run;
  f.restart();
  const done=await f.flow.execute(p.id);
  assert.equal(done.status,'complete'); assert.ok(done.domains.every(d=>d.after[0].value==='指定号'));
  assert.deepEqual(await f.flow.execute(p.id),done);
  f.restart({dataset:'different'}); assert.equal(f.flow.list().length,0);
});
test('a concurrent second execution cannot overtake the first; final cross-domain changes stay visible',async t=>{
  const f=fixture(t);const p=await f.flow.preview(part,'终值');
  let entered, resume;const waiting=new Promise(ok=>entered=ok);const release=new Promise(ok=>resume=ok);
  const apply=f.adapters[2].apply;
  f.adapters[2].apply=async function(...args){entered();await release;const ret=await apply.call(this,...args);f.data[0][0].value='外部变更';return ret;};
  const first=f.flow.execute(p.id); await waiting;
  await assert.rejects(f.flow.execute(p.id),e=>e.status===409);resume();
  const result=await first;assert.equal(result.status,'partial');
  assert.equal(result.domains[0].status,'conflict'); assert.equal(result.domains[0].after[0].value,'外部变更');
  const retry=await f.flow.execute(p.id); assert.equal(retry.status,'partial'); assert.equal(f.data[0][0].value,'外部变更');
});
test('loopback HTTP checks origin, host, authentication and server write mode',async t=>{
  const f=fixture(t);f.restart({writeEnabled:false});
  const credentials='Basic '+Buffer.from('test:disposable').toString('base64');
  const server=createApp({workflow:f.flow,mode:'sqlserver',writeEnabled:false,credentials});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(()=>new Promise(ok=>server.close(ok)));
  const url='http://127.0.0.1:'+server.address().port;
  const req=(path,body,headers={})=>fetch(url+path,{method:'POST',headers:{Authorization:credentials,'Content-Type':'application/json','X-Requested-With':'quality-sync',...headers},body:JSON.stringify(body)});
  assert.equal((await fetch(url+'/')).status,401);
  assert.equal((await req('/api/lookup',{part},{Origin:'http://other.local'})).status,403);
  const foreignHost = await new Promise((ok,fail)=>{
    const r=request(url+'/api/status',{headers:{Host:'other.local',Authorization:credentials}},res=>{
      res.resume();ok(res.statusCode);
    }); r.on('error',fail);r.end();
  });
  assert.equal(foreignHost,403);
  assert.equal((await req('/api/lookup',{part:'SC 1'})).status,400);
  const p=await (await req('/api/preview',{part,target:'新'})).json();
  assert.equal(p.status,'preview');assert.equal((await req('/api/operations/'+p.id+'/execute',{})).status,403);
});

test('导出核对仅接受待核验单的实例和服务端目标，不改变办理状态',async t=>{
  const {f,cert}=certificateFixture(t);
  const notExecuted=await f.flow.preview(part,'OTHER-TARGET');
  const preview=await f.flow.preview(part,'CURRENT-TARGET');
  assert.equal((await f.flow.execute(preview.id)).status,'certificate_pending');
  f.restart({writeEnabled:false});
  let reads=0;
  let databaseQuality='OTHER';
  const server=createApp({workflow:f.flow,mode:'isolated',writeEnabled:false,
    readExport:async ([sc,instance])=>{
      reads++;
      return {code:0,result:{part:sc,instance,component:cert.component,verified:true,ordinaryPart:sc,
        databaseQuality,databaseTraceQuality:databaseQuality,observedQuality:databaseQuality}};
    }});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(()=>new Promise(ok=>server.close(ok)));
  const base='http://127.0.0.1:'+server.address().port+'/api/operations/';
  const post=(data,id=preview.id)=>fetch(base+id+'/check-export',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'quality-sync'},
    body:JSON.stringify(data)});
  const data={instance:cert.rcId,directory:tmpdir()};
  assert.equal((await post(data,notExecuted.id)).status,409);
  assert.equal(reads,0);
  const prior=f.flow.detail(preview.id);
  assert.equal((await post({...data,instance:'foreign'})).status,400);
  assert.equal((await post({...data,directory:'relative'})).status,400);
  assert.equal(reads,0);
  const different=await (await post({...data,target:'OTHER'})).json();
  assert.equal(different.matchesTarget,false);
  assert.equal(different.target,'CURRENT-TARGET');
  databaseQuality='CURRENT-TARGET';
  const same=await (await post(data)).json();
  assert.equal(same.matchesTarget,true);
  assert.equal(same.operationStatusUpdated,false);
  assert.deepEqual(f.flow.detail(preview.id),prior);
});

test('人工办结持有本件办理锁，末次扫码时更换图片引用会撤销该证登记',async t=>{
  const {f,cert,picture,writes}=certificateFixture(t);
  const plan=await f.flow.preview(part,'JOINT-CERT');
  const pending=await f.flow.execute(plan.id);
  assert.equal(pending.status,'certificate_pending');
  const data={instance:cert.rcId,directory:tmpdir()};
  const imageBytes=[picture('current'),picture('left')];
  const read=async()=>({imageBytes,result:{verified:true,part,instance:cert.rcId,component:cert.component,
    ordinaryPart:part,databaseQuality:plan.target,databaseTraceQuality:plan.target,observedQuality:plan.target,
    ordinaryPictureId:'P1',qualityPictureId:'P2',images:imageBytes.map((png,i)=>({fileName:i?'P1.png':'P2.png',
      role:i?'普通零件码':'合格证组合码',sha256:createHash('sha256').update(png).digest('hex'),observedWrittenAt:new Date().toISOString()}))}});
  const atCutoff=async()=>{
    const scan=await read();
    for (const img of scan.result.images) img.observedWrittenAt=pending.sqlVerifiedAt;
    return scan;
  };
  await assert.rejects(f.flow.recordExport(plan.id,data,atCutoff),e=>e.status===422);
  await new Promise(resolve=>setTimeout(resolve,5));
  const registered=await f.flow.recordExport(plan.id,data,read);
  f.restart({operator:'final-operator',writeEnabled:false});
  const unavailable=async()=>({code:1,result:{verified:false,message:'模拟勤哲读取失败。'}});
  await assert.rejects(f.flow.recordExport(plan.id,{...data,directory:join(tmpdir(),'wrong')},unavailable),e=>e.status===422);
  await assert.rejects(f.flow.manualComplete(plan.id,{confirmedFresh:true},unavailable),e=>e.status===422);
  assert.deepEqual(f.flow.get(plan.id).manualExports,registered.manualExports);
  let enter,release;
  const started=new Promise(resolve=>{enter=resolve;});
  const resume=new Promise(resolve=>{release=resolve;});
  const racingRead=async()=>{
    enter(); await resume;
    const report=await read(); cert.qualityPictureId='P9'; return report;
  };
  const finish=f.flow.manualComplete(plan.id,{confirmedFresh:true},racingRead);
  await started;
  try {
    await assert.rejects(f.flow.recordExport(plan.id,data,read),e=>e.status===409);
    await assert.rejects(f.flow.execute(plan.id),e=>e.status===409);
  } finally {release();}
  await assert.rejects(finish,e=>e.status===409 && e.message.includes('更换'));
  const rejected=f.flow.detail(plan.id);
  assert.equal(rejected.status,'certificate_pending');
  assert.deepEqual(rejected.manualExports,[]);
  assert.equal(rejected.manualVerification,undefined);
  assert.equal(rejected.events.find(e=>e.action==='manual_export_recorded').operator,'test');
  assert.equal(rejected.events.at(-1).operator,'final-operator');
  assert.deepEqual(writes,systems);
});
