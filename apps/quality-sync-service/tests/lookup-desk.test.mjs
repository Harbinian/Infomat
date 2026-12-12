import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createLookupApp, startLookupDesk } from '../server.mjs';
import { createLookupAdapters } from '../sqlserver.mjs';
import { RequestError } from '../workflow.mjs';

const part='SC90000000012', sibling='SC90000000013';
const auth='Basic '+Buffer.from('fixture:example').toString('base64');
function environment() {
  const env={QUALITY_SYNC_MODE:'sqlserver',QUALITY_SYNC_OPERATOR:'fixture',QUALITY_SYNC_ACCESS_TOKEN:'example',
    QUALITY_SYNC_WRITE_ENABLED:'true'};
  for (const [domain,database] of Object.entries({U8:'UFDATA_333_2025',KFU:'KFU8QZ',QINZHE:'CXSYSYS'})) {
    const prefix='QUALITY_SYNC_'+domain+'_';
    for (const [property,value] of Object.entries({SERVER:'fixture.invalid',USER:'synthetic',PASSWORD:'example',DATABASE:database}))
      env[prefix+property]=value;
  }
  return env;
}

test('实际只读适配器开放三域字段校验，不暴露写入事务',async()=>{
  // Pools stay unopened until inspect. This checks the production wrapper
  // without using any database credentials or network connection.
  const connection=await createLookupAdapters(environment());
  try {
    assert.equal(typeof connection.readTransferOccupied,'function');
    assert.deepEqual(connection.adapters.map(adapter=>adapter.name),['u8','kfu','qinzhe']);
    for (const adapter of connection.adapters) {
      assert.equal(typeof adapter.inspect,'function');
      assert.equal(typeof adapter.validateTarget,'function');
      assert.equal(adapter.apply,undefined);
    }
  } finally { await connection.close(); }
});

test('正式办理以服务端授权件、三域实时权限、预览标识及明确确认绑定，每次提交重新核对',async()=>{
  const env=environment(),fake=fakeConnections(),calls=[];
  const id='f2f5ce3a-41ad-46f9-ac1f-843f688a4c72';
  const domains=['u8','kfu','qinzhe'].map(name=>({name,allowed:true,fields:[{table:'t',field:'q',read:true,update:true,writableDatabase:true}]}));
  let report={part,domains,allowed:true},failure=false;
  const platform=Object.fromEntries(['execute','operations','operation','recheck','checkExport','recordExport','manualComplete','image'].map(name=>[
    name,async(...args)=>{calls.push([name,...args]);return name==='image' ? Buffer.from('png') : name==='operations' ? [] : {id};}
  ]));
  const settings={part,platform,previewPart:part,allowPartSelection:true,connect:fake.connect,writeEnabled:true,currentUser:'fixture-user',
    writeAccess:async()=>{if(failure)throw new Error('secret connection exception');return report;}};
  assert.throws(()=>createLookupApp({...env,QUALITY_SYNC_WRITE_ENABLED:'false'},settings),/明确启用/);
  const app=createLookupApp(env,settings),data={part,id,target:'QX',confirmedTarget:'QX'},path='/api/platform/execute';
  const status=async()=> (await request(app,'GET','/api/status')).body;
  assert.equal((await status()).currentUser,'fixture-user');
  assert.equal((await status()).writeEnabled,true);
  assert.equal((await status()).lookupOnly,false);
  for(const [patch,code] of [[{part:sibling},403],[{id:'other'},400],[{target:[]},400],[{actor:'override'},400],[{confirmedTarget:'different'},400]]) {
    assert.equal((await request(app,'POST',path,{data:{...data,...patch}})).status,code);
  }
  for(const headers of [{origin:'http://foreign.test'},{'x-requested-with':''}]) assert.equal((await request(app,'POST',path,{data,headers})).status,403);
  assert.equal((await request(app,'POST',path,{data,headers:{authorization:''}})).status,401);
  assert.equal((await request(app,'POST','/api/operations/'+id+'/execute',{data:{}})).status,403);
  assert.deepEqual(calls,[]);
  assert.equal((await request(app,'POST',path,{data})).status,200);
  assert.deepEqual(calls,[['execute',part,id,'QX',true]]);
  domains[0].fields[0].update=false;
  assert.equal((await status()).writeEnabled,false);
  assert.equal((await request(app,'POST',path,{data})).status,403);
  report={part,allowed:true,domains:[]};
  assert.equal((await status()).writeEnabled,false);
  failure=true;
  assert.equal((await request(app,'POST',path,{data})).status,403);
  assert.ok(!JSON.stringify(await status()).includes('secret'));
  assert.deepEqual((await request(app,'POST','/api/platform/operations',{data:{part}})).body,{operations:[]});
  assert.equal((await request(app,'POST','/api/platform/recheck',{data:{part,id}})).status,200);
  assert.equal((await request(app,'POST','/api/platform/manual-complete',{data:{part,id,confirmedFresh:false}})).status,400);
  assert.equal((await request(app,'POST','/api/platform/manual-complete',{data:{part,id,confirmedFresh:true}})).status,200);
  assert.equal((await request(app,'POST','/api/platform/operation',{data:{part:sibling,id}})).status,403);
  assert.equal((await request(app,'GET','/api/platform/evidence/'+id+'/'+'b'.repeat(64))).status,200);
  assert.equal(calls.filter(c=>c[0]==='execute').length,1);
  assert.deepEqual(fake.calls,[]);
});

