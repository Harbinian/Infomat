import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import test from 'node:test';
import {createMySqlFixture} from './platform-mysql-fixture.mjs';

test('真实 MySQL 跨连接同件锁、账号和来源隔离、逐次事件以及图片回读', {
  skip:process.env.QUALITY_PLATFORM_DOCKER_TEST!=='1',timeout:200000,
},async t=>{
  const fixture=await createMySqlFixture(t);
  let store=await fixture.open();
  t.after(()=>store.close());
  const dataset='test-factory',actor='SID/u8-alice/mes-alice',part='SC90000000042';
  const owner=store.operationJournal(dataset,actor), other=store.operationJournal(dataset,'SID/u8-bob/mes-bob');
  const id=randomUUID(), image=Buffer.from('isolated-evidence'), sha=createHash('sha256').update(image).digest('hex');
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const work=owner.withPart(part,async session=>{
    const op={id,operator:actor,part,target:'NEW',status:'running',domains:[{name:'u8',attempted:true}]};
    await session.save(op,{action:'first'});
    entered.resolve();
    await release.promise;
    op.status='partial';op.domains[0].confirmedAt=new Date().toISOString();
    await session.save(op,{action:'second'},[image]);
  });
  await Promise.race([entered.promise,work]);
  try {
    await assert.rejects(other.withPart(part,()=>{}),{status:409});
    assert.deepEqual(await other.list(part),[]);
    await assert.rejects(other.detail(part,id),{status:404});
    await assert.rejects(other.image(part,id,sha),{status:404});
  } finally {release.resolve();await work;}
  await store.close();
  await fixture.restart();
  store=await fixture.open();
  const resumed=store.operationJournal(dataset,actor);
  assert.equal((await resumed.list(part))[0].status,'partial');
  assert.deepEqual((await resumed.detail(part,id)).events.map(e=>e.action),['first','second']);
  assert.deepEqual(await resumed.image(part,id,sha),image);
  assert.deepEqual(await resumed.savedImage(id,sha),image);
  await assert.rejects(resumed.savedImage(id,'0'.repeat(64)),{status:404});
  await assert.rejects(store.operationJournal(dataset,'SID/u8-bob/mes-bob').savedImage(id,sha),{status:404});
  await assert.rejects(store.operationJournal('another-factory',actor).savedImage(id,sha),{status:404});
  await assert.rejects(resumed.detail('SC1',id),{status:404});
  await assert.rejects(resumed.image('SC1',id,sha),{status:404});
  await assert.rejects(store.operationJournal('another-factory',actor).detail(part,id),{status:404});
  await store.operationJournal(dataset,'SID/u8-bob/mes-bob').withPart(part,async session=>{
    assert.equal((await session.pending())[0].id,id);
    await assert.rejects(session.get(id),{status:404});
  });
  const transferPart='SC900043',previousId=randomUUID(),nextId=randomUUID();
  await resumed.withPart(transferPart,async session=>{
    const previous={id:previousId,operator:actor,part:transferPart,target:'NEW',kind:'transfer-correction',
      status:'partial',domains:[{name:'kfu',attempted:true},{name:'qinzhe'}]};
    await session.save(previous,{action:'transfer_interrupted'});
    const successor={...previous,id:nextId,supersedes:previousId,status:'running',
      domains:[{name:'kfu',status:'pending'},{name:'qinzhe',status:'pending'}]};
    previous.supersededBy=nextId;
    await assert.rejects(session.replace(previous,{...successor,operator:'different'}),{status:403});
    assert.equal((await session.get(previousId)).supersededBy,undefined);
    await assert.rejects(session.get(nextId),{status:404});
    await session.replace(previous,successor);
    assert.equal((await session.get(previousId)).supersededBy,nextId);
    assert.deepEqual((await session.pending()).map(op=>op.id),[nextId]);
  });
});
