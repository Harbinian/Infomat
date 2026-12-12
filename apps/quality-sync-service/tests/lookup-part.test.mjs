import test from 'node:test';
import assert from 'node:assert/strict';
import { runLookup } from '../scripts/lookup-part.mjs';

const part = 'SC90000000012';
const sourceKey = '333/7001/7102';
const names = ['u8','kfu','qinzhe'];

function fixture() {
  const snapshots = new Map(names.map(name => [name,{
    rows:[{id:name,label:name,value:'OLD',sourceKey,fingerprint:'internal-preview-state'}], issues:[],
  }]));
  const calls=[];
  const adapters=names.map(name=>({
    name, async inspect(sc) {
      calls.push([name,sc]);
      const snap=snapshots.get(name);
      if (snap instanceof Error) throw snap;
      return structuredClone(snap);
    },
  }));
  let closed=0;
  return {snapshots,calls,get closed(){return closed;},
    connect:async()=>({adapters,close:async()=>{closed++;}})};
}

test('读取三个系统各自的当前值及同一来源键，返回保留项、线索、证书',async()=>{
  const f=fixture();
  f.snapshots.get('kfu').rows[0].value='K-OLD';
  const q=f.snapshots.get('qinzhe');
  q.rows.push({id:'trace-value',label:'工序记录',value:null});
  q.preserved=[{label:'归档',count:1,reason:'保留当时值'}];
  q.findings=[{label:'测量',count:1,reason:'仅同图号'}];
  q.certificates=[{id:'cert',part,quality:'OLD'}];
  const {code,result}=await runLookup([part],f);
  assert.equal(code,0);
  assert.equal(result.ok,true);
  assert.equal(result.sourceKey,sourceKey);
  assert.deepEqual(f.calls,names.map(name=>[name,part]));
  assert.equal(f.closed,1);
  assert.deepEqual(result.domains.map(d=>d.rows.map(r=>r.value)),[['OLD'],['K-OLD'],['OLD',null]]);
  assert.deepEqual(result.domains[2].sourceKeys,[sourceKey]);
  assert.deepEqual(result.domains[2].preserved,q.preserved);
  assert.deepEqual(result.domains[2].findings,q.findings);
  assert.deepEqual(result.domains[2].certificates,q.certificates);
  assert.ok(!JSON.stringify(result).includes('internal-preview-state'));
});

test('无匹配或某一系统命中另一来源时保留分域结果，不能报告共同定位成功',async()=>{
  for (const changedKey of [null,'333/7001/7103']) {
    const f=fixture();
    const q=f.snapshots.get('qinzhe');
    if (changedKey) q.rows[0].sourceKey=changedKey;
    else q.rows=[];
    const {code,result}=await runLookup([part],f);
    assert.equal(code,1);
    assert.equal(result.ok,false);
    assert.equal(result.sourceKey,null);
    assert.equal(result.domains.length,3);
    assert.ok(result.domains.every(domain=>domain.issues.some(issue=>issue.includes('共同定位'))));
    assert.equal(f.closed,1);
  }
});

test('参数缺失、多余或并非完整 SC 时不打开任何连接',async()=>{
  let connections=0;
  for (const args of [[],[part,'NEW'],['SC'],['sc12'],['SC12%'],['SC'+'1'.repeat(127)]]) {
    const {code,result}=await runLookup(args,{connect:async()=>{connections++;}});
    assert.equal(code,2);
    assert.equal(result.ok,false);
  }
  assert.equal(connections,0);
});

test('初始化及分域查询错误不输出连接异常原文，已打开的连接会关闭',async()=>{
  const message='连接异常；敏感连接参数不可输出';
  const connectFailure=await runLookup([part],{connect:async()=>{throw new Error(message);}});
  assert.equal(connectFailure.code,1);
  assert.ok(!JSON.stringify(connectFailure).includes(message));
  const f=fixture();
  f.snapshots.set('u8',new Error(message));
  const {code,result}=await runLookup([part],f);
  assert.equal(code,1);
  assert.equal(result.domains[0].unavailable,true);
  assert.ok(!JSON.stringify(result).includes(message));
  assert.equal(f.closed,1);
});