test('多件工作台只在选定零件后查询字段权限，错件权限、已撤回权限及无权图片被拒绝',async()=>{
  const env=environment(),fake=fakeConnections(),calls=[];
  const id='f2f5ce3a-41ad-46f9-ac1f-843f688a4c72',sha='b'.repeat(64);
  const platform=Object.fromEntries(['operations','operation','recheck','checkExport','recordExport','manualComplete'].map(name=>[name,async()=>{}]));
  platform.execute=async(...args)=>{calls.push(args);return {id};};
  platform.image=async(selected,operation,hash)=>{
    if (selected!==sibling || operation!==id || hash!==sha) throw new RequestError(404,'未找到本件的核验图片。');
    return Buffer.from('isolated-image');
  };
  platform.savedImage=async(operation,hash)=>platform.image(sibling,operation,hash);
  const checked=[];
  let reportPart, granted=true;
  const app=createLookupApp(env,{platform,allowPartSelection:true,previewScope:'selected-part',writeEnabled:true,
    connect:fake.connect,currentUser:'fixture-user',writeAccess:async(selected,snapshot,fresh)=>{
      checked.push({selected,snapshot:snapshot?.part,fresh});
      const domains=['u8','kfu','qinzhe'].map(name=>({name,allowed:true,fields:[{table:'t',field:'q',read:true,
        update:granted && selected===sibling,writableDatabase:true}]}));
      return {part:reportPart??selected,allowed:true,domains};
    }});
  const info=(await request(app,'GET','/api/status')).body;
  assert.equal(info.previewScope,'selected-part');assert.equal(info.writeScope,'selected-part');
  assert.equal(info.part,undefined);assert.equal(info.writeAccess,undefined);
  assert.deepEqual(checked,[]);
  const path='/api/platform/execute',data={part:sibling,id,target:'QX',confirmedTarget:'QX'};
  const run=()=>request(app,'POST',path,{data});
  const lookup=await request(app,'POST','/api/lookup',{data:{part:sibling}});
  assert.deepEqual([lookup.body.writeAccess.part,lookup.body.writeAccess.allowed],[sibling,true]);
  assert.deepEqual(checked.at(-1),{selected:sibling,snapshot:sibling,fresh:false});
  reportPart=part;
  assert.equal((await run()).status,403);
  reportPart=undefined;granted=false;
  assert.equal((await run()).status,403);
  assert.equal(checked.at(-1).fresh,true);
  assert.deepEqual(calls,[]);
  granted=true;
  assert.equal((await run()).status,200);
  assert.deepEqual(calls,[[sibling,id,'QX',true]]);
  const image=sc=>'/api/platform/evidence/'+sc+'/'+id+'/'+sha;
  assert.equal((await request(app,'GET',image(sibling))).status,200);
  assert.equal((await request(app,'GET',image(part))).status,404);
  assert.equal((await request(app,'GET','/api/platform/evidence/'+id+'/'+sha)).status,200);
  assert.equal((await request(app,'GET','/api/platform/evidence/'+id+'/'+'c'.repeat(64))).status,404);
  for(const invalid of ['SC','SC42%','SC1,SC2',' SC42','sc42']) {
    assert.equal((await request(app,'POST','/api/platform/write-access',{data:{part:invalid}})).status,400);
    assert.equal((await request(app,'POST',path,{data:{...data,part:invalid}})).status,400);
  }
  assert.equal(calls.length,1);
});

// Dispatch to the actual HTTP handler, without binding a network port.
function request(app,method,url,{data,rawBody,headers={}}={}) {
  const text=rawBody ?? JSON.stringify(data);
  const req=Readable.from(text===undefined ? [] : [Buffer.from(text)]);
  Object.assign(req,{method,url,socket:{localPort:17500},headers:{host:'127.0.0.1:17500',authorization:auth,
    'content-type':'application/json','x-requested-with':'quality-sync',...headers}});
  return new Promise(resolve=>{
    const res={status:200,headers:{},writableEnded:false,
      setHeader(name,value) {this.headers[name.toLowerCase()]=value;},
      writeHead(status,headers={}) {
        this.status=status;
        for (const [name,value] of Object.entries(headers)) this.setHeader(name,value);
      },
      end(payload) {
        this.writableEnded=true;
        const text=payload?.toString();
        resolve({status:this.status,headers:this.headers,body:this.headers['content-type']?.includes('application/json') ? JSON.parse(text) : text});
      }};
    app.emit('request',req,res);
  });
}

function fakeConnections(onInspect) {
  const calls=[],state={attempt:0,fail:undefined};
  async function connect(env) {
    assert.equal(env.QUALITY_SYNC_WRITE_ENABLED,'false');
    const attempt=++state.attempt;
    calls.push([attempt,'open']);
    if (state.fail==='connect') throw new Error('internal connection details');
    const adapters=['u8','kfu','qinzhe'].map(name=>({
      name,
      async inspect(key) {
        calls.push([attempt,name,key]);
        if (onInspect) await onInspect(name,key);
        if (state.fail===name) throw new Error('private driver information');
        return {rows:[key===sibling ? {id:name,sourceKey:'333/7001/7103',value:'Q-2'} :
          {id:name,sourceKey:'333/7001/7102',value:'Q-1'}],issues:[]};
      },
      async apply() {calls.push([attempt,'write']);throw new Error('unexpected write');},
      ...(name==='u8' && {async readSalesReference(row) {
        calls.push([attempt,'sales',row.id]);
        return {status:'linked',quality:row.value==='Q-2' ? 'SIBLING-SALES' : 'FROM-SALES'};
      }}),
    }));
    return {adapters,async close() {
      calls.push([attempt,'close']);
      if (state.fail==='close') throw new Error('private close failure');
    }};
  }
  return {calls,state,connect};
}

