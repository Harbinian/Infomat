import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createPlatform } from '../platform.mjs';
import { createApp } from '../server.mjs';
import { createLookupAdapters, createScopedWriteAdapters, createTransferCorrectionConnection, inspectPlatformWritePermissions, platformPermissionCache } from '../sqlserver.mjs';
import { createPartLookup, createReadOnlyPreview } from '../workflow.mjs';
import { createMySqlFixture } from './platform-mysql-fixture.mjs';
import { createLoginGateway } from '../platform-login-server.mjs';
import { verifySourceIdentity } from '../scripts/platform-source-login.mjs';
import { verifyTransferCorrection } from './transfer-joint-http.mjs';
import { withOtherAccountHit } from './upstream-fixture.mjs';

export async function verifyPlatformWrites({t, env, part, u8, kfu, qinzhe, verifyValues}) {
  assert.equal(env.QUALITY_SYNC_MODE,'isolated');
  assert.equal(env.QUALITY_SYNC_U8_DATABASE,'QualitySyncTest_JointU8');
  assert.equal(env.QUALITY_SYNC_KFU_DATABASE,'QualitySyncTest_JointKFU');
  assert.equal(env.QUALITY_SYNC_QINZHE_DATABASE,'QualitySyncTest_JointQinzhe');
  const mysql = await createMySqlFixture(t);
  let app, store, read, cookie;
  async function start() {
    store = await mysql.open();
    app = createLoginGateway({authenticate: async()=>true,health:()=>store.health(),async login({username,password}) {
      const sessionEnv = {...env,QUALITY_PLATFORM_WRITE_SCOPE:'selected-part'};
      for (const name of ['U8','KFU','QINZHE']) {
        sessionEnv['QUALITY_SYNC_'+name+'_USER']=username;
        sessionEnv['QUALITY_SYNC_'+name+'_PASSWORD']=password;
      }
      const {actor,identityLabel}=await verifySourceIdentity(sessionEnv,'integration-seat');
      read = await createLookupAdapters(sessionEnv);
      const dataset='isolated-platform-http';
      const platform = createPlatform(store,actor,{transfer:{dataset,writeEnabled:true,
        connect:(sc,write)=>createTransferCorrectionConnection(sessionEnv,sc,write)},operations:{
        dataset,scope:'selected-part',
        connectWrite:p=>createScopedWriteAdapters(sessionEnv,p),connectRead:()=>createLookupAdapters(sessionEnv),
      }});
      return {app:createApp({mode:'isolated',writeEnabled:true,authenticate:async()=>true,platform,currentUser:identityLabel,lookupDesk:{
        previewScope:'selected-part',allowPartSelection:true,
        transferOccupied:read.readTransferOccupied,
        writeAccess:platformPermissionCache((selected,snapshot)=>inspectPlatformWritePermissions(sessionEnv,selected,snapshot)),
        lookup:createPartLookup(read.adapters,{includeSalesReference:true}),preview:createReadOnlyPreview(read.adapters),
      }})};
    }});
    app.listen(0,'127.0.0.1');
    await once(app,'listening');
    const login = await fetch('http://127.0.0.1:'+app.address().port+'/api/login',{method:'POST',
      headers:{'Content-Type':'application/json','X-Requested-With':'quality-sync'},
      body:JSON.stringify({username:env.QUALITY_SYNC_U8_USER,password:env.QUALITY_SYNC_U8_PASSWORD})});
    assert.equal(login.status,200);
    cookie=login.headers.get('set-cookie').split(';')[0];
  }
  async function stop() {
    if (app) await new Promise((ok,fail)=>app.close(e=>e?fail(e):ok()));
    app = undefined;
    await read?.close(); read = undefined;
    await store?.close(); store = undefined;
  }
  async function post(route,body,status=200) {
    const response = await fetch('http://127.0.0.1:'+ app.address().port + '/api/' + route,{
      method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'quality-sync',cookie},body:JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status,status,JSON.stringify(result.error));
    return result;
  }
  const target = 'PLATFORM-JOINT';
  const sibling='SC90000000013', siblingQuality='SIBLING-NEW';
  // The two synthetic lines reference one sales row. The second has an archived card as well as current records.
  await u8.request().query(`UPDATE dbo.mom_orderdetail SET OrderType=1, OrderDId=9102, OrderCode=N'SO9000000001'
    WHERE MoId=7001 AND MoDId=7103 AND SortSeq=3 AND Define28=N'SC90000000013';
    IF @@ROWCOUNT<>1 THROW 51007,'Expected synthetic sibling',1;`);
  await qinzhe.request().query(`INSERT dbo.[产品制造大纲流转卡_主表]
    (ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[制造大纲编号],[类别质量编号],[归档],[归档日期])
    VALUES ('10.1','sibling-archive',1,'SC90000000013','SC90000000013','closed-outline','OLD','archived','2026-01-01')`);
  async function siblingReadback(active) {
    const [manufacturing,source] = await Promise.all([
      qinzhe.request().query(`SELECT [质量编号] AS value FROM dbo.[生产订单中间表新_明细] WHERE [零件编号]=N'SC90000000013'
        UNION ALL SELECT [质量编号] FROM dbo.[工艺清单汇总_主表] WHERE [零件编号]=N'SC90000000013';
        SELECT [类别质量编号] AS value FROM dbo.[产品制造大纲流转卡_主表] WHERE ExcelServerRCID=N'sibling-archive'`),
      u8.request().query('SELECT iSOsID,cDefine29 FROM dbo.SO_SODetails ORDER BY iSOsID'),
    ]);
    assert.deepEqual(manufacturing.recordsets[0].map(row=>row.value),[active,active]);
    assert.deepEqual(manufacturing.recordsets[1].map(row=>row.value),['OLD']);
    assert.deepEqual(source.recordset,[{iSOsID:9102,cDefine29:'SALES-QUALITY'}]);
  }
  try {
    await start();
    const [first,second]=await Promise.all([part,sibling].map(selected=>post('lookup',{part:selected})));
    for (const lookup of [first,second]) {
      assert.equal(lookup.salesReference.quality,'SALES-QUALITY');
      assert.equal(lookup.writeAccess.part,lookup.part);
      assert.equal(lookup.writeAccess.allowed,true);
    }
    const qinzheFields=lookup=>lookup.writeAccess.domains.find(domain=>domain.name==='qinzhe').fields.map(field=>field.table);
    assert.ok(qinzheFields(first).includes('dbo.单工序检验_主表'));
    assert.ok(!qinzheFields(second).includes('dbo.单工序检验_主表'));
    await siblingReadback('OLD');
    const preview = await post('readonly-preview',{part,target});
    assert.equal(preview.status,'preview',JSON.stringify(preview.domains.map(d=>d.issues)));
    const confirm = {part,id:preview.draftId,target,confirmedTarget:target};
    await withOtherAccountHit(kfu,part,async()=>{
      const summary=await post('lookup',{part});
      assert.equal(summary.writeAccess.allowed,false);
      const blocked=await post('readonly-preview',{part,target});
      const domain=blocked.domains.find(d=>d.name==='kfu');
      assert.equal(blocked.status,'needs_review');
      assert.deepEqual(domain.kfuCheck.rows.map(r=>r.account),['333','444']);
      assert.deepEqual(domain.rows.map(r=>r.interfaceId),['8002']);
      const denied=await post('platform/execute',confirm,409);
      assert.deepEqual(denied.kfuCheck,domain.kfuCheck);
      assert.match(denied.error,/跨账套/);
    });
    await verifyValues('OLD','OLD','OLD','INSPECT');
    await post('platform/execute',{...confirm,confirmedTarget:'another number'},400);
    await post('platform/execute',{...confirm,part:sibling},409);
    const siblingPreview=await post('readonly-preview',{part:sibling,target:siblingQuality});
    assert.equal(siblingPreview.status,'preview');
    assert.deepEqual(siblingPreview.domains.map(domain=>domain.rows.map(row=>[row.before,row.after,row.action])),[
      [['OLD',siblingQuality,'change']],[['OLD',siblingQuality,'change']],
      [['OLD',siblingQuality,'change'],['OLD',siblingQuality,'change']],
    ]);
    assert.ok(siblingPreview.domains[2].preserved.some(group=>group.reason.includes('归档')));
    const siblingConfirm={part:sibling,id:siblingPreview.draftId,target:siblingQuality,confirmedTarget:siblingQuality};
    await post('platform/execute',{...siblingConfirm,part},409);
    await post('platform/execute',{...siblingConfirm,target,confirmedTarget:target},409);
    // SQL Server exempts dbo from DENY. The standard LocalDB harness signs in with its non-dbo fixture account.
    const principal=(await qinzhe.request().query('SELECT USER_NAME() AS name')).recordset[0].name;
    if (principal !== 'dbo') {
      await qinzhe.request().query('DENY UPDATE ON OBJECT::dbo.[单工序检验_主表]([类别质量编号]) TO public');
      try {
        await post('platform/execute',confirm,403);
        const restricted=(await post('lookup',{part})).writeAccess;
        assert.equal(restricted.allowed,false);
        assert.equal(restricted.domains.find(domain=>domain.name==='qinzhe').fields.find(field=>
          field.table==='dbo.单工序检验_主表' && field.field==='类别质量编号').update,false);
        assert.equal((await post('lookup',{part:sibling})).writeAccess.allowed,true);
      } finally {
        await qinzhe.request().query('REVOKE UPDATE ON OBJECT::dbo.[单工序检验_主表]([类别质量编号]) FROM public');
      }
      t.diagnostic('同一 SQL 登录实际缺少单工序检验字段权限时，含该单据的子件在首库前被拒绝，另一件权限仍通过。');
    }
    await verifyValues('OLD','OLD','OLD','INSPECT');
    await siblingReadback('OLD');
    await kfu.request().query(`CREATE TRIGGER dbo.test_platform_kfu_stop ON dbo.momorderdetail AFTER UPDATE AS
      THROW 51001,'Synthetic outage of the platform write test',1;`);
    const partial = await post('platform/execute',confirm);
    assert.equal(partial.status,'partial',JSON.stringify(partial.domains.map(d=>d.error)));
    await verifyValues(target,'OLD','OLD','INSPECT');
    await kfu.request().query('DROP TRIGGER dbo.test_platform_kfu_stop');
    const siblingOperation=await post('platform/execute',siblingConfirm);
    assert.equal(siblingOperation.status,'complete');
    await verifyValues(target,'OLD','OLD','INSPECT',siblingQuality);
    await siblingReadback(siblingQuality);
    await post('platform/operation',{part:sibling,id:partial.id},404);
    await post('platform/operation',{part,id:siblingOperation.id},404);
    await stop();
    await mysql.restart();
    await start();
    const list = await post('platform/operations',{part});
    assert.deepEqual(list.operations.map(op=>[op.id,op.status]),[[partial.id,'partial']]);
    assert.deepEqual((await post('platform/operations',{part:sibling})).operations.map(op=>[op.id,op.status]),[[siblingOperation.id,'complete']]);
    const resumed = await post('platform/execute',{...confirm,id:partial.id});
    assert.equal(resumed.status,'complete',JSON.stringify(resumed.domains.map(d=>d.error)));
    await verifyValues(target,target,target,target,siblingQuality);
    await siblingReadback(siblingQuality);
    const detail = await post('platform/operation',{part,id:partial.id});
    assert.ok(detail.domains.every(d=>d.confirmedAt));
    assert.ok(detail.events.length);
    const repeated = await post('platform/execute',{...confirm,id:partial.id});
    assert.equal(repeated.id,partial.id);
    assert.equal(repeated.verifiedAt,resumed.verifiedAt);
    await verifyTransferCorrection({post,u8,kfu,qinzhe,part:sibling,other:part,old:siblingQuality,
      restart:async()=>{await stop();await mysql.restart();await start();}});
  } finally { await stop(); }
}