test('按所选 SC 单独读追溯页，有查询权限即可提取，拒绝附带字段和值',async()=>{
  const url='/api/platform/trace-fields';
  const selected=[];
  let closed=0, mode='normal';
  const connect=async env=>{
    assert.equal(env.QUALITY_SYNC_WRITE_ENABLED,'false');
    return {
      async readTraceFields(sc) {
        selected.push(sc);
        if (mode==='failed') throw new Error('private SQL detail');
        return {part:mode==='mismatch' ? part : sc,cards:[],issues:[]};
      },
      async close() {closed++;},
    };
  };
  const app=createLookupApp(environment(),{platform:{},allowPartSelection:true,previewScope:'selected-part',connect});
  assert.equal((await request(app,'GET','/api/status')).body.traceFields,true);
  assert.equal((await request(app,'POST',url,{data:{part:sibling},headers:{authorization:''}})).status,401);
  assert.equal((await request(app,'POST',url,{data:{part:sibling},headers:{'x-requested-with':''}})).status,403);
  assert.equal((await request(app,'GET',url)).status,403);
  for (const data of [{part:'SC%'},{part:sibling,target:'ignored'},{part:sibling,field:'any'},{part:[sibling]}])
    assert.equal((await request(app,'POST',url,{data})).status,400);
  const fixed=createLookupApp(environment(),{part,connect});
  assert.equal((await request(fixed,'POST',url,{data:{part:sibling}})).status,403);
  assert.deepEqual(selected,[]);
  const result=await request(app,'POST',url,{data:{part:sibling}});
  assert.deepEqual(result.body,{part:sibling,cards:[],issues:[]});
  assert.equal(result.status,200);
  for (mode of ['failed','mismatch']) {
    const failure=await request(app,'POST',url,{data:{part:sibling}});
    assert.equal(failure.status,503);
    assert.match(failure.body.error,/勤哲追溯页/);
    assert.doesNotMatch(failure.body.error,/private/);
  }
  assert.deepEqual(selected,[sibling,sibling,sibling]);
  assert.equal(closed,3);
});

test('转入更正有独立预览与确认，服务只读可预览，三库同步权限不作为两处更正权限',async()=>{
  const id='c77dabee-b972-4d65-8bf4-9158f18fc2ca', target='assigned', calls=[];
  const actions=Object.fromEntries(['previewTransfer','executeTransfer','transferHistory','transferDetail'].map(method=>[
    method,async(...args)=>{calls.push([method,...args]);return method==='transferHistory' ? [] : {part,id,target};},
  ]));
  const platform={...actions,...Object.fromEntries(['execute','operations','operation','recheck','checkExport','recordExport','manualComplete','image']
    .map(method=>[method,()=>{throw new Error('Unexpected general adjustment method');}]))};
  const options={allowPartSelection:true,previewScope:'selected-part',platform,
    writeAccess:()=>{throw new Error('Unexpected broad permission check');}};
  const read=createLookupApp(environment(),options);
  const write=createLookupApp(environment(),{...options,writeEnabled:true});
  const base='/api/platform/transfer-', intent={part,id,target,confirmedTarget:target};
  assert.equal((await request(read,'GET','/api/status')).body.transferCorrection,true);
  assert.equal((await request(read,'GET','/api/status')).body.transferOccupied,true);
  assert.equal((await request(read,'POST',base+'preview',{data:{part,target}})).status,200);
  assert.equal((await request(read,'POST',base+'execute',{data:intent})).status,403);
  assert.equal((await request(write,'POST',base+'execute',{data:intent,headers:{authorization:''}})).status,401);
  for (const [data,code] of [[{...intent,confirmedTarget:'other'},400],[{...intent,id:'other'},400],
    [{...intent,part:'SC%'},400],[{...intent,table:'other'},400]])
    assert.equal((await request(write,'POST',base+'execute',{data})).status,code);
  assert.equal((await request(write,'POST',base+'execute',{data:intent})).status,200);
  assert.deepEqual((await request(write,'POST',base+'history',{data:{part}})).body,{operations:[]});
  assert.equal((await request(write,'POST',base+'detail',{data:{part,id}})).status,200);
  assert.deepEqual(calls,[['previewTransfer',part,target],['executeTransfer',part,id,target,true],['transferHistory',part],['transferDetail',part,id]]);
});

test('同图号已下发与待下发清单按单个 SC 独立分页只读查询，沿用登录与同源校验，仅在转入工作台开放',async()=>{
  const route='/api/platform/transfer-occupied', calls=[];
  const result={part,offset:0,items:[{quality:'test-quality'}],
    pending:{offset:0,items:[{quality:'pending-quality'}],nextOffset:null,total:1,issues:[]}};
  const available=['previewTransfer','executeTransfer','transferHistory','transferDetail'];
  const platform=Object.fromEntries(available.map(method=>[method,()=>assert.fail(method)]));
  let closed=0,mode;
  async function connect(settings) {
    assert.equal(settings.QUALITY_SYNC_WRITE_ENABLED,'false');
    return {
      async readTransferOccupied(selected,offset,pendingOffset) {
        calls.push([selected,offset,pendingOffset]);
        if (mode==='failed') throw new Error('private failure');
        return {...result,part:mode==='wrong-part'?sibling:selected,offset:mode==='wrong-offset'?offset+25:offset,
          pending:mode==='missing-pending'?undefined:{...result.pending,offset:mode==='wrong-pending'?pendingOffset+25:pendingOffset}};
      },
      close:async()=>{closed++;},
    };
  }
  const env={...environment(),QUALITY_SYNC_WRITE_ENABLED:'false'};
  const options={platform,connect,allowPartSelection:true,previewScope:'selected-part',writeAccess:()=>assert.fail('writeAccess')};
  const app=createLookupApp(env,options);
  const status=(await request(app,'GET','/api/status')).body;
  assert.equal(status.transferOccupied,true);
  assert.equal(status.writeEnabled,false);
  for (const [headers,code] of [[{authorization:''},401],[{origin:'http://other.invalid'},403],[{'x-requested-with':''},403]])
    assert.equal((await request(app,'POST',route,{data:{part},headers})).status,code);
  for (const data of [{},{part:'SC%'},{part:[part]},{part,target:'change'},{part,table:'override'}])
    assert.equal((await request(app,'POST',route,{data})).status,400);
  for (const offset of [-1,0.5,2147483623,Number.MAX_SAFE_INTEGER+1,'25',null,true,{}]) {
    assert.equal((await request(app,'POST',route,{data:{part,offset}})).status,400);
    assert.equal((await request(app,'POST',route,{data:{part,offset:25,pendingOffset:offset}})).status,400);
  }
  const duplicatePart='{"part":"'+part+'","part":"'+sibling+'"}';
  assert.equal((await request(app,'POST',route,{rawBody:duplicatePart})).status,400);
  const duplicateOffset='{"part":"'+part+'","offset":0,"offset":25}';
  assert.equal((await request(app,'POST',route,{rawBody:duplicateOffset})).status,400);
  const duplicatePending='{"part":"'+part+'","offset":0,"pendingOffset":0,"pending\\u004fffset":25}';
  assert.equal((await request(app,'POST',route,{rawBody:duplicatePending})).status,400);
  assert.equal((await request(app,'GET',route)).status,403);
  for (const scope of [{platform,part,previewPart:part,connect},{...options,platform:{}}]) {
    const unavailable=createLookupApp(env,scope);
    assert.equal((await request(unavailable,'GET','/api/status')).body.transferOccupied,undefined);
    assert.equal((await request(unavailable,'POST',route,{data:{part}})).status,403);
  }
  const response=await request(app,'POST',route,{data:{part}});
  assert.equal(response.status,200);
  assert.deepEqual(response.body,result);
  for (const data of [{part,offset:25},{part,pendingOffset:50},{part,offset:25,pendingOffset:75},
    {part,offset:2147483622,pendingOffset:2147483622}]) {
    const page=await request(app,'POST',route,{data});
    assert.equal(page.status,200);
    assert.equal(page.body.offset,data.offset ?? 0);
    assert.equal(page.body.pending.offset,data.pendingOffset ?? 0);
  }
  assert.deepEqual(calls,[[part,0,0],[part,25,0],[part,0,50],[part,25,75],[part,2147483622,2147483622]]);
  for (mode of ['failed','wrong-part','wrong-offset','missing-pending','wrong-pending']) {
    const failure=await request(app,'POST',route,{data:{part}});
    assert.equal(failure.status,503);
    assert.match(failure.body.error,/勤哲同图号质量编号/);
    assert.doesNotMatch(failure.body.error,/private/);
  }
  assert.equal(closed,10);
});

test('正式单件入口逐请求认证，状态和静态资源可读，只有指定 SC 进入三域查询，不创建台账',async t=>{
  const temp=await mkdtemp(join(tmpdir(),'quality-only-lookup-'));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const dataDir=join(temp,'unused-ledger');
  const fake=fakeConnections(),env={...environment(),QUALITY_SYNC_DATA_DIR:dataDir};
  const app=createLookupApp(env,{part,connect:fake.connect});
  for (const path of ['/','/app.js','/styles.css','/api/status']) {
    assert.equal((await request(app,'GET',path,{headers:{authorization:''}})).status,401);
    assert.equal((await request(app,'GET',path)).status,200);
  }
  const status=await request(app,'GET','/api/status');
  assert.deepEqual(status.body,{mode:'sqlserver',writeEnabled:false,systems:['u8','kfu','qinzhe'],lookupOnly:true,part});
  const id='30000000-0000-4000-8000-000000000000';
  for (const [method,path] of [
    ['POST','/api/preview'],['GET','/api/operations'],['GET','/api/operations/'+id],
    ...['execute','check-export','record-export','manual-complete'].map(action=>['POST','/api/operations/'+id+'/'+action]),
    ['GET','/api/operations/'+id+'/evidence/'+'a'.repeat(64)],['GET','/api/lookup'],['DELETE','/api/lookup'],
  ]) assert.equal((await request(app,method,path,{data:{part}})).status,403,path);
  for (const data of [{part:sibling},{part:part+' '},{part:part.toLowerCase()},{},{part,target:'OTHER'}])
    assert.equal((await request(app,'POST','/api/lookup',{data})).status,403);
  for (const headers of [{host:'bad.test:17500'},{origin:'http://elsewhere.test'},{'sec-fetch-site':'cross-site'},{'x-requested-with':''}])
    assert.equal((await request(app,'POST','/api/lookup',{data:{part},headers})).status,403);
  assert.equal((await request(app,'POST','/api/lookup',{data:{part},headers:{authorization:'wrong'}})).status,401);
  assert.deepEqual(fake.calls,[]);
  const result=await request(app,'POST','/api/lookup',{data:{part}});
  assert.equal(result.status,200);
  assert.equal(new Date(result.body.queriedAt).toISOString(),result.body.queriedAt);
  assert.deepEqual(result.body.salesReference,{status:'linked',quality:'FROM-SALES'});
  assert.deepEqual(result.body.domains.map(d=>[d.name,d.rows[0].value,d.issues]),[['u8','Q-1',[]],['kfu','Q-1',[]],['qinzhe','Q-1',[]]]);
  assert.deepEqual(fake.calls,[[1,'open'],[1,'u8',part],[1,'kfu',part],[1,'qinzhe',part],[1,'sales','u8'],[1,'close']]);
  assert.equal(existsSync(dataDir),false);
});

test('域初次读取失败后重新获取只读连接，可恢复查询，关闭失败显式报告',async()=>{
  const fake=fakeConnections();
  const app=createLookupApp(environment(),{part,connect:fake.connect});
  const query=()=>request(app,'POST','/api/lookup',{data:{part}});
  fake.state.fail='kfu';
  const first=await query();
  assert.equal(first.status,200);
  assert.equal(first.body.domains.find(d=>d.name==='kfu').unavailable,true);
  assert.equal(first.body.domains.find(d=>d.name==='qinzhe').rows.length,1);
  assert.ok(!JSON.stringify(first).includes('private driver'));
  fake.state.fail='connect';
  assert.equal((await query()).status,503);
  fake.state.fail='close';
  const closing=await query();
  assert.equal(closing.status,503);
  assert.match(closing.body.error,/关闭/);
  fake.state.fail=undefined;
  const recovered=await query();
  assert.ok(recovered.body.domains.every(d=>!d.unavailable && !d.issues.length));
  assert.equal(fake.state.attempt,4);
  assert.deepEqual(fake.calls.filter(([,name])=>name==='close'),[[1,'close'],[3,'close'],[4,'close']]);
});

test('正式查询须有认证，独立回调可以建立会话，未获授权不能读取状态或业务数据',async()=>{
  const fake=fakeConnections(),env=environment();
  delete env.QUALITY_SYNC_ACCESS_TOKEN;
  assert.throws(()=>createLookupApp(env,{part,connect:fake.connect}),/口令/);
  await assert.rejects(startLookupDesk(env,{part,port:0}),/口令/);
  assert.throws(()=>createLookupApp(environment(),{part:'SC'}),/完整/);
  assert.throws(()=>createLookupApp({...environment(),QUALITY_SYNC_MODE:'isolated'},{part}),/正式/);
  assert.throws(()=>createLookupApp(env,{part,authenticate:false}),/认证/);
  await assert.rejects(startLookupDesk(env,{part,port:-1}),/端口/);
  let checks=0;
  const app=createLookupApp(env,{part,connect:fake.connect,async authenticate(req,res) {
    checks++;
    if (req.url==='/fixture-login') {res.writeHead(303,{Location:'/'});res.end();return;}
    return req.headers.cookie==='fixture-session=valid';
  }});
  assert.equal((await request(app,'GET','/api/status',{headers:{host:'not-loopback:17500'}})).status,403);
  assert.equal(checks,0);
  assert.equal((await request(app,'GET','/api/status')).status,401);
  assert.equal((await request(app,'POST','/api/lookup',{data:{part}})).status,401);
  assert.equal((await request(app,'GET','/fixture-login')).status,303);
  const accepted=await request(app,'GET','/api/status',{headers:{cookie:'fixture-session=valid'}});
  assert.equal(accepted.status,200);
  assert.equal(accepted.body.part,part);
  assert.deepEqual(fake.calls,[]);
});

test('异步身份核对期间和完成后，错件查询和预览都不会接触数据库',async()=>{
  let release;
  const identity=new Promise(resolve=>{release=resolve;});
  const fake=fakeConnections();
  const app=createLookupApp(environment(),{part,connect:fake.connect,authenticate:()=>identity});
  const pending=[request(app,'POST','/api/lookup',{data:{part:sibling}}),request(app,'POST','/api/preview',{data:{part,target:'other'}})];
  assert.deepEqual(fake.calls,[]);
  release(true);
  assert.deepEqual((await Promise.all(pending)).map(r=>r.status),[403,403]);
  assert.deepEqual(fake.calls,[]);
});

test('允许选件时仅接受一个完整 SC 字符串，拦截批量、额外参数、重复键和其他业务动作',async()=>{
  const fake=fakeConnections(),env=environment();
  const app=createLookupApp(env,{part,allowPartSelection:true,connect:fake.connect});
  const status=await request(app,'GET','/api/status');
  assert.deepEqual(status.body,{mode:'sqlserver',writeEnabled:false,systems:['u8','kfu','qinzhe'],lookupOnly:true,part,allowPartSelection:true});
  for (const data of [null,[],[part],{}, {parts:[part,sibling]}, {part:[part,sibling]}, {part:null},
    {part,extra:0},{part,target:'NEW'}, {part:'SC%'},{part:'SC*'},{part:'SC_'},{part:'SC'},
    {part:part+','+sibling},{part:part+' '},{part:part+'\n'},{part:sibling.toLowerCase()},{part:'SC'+'9'.repeat(127)}]) {
    assert.equal((await request(app,'POST','/api/lookup',{data})).status,400,JSON.stringify(data));
  }
  const duplicate=JSON.stringify({part}).slice(0,-1)+',"p\\u0061rt":'+JSON.stringify(sibling)+'}';
  assert.equal((await request(app,'POST','/api/lookup',{rawBody:duplicate})).status,400);
  const id='30000000-0000-4000-8000-000000000000';
  for (const [method,path] of [
    ['POST','/api/preview'],['GET','/api/operations'],['GET','/api/operations/'+id],
    ['GET','/api/operations/'+id+'/evidence/'+'a'.repeat(64)],
    ...['execute','check-export','record-export','manual-complete'].map(action=>['POST','/api/operations/'+id+'/'+action]),
    ['POST','/api/admin'],['GET','/api/lookup'],['POST','/api/lookup?part='+sibling],
  ]) assert.equal((await request(app,method,path,{data:{part:sibling}})).status,403,path);
  assert.equal((await request(app,'POST','/api/lookup',{data:{part:sibling},headers:{authorization:'wrong'}})).status,401);
  assert.equal((await request(app,'POST','/api/lookup',{data:{part:sibling},headers:{origin:'http://elsewhere.test'}})).status,403);
  assert.throws(()=>createLookupApp(env,{part,allowPartSelection:'false'}),/布尔值/);
  assert.deepEqual(fake.calls,[]);
});

test('两个 SC 并发时分别读取对应三域和销售来源，一个零件发生读取失败不会串件或触发写入',async()=>{
  let firstArrived,releaseFirst,injectFailure=true;
  const arrived=new Promise(resolve=>{firstArrived=resolve;});
  const resume=new Promise(resolve=>{releaseFirst=resolve;});
  const fake=fakeConnections(async(name,key)=>{
    if (injectFailure && name==='qinzhe' && key===part) {
      firstArrived();
      await resume;
      throw new Error('fixture domain failure');
    }
  });
  const app=createLookupApp(environment(),{part,allowPartSelection:true,connect:fake.connect});
  const query=key=>request(app,'POST','/api/lookup',{data:{part:key}});
  const slow=query(part);
  await arrived;
  const fast=await query(sibling);
  assert.equal(fast.body.part,sibling);
  assert.ok(fast.body.domains.every(d=>!d.issues.length && d.rows[0].sourceKey==='333/7001/7103' && d.rows[0].value==='Q-2'));
  assert.equal(fast.body.salesReference.quality,'SIBLING-SALES');
  releaseFirst();
  const failed=await slow;
  assert.equal(failed.body.part,part);
  assert.equal(failed.body.domains.find(d=>d.name==='qinzhe').unavailable,true);
  assert.ok(failed.body.domains.flatMap(d=>d.rows).every(r=>r.sourceKey==='333/7001/7102' && r.value==='Q-1'));
  injectFailure=false;
  const restored=await query(part);
  assert.equal(restored.body.part,part);
  assert.ok(restored.body.domains.every(d=>!d.issues.length && d.rows[0].sourceKey==='333/7001/7102' && d.rows[0].value==='Q-1'));
  assert.equal(restored.body.salesReference.quality,'FROM-SALES');
  for (const [id,key] of [[1,part],[2,sibling],[3,part]]) {
    assert.deepEqual(fake.calls.filter(([attempt,domain])=>attempt===id && ['u8','kfu','qinzhe'].includes(domain)),
      ['u8','kfu','qinzhe'].map(name=>[id,name,key]));
  }
  assert.equal(fake.calls.filter(([,op])=>op==='write').length,0);
  assert.equal(fake.calls.filter(([,op])=>op==='close').length,3);
  assert.equal((await request(app,'GET','/api/status')).body.part,part);
});

test('无状态预览只对指定 SC 开放，拒绝越权、跨站、重复及多余字段和非法目标后才可读取',async()=>{
  const env=environment(),fake=fakeConnections(),path='/api/readonly-preview';
  const call=(app,options)=>request(app,'POST',path,options);
  const app=createLookupApp(env,{part,allowPartSelection:true,previewPart:sibling,connect:fake.connect});
  const data={part:sibling,target:'TARGET'};
  assert.equal((await request(app,'GET','/api/status')).body.previewPart,sibling);
  assert.equal((await call(createLookupApp(env,{part,connect:fake.connect}),{data})).status,403);
  assert.throws(()=>createLookupApp(env,{part,previewPart:sibling}),/范围/);
  assert.throws(()=>createLookupApp(env,{part,previewPart:'SC%'}),/完整/);
  assert.equal((await call(app,{data:{...data,part}})).status,403);
  assert.equal((await call(app,{data,headers:{authorization:'wrong'}})).status,401);
  for (const headers of [{origin:'http://elsewhere.test'},{'sec-fetch-site':'cross-site'},{'x-requested-with':''}])
    assert.equal((await call(app,{data,headers})).status,403);
  for (const invalid of [{part:sibling},{...data,execute:true},{part:[sibling],target:'NEW'},
    ...[[],null,12,'',' NEW','NEW ','A\nB','N'.repeat(4001)].map(target=>({...data,target}))])
    assert.equal((await call(app,{data:invalid})).status,400);
  const duplicate=JSON.stringify(data).slice(0,-1)+',"t\\u0061rget":"OTHER"}';
  assert.equal((await call(app,{rawBody:duplicate})).status,400);
  const id='30000000-0000-4000-8000-000000000000';
  for (const [method,otherPath] of [
    ['POST','/api/preview'],['GET',path],['GET','/api/operations'],['GET','/api/operations/'+id],
    ...['execute','check-export','record-export','manual-complete'].map(action=>['POST','/api/operations/'+id+'/'+action]),
  ]) assert.equal((await request(app,method,otherPath,{data})).status,403);
  assert.deepEqual(fake.calls,[]);
});

test('只读预览重新核对三域的原值、字段容量、合成字段和归属，保留定位与留存项，无销售行或执行台账',async t=>{
  const temp=await mkdtemp(join(tmpdir(),'quality-readonly-preview-'));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const dataDir=join(temp,'unused-ledger'),env={...environment(),QUALITY_SYNC_DATA_DIR:dataDir};
  const sourceKey='333/7001/7102',target='NEW',calls=[];
  const location={instance:'C-234',row:'1',partFields:['零件编号'],operation:'OP-12'};
  const certificate={id:'cert',templateId:'10.1',rcId:'C-234',rowNo:'1',part,component:'COMP',
    quality:'QZ-OLD',ordinaryFieldId:2066,qualityFieldId:4066,ordinaryPictureId:'A',qualityPictureId:'B'};
  const preserved=[{label:'归档',count:2,reason:'当时值'}],findings=[{label:'测量',count:1,reason:'仅图号相同'}];
  const snapshots=[
    {rows:[{id:'u',sourceKey,label:'用友生产订单 第 2 行',value:null}],issues:[]},
    {rows:[{id:'k',sourceKey,interfaceId:'90',label:'KFU 生产订单 接口行 90',value:target}],issues:[]},
    {rows:[
      {id:'q',sourceKey,label:'生产订单.质量编号',value:'QZ-OLD',sourceLocation:location},
      {id:'i',label:'单工序检验.质量编号',value:target,sourceLocation:location},
      {id:'j',label:'流转卡.组合文本',value:'QZ-OLD',storedValue:'COMP-QZ-OLD',prefix:'COMP-',sourceLocation:location},
    ],issues:[],preserved,findings,certificates:[certificate]},
  ];
  let failure;
  const adapters=['u8','kfu','qinzhe'].map((name,i)=>({
    name, async inspect(key) {
      calls.push([name,'inspect',key]);
      if (failure==='unavailable' && name==='kfu') throw new Error('private connection details');
      return structuredClone(snapshots[i]);
    },
    async validateTarget(key,value,rows) {
      calls.push([name,'check',key,value,rows.map(r=>r.id)]);
      if (name==='qinzhe' && failure==='check-error') throw new Error('private driver details');
      return failure==='conflict' && name==='qinzhe' ? ['同一制造大纲已有目标质量编号'] : [];
    },
    async apply() {calls.push([name,'write']);throw Error('unexpected write');},
    ...(name==='u8' && {async readSalesReference() {calls.push([name,'sales']);return {status:'linked',quality:'FROM-SALES'};}}),
  }));
  const app=createLookupApp(env,{part,previewPart:part,async connect(config) {
    assert.equal(config.QUALITY_SYNC_WRITE_ENABLED,'false');calls.push(['open']);
    return {adapters,async close(){calls.push(['close']);}};
  }});
  const query=()=>request(app,'POST','/api/readonly-preview',{data:{part,target}});
  let {status,body}=await query();
  assert.equal(status,200);assert.equal(body.status,'preview');assert.equal(body.part,part);assert.equal(body.target,target);
  assert.equal(new Date(body.queriedAt).toISOString(),body.queriedAt);assert.equal(body.id,undefined);
  assert.deepEqual(body.domains.map(d=>d.rows.map(r=>[r.before,r.after,r.action])),[
    [[null,target,'change']],[[target,target,'unchanged']],
    [['QZ-OLD',target,'change'],[target,target,'unchanged'],['COMP-QZ-OLD','COMP-NEW','change']],
  ]);
  const q=body.domains[2];
  assert.deepEqual(q.rows[2].sourceLocation,location);assert.deepEqual(q.preserved,preserved);
  assert.deepEqual(q.findings,findings);assert.deepEqual(q.certificates,[certificate]);
  assert.deepEqual(calls.filter(([,op])=>op==='check'),[['u8','check',part,target,['u']],['qinzhe','check',part,target,['q','j']]]);
  snapshots[0].rows[0].value='REFRESHED';
  failure='conflict';body=(await query()).body;
  assert.equal(body.domains[0].rows[0].before,'REFRESHED');assert.equal(body.status,'needs_review');
  assert.equal(body.domains[0].rows[0].action,'change');assert.equal(body.domains[1].rows[0].action,'unchanged');
  assert.ok(body.domains[2].rows.every(r=>r.action==='review'));assert.match(body.domains[2].issues.join(),/已有目标/);
  failure='check-error';body=(await query()).body;
  assert.equal(body.domains[2].unavailable,false);assert.equal(body.domains[2].rows.length,3);
  assert.match(body.domains[2].issues.join(),/字段校验未完成/);assert.ok(!JSON.stringify(body).includes('private'));
  failure='unavailable';body=(await query()).body;
  assert.equal(body.status,'needs_review');assert.equal(body.domains[1].unavailable,true);
  assert.equal(body.domains[1].rows.length,0);assert.equal(body.domains[0].rows[0].action,'review');
  assert.ok(!JSON.stringify(body).includes('private'));
  failure=undefined;snapshots[1].rows[0].sourceKey='333/7001/7103';body=(await query()).body;
  assert.equal(body.status,'needs_review');assert.ok(body.domains.every(d=>d.rows.every(r=>r.action==='review')));
  assert.ok(body.domains.every(d=>d.issues.some(message=>message.includes('共同定位'))));
  assert.equal(calls.filter(([op])=>op==='open').length,5);assert.equal(calls.filter(([op])=>op==='close').length,5);
  assert.ok(!calls.some(([,op])=>op==='write' || op==='sales'));assert.equal(existsSync(dataDir),false);
});

test('平台仅接收服务端产生的预览，保存和读取历史限于已授权件，独立于三库查询和业务操作',async()=>{
  const fake=fakeConnections(),calls=[];
  const platform={
    async catalog(){calls.push(['catalog']);return {catalog:[]};},
    async health(){calls.push(['health']);return {ok:true};},
    async remember(preview){calls.push(['remember',preview.part,preview.target]);return 'draft-A';},
    async save(sc,id){calls.push(['save',sc,id]);return {id:'record-A'};},
    async history(sc){calls.push(['history',sc]);return [{id:'record-A'}];},
    async detail(sc,id){calls.push(['detail',sc,id]);return {id};},
  };
  const env=environment();
  assert.throws(()=>createLookupApp(env,{part,platform}),/预览零件/);
  const options={part,allowPartSelection:true,previewPart:sibling,connect:fake.connect};
  const disabled=createLookupApp(env,options),app=createLookupApp(env,{...options,platform});
  assert.equal((await request(app,'GET','/api/status')).body.platform,true);
  for (const [filename,type] of [['platform.html','text/html'],['platform.js','text/javascript'],['platform.css','text/css']]) {
    const resource=await request(app,'GET','/'+filename);
    assert.equal(resource.status,200);
    assert.ok(resource.headers['content-type'].startsWith(type));
    assert.equal((await request(disabled,'GET','/'+filename)).status,403);
    assert.equal((await request(app,'GET','/'+filename,{headers:{authorization:''}})).status,401);
  }
  const base='/api/platform/';
  for (const action of ['catalog','health']) {
    assert.equal((await request(disabled,'GET',base+action)).status,403);
    assert.equal((await request(app,'GET',base+action,{headers:{authorization:''}})).status,401);
    assert.equal((await request(app,'GET',base+action)).status,200);
    assert.equal((await request(app,'POST',base+action,{data:{part:sibling}})).status,403);
  }
  assert.deepEqual(calls,[['catalog'],['health']]);
  for (const action of ['history','save','detail']) {
    const data=action==='history' ? {part:sibling} : {part:sibling,id:'record-A'};
    for (const [options,status] of [
      [{data:{...data,part}},403],[{data:{...data,domains:[]}},400],
      [{data,headers:{'x-requested-with':''}},403],[{data,headers:{authorization:''}},401],
    ]) assert.equal((await request(app,'POST',base+action,options)).status,status);
    if (action!=='history') assert.equal((await request(app,'POST',base+action,{data:{...data,id:' '}})).status,400);
    assert.equal((await request(disabled,'POST',base+action,{data})).status,403);
    assert.equal((await request(app,'GET',base+action)).status,403);
  }
  assert.equal((await request(app,'POST','/api/preview',{data:{part:sibling,target:'NEW'}})).status,403);
  assert.deepEqual(calls,[['catalog'],['health']]);assert.deepEqual(fake.calls,[]);
  const preview=await request(app,'POST','/api/readonly-preview',{data:{part:sibling,target:'NEW'}});
  assert.equal(preview.body.draftId,'draft-A');
  const saving=await request(app,'POST',base+'save',{data:{part:sibling,id:preview.body.draftId}});
  assert.deepEqual(saving.body,{id:'record-A'});
  assert.deepEqual((await request(app,'POST',base+'history',{data:{part:sibling}})).body,[{id:'record-A'}]);
  assert.deepEqual((await request(app,'POST',base+'detail',{data:{part:sibling,id:saving.body.id}})).body,{id:'record-A'});
  assert.deepEqual(calls,[['catalog'],['health'],['remember',sibling,'NEW'],['save',sibling,'draft-A'],
    ['history',sibling],['detail',sibling,'record-A']]);
  assert.equal(fake.state.attempt,1);assert.equal(fake.calls.filter(([,op])=>op==='write').length,0);
});
