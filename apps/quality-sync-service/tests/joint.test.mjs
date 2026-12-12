import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { start } from '../server.mjs';
import { connectionConfig } from '../sqlserver.mjs';
import { seedUpstreamFixture, withOtherAccountHit } from './upstream-fixture.mjs';
import { exerciseManualCompletion } from './manual-client-export.mjs';
import { checkQinzheCoverage } from './joint-qinzhe-coverage.mjs';
import { verifyPlatformWrites } from './platform-joint-http.mjs';
import { checkTransferCorrectionSql } from './transfer-correction-sql.mjs';
import { removeQinzheFixture, seedQinzheFixture, seedInspectedQinzheFixture, seedActiveCertificateQinzheFixture, seedExportCertificateQinzheFixture } from './qinzhe-fixture.mjs';

const part = 'SC90000000012';
const databases = { U8: 'QualitySyncTest_JointU8', KFU: 'QualitySyncTest_JointKFU', QINZHE: 'QualitySyncTest_JointQinzhe' };

async function startJointServer(env) {
  // node-mssql registers a single process-wide driver. Keep the HTTP application's
  // driver independent of the Tedious fixture and verification connections.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith('QUALITY_SYNC_') && key !== 'NODE_TEST_CONTEXT'));
  const worker = fork(fileURLToPath(import.meta.url), ['--joint-http-worker'], {
    env:{...inherited,...env}, execArgv:[], silent:true,
  });
  const exited = once(worker, 'exit');
  const ready = await Promise.race([
    once(worker, 'message').then(([message]) => message),
    exited.then(() => {throw new Error('隔离工作台启动失败。');}),
  ]);
  assert.ok(Number.isInteger(ready.port) && ready.port>0);
  return {
    port: ready.port,
    async stop() {
      worker.disconnect();
      const [code] = await exited;
      assert.equal(code, 0, '隔离工作台退出异常。');
    },
  };
}

async function readValues(u8, kfu, qinzhe, siblingQuality = 'OLD') {
  const [a, b, c] = await Promise.all([
    u8.request().query('SELECT Define29 AS value FROM dbo.mom_orderdetail ORDER BY MoDId'),
    kfu.request().query('SELECT [质量编号] AS value, [批号] AS lot FROM dbo.momorderdetail ORDER BY ID'),
    qinzhe.request().query(`
      SELECT 'middle' AS kind,[质量编号] AS value FROM dbo.[生产订单中间表新_明细] WHERE [零件编号]=N'SC90000000012'
      UNION ALL SELECT 'list',[质量编号] FROM dbo.[工艺清单汇总_主表] WHERE [零件编号]=N'SC90000000012'
      UNION ALL SELECT 'card',[类别质量编号] FROM dbo.[产品制造大纲流转卡_主表] WHERE [零件编号]=N'SC90000000012'
      UNION ALL SELECT 'op',[类别质量编号] FROM dbo.[生产工序信息_主表] WHERE [零件编号]=N'SC90000000012'
      UNION ALL SELECT 'inspection',[类别质量编号] FROM dbo.[单工序检验_主表] WHERE [零件编号]=N'SC90000000012'
      UNION ALL SELECT 'hour',[质量编号] FROM dbo.[人员工时信息_主表] WHERE [工序工时明细主键]=N'op-1'
      UNION ALL SELECT 'sibling',[质量编号] FROM dbo.[工艺清单汇总_主表] WHERE [零件编号]=N'SC90000000013'
      UNION ALL SELECT 'component',[质量编号] FROM dbo.[工艺清单汇总_主表] WHERE [零件编号]=N'SC90000000011'`),
  ]);
  assert.equal(c.recordset.filter(r => r.kind === 'hour').length, 2);
  assert.equal(c.recordset.find(r => r.kind === 'sibling').value, siblingQuality);
  assert.equal(c.recordset.find(r => r.kind === 'component').value, 'COMPONENT');
  assert.deepEqual(a.recordset.map(r => r.value).filter((_, i) => i !== 1), ['COMPONENT', siblingQuality]);
  assert.deepEqual(b.recordset.map(r => r.value).filter((_, i) => i !== 1), ['COMPONENT', siblingQuality, 'OTHER']);
  assert.equal(b.recordset[1].lot, 'LOT-2');
  return { u8: a.recordset[1].value, kfu: b.recordset[1].value,
    qinzhe: c.recordset.filter(r => !['sibling','component'].includes(r.kind)) };
}

function assertDomainValues(state, u8, kfu, qinzhe, inspection = qinzhe) {
  assert.equal(state.u8, u8);
  assert.equal(state.kfu, kfu);
  assert.equal(state.qinzhe.length, 7);
  assert.ok(state.qinzhe.every(row => row.value === (row.kind==='inspection' ? inspection : qinzhe)), JSON.stringify(state.qinzhe));
}

async function fixtureEsWeb(pool) {
  // The source PNGs were encoded independently as QR byte sequences ending in a single NUL.
  const raster = name => readFile(new URL('./fixtures/'+name+'.png',import.meta.url), 'base64');
  const [left,old,current] = await Promise.all(['joint-left','joint-old','joint-current'].map(raster));
  const main='产品制造大纲流转卡_主表', trace='产品制造大纲流转卡临时追溯标识_主表';
  const instances=['another-card','current-card'];
  const imageFields=[main+'.零件编号',main+'.制造大纲编号',main+'.类别质量编号',
    trace+'.零件编号',trace+'.二维码',trace+'.零部件号加质量编号二维码'];
  let saved=old, reads=0, onNextImageRead;
  const server=http.createServer(async(req,res)=>{
    try {
      const url=new URL(req.url,'http://127.0.0.1');
      if (url.pathname==='/ESWeb/api/GetToken' && req.method==='GET') {
        res.end(JSON.stringify({errcode:0,access_token:'joint-test-token',expires_in:7200})); return;
      }
      if (url.pathname!=='/ESWeb/api/GetReportData' || req.method!=='POST' || req.headers.esserver_access_token!=='joint-test-token') {
        res.writeHead(404); res.end(); return;
      }
      const chunks=[];
      for await (const chunk of req) chunks.push(chunk);
      const body=JSON.parse(Buffer.concat(chunks));
      const hasCondition=(name,value)=>body.cond.some(x=>x.dtName===main && x.fldName===name && x.value===value && x.op==='=');
      if (body.rtName!=='产品制造大纲流转卡' || !Array.isArray(body.cond) || body.cond.length!==2 ||
          !hasCondition('零件编号',part) || !hasCondition('制造大纲编号','outline-1')) {
        res.end(JSON.stringify({errcode:106})); return;
      }
      const section=(dtName,values)=>({dtName,datas:[{flds:Object.entries(values).map(([fldName,value])=>({fldName,value}))}]});
      if (body.outerFields===main+'.零件编号') {
        if (!Number.isInteger(body.pageNo) || body.pageNo<1 || body.pageSize!==100) {
          res.end(JSON.stringify({errcode:106})); return;
        }
        const offset=(body.pageNo-1)*body.pageSize;
        const records=instances.slice(offset,offset+body.pageSize).map(rcId=>({rcId,dts:[section(main,{'零件编号':part})]}));
        res.end(JSON.stringify({errcode:0,total:instances.length,pageNo:body.pageNo,records})); return;
      }
      const fields=String(body.outerFields).split(',');
      if (body.pageSize!==1 || instances[body.pageNo-1]!=='current-card' ||
          fields.length!==imageFields.length || !imageFields.every(name=>fields.includes(name))) {
        res.end(JSON.stringify({errcode:106})); return;
      }
      const row=(await pool.request().query(`SELECT [零件编号] AS part, [制造大纲编号] AS component, [类别质量编号] AS quality
        FROM dbo.[产品制造大纲流转卡_主表] WHERE ExcelServerRCID=N'current-card' AND ExcelServerRTID=N'10.1'`)).recordset[0];
      ++reads;
      if (onNextImageRead) {
        const run = onNextImageRead;
        onNextImageRead = undefined;
        await run();
      }
      res.end(JSON.stringify({errcode:0,total:instances.length,pageNo:body.pageNo,records:[{rcId:'current-card',dts:[
        section(main,{'零件编号':row.part,'制造大纲编号':row.component,'类别质量编号':row.quality}),
        section(trace,{'零件编号':row.part,'二维码':left,'零部件号加质量编号二维码':saved}),
      ]}]}));
    } catch {res.writeHead(500);res.end();}
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  return {base:'http://127.0.0.1:'+server.address().port+'/ESWeb', refresh(){saved=current;},
    duringNextImageRead(run){onNextImageRead=run;},
    readCount(){return reads;},close:()=>new Promise(ok=>server.close(ok))};
}

async function checkKfuOnlyRepair({u8,kfu,qinzhe,sql,preview,execute,post}) {
  const target='BATCH-ALIGNED', sale='SALES-QUALITY';
  await u8.request().input('target',sql.NVarChar(80),target).query(
    'UPDATE dbo.mom_orderdetail SET Define29=@target WHERE MoDId=7102');
  await kfu.request().input('sale',sql.NVarChar(80),sale).query(
    'UPDATE dbo.momorderdetail SET [质量编号]=@sale WHERE ID=8002');
  await qinzhe.request().input('target',sql.NVarChar(80),target).input('part',sql.NVarChar(100),part).query(`
    UPDATE dbo.[生产订单中间表新_明细] SET [质量编号]=@target WHERE [零件编号]=@part;
    UPDATE dbo.[工艺清单汇总_主表] SET [质量编号]=@target WHERE [零件编号]=@part;
    INSERT dbo.[产品制造大纲流转卡_主表]
      (ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[制造大纲编号],[类别质量编号],[归档],[归档日期])
      VALUES ('10.1','historical-card',1,@part,@part,'archived-outline','ARCHIVE-QUALITY','archived','2026-01-01');
    INSERT dbo.[产品制造大纲流转卡临时追溯标识_主表]
      (ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[零件质量编号])
      VALUES ('10.1','historical-card',1,@part,@part,'ARCHIVE-QUALITY');`);

  async function values() {
    const [production,sales,interfaceRows,manufacturing] = await Promise.all([
      u8.request().query('SELECT * FROM dbo.mom_orderdetail ORDER BY MoDId'),
      u8.request().query('SELECT * FROM dbo.SO_SODetails ORDER BY iSOsID'),
      kfu.request().query('SELECT * FROM dbo.momorderdetail ORDER BY ID'),
      qinzhe.request().query(`
        SELECT N'生产订单' AS kind,[零件编号] AS part,[质量编号] AS value FROM dbo.[生产订单中间表新_明细]
        UNION ALL SELECT N'工艺清单',[零件编号],[质量编号] FROM dbo.[工艺清单汇总_主表]
        UNION ALL SELECT N'归档首页',[零件编号],[类别质量编号] FROM dbo.[产品制造大纲流转卡_主表]
        UNION ALL SELECT N'归档追溯页',[零件编号],[零件质量编号] FROM dbo.[产品制造大纲流转卡临时追溯标识_主表]
        ORDER BY kind,part`),
    ]);
    return {production:production.recordset,sales:sales.recordset,kfu:interfaceRows.recordset,qinzhe:manufacturing.recordset};
  }
  const before=await values();
  assert.deepEqual(before.production.map(r=>r.Define29),['COMPONENT',target,'OLD']);
  assert.deepEqual(before.kfu.map(r=>r['质量编号']),['COMPONENT',sale,'OLD','OTHER']);
  assert.deepEqual(before.sales.map(r=>r.cDefine29),[sale]);
  assert.equal(before.qinzhe.length,8);
  assert.deepEqual(before.qinzhe.filter(r=>r.kind.startsWith('归档')).map(r=>r.value),['ARCHIVE-QUALITY','ARCHIVE-QUALITY']);
  assert.ok(before.qinzhe.filter(r=>r.part==='SC90000000013').every(r=>r.value==='OLD'));
  const expected={...before,kfu:before.kfu.map(r=>r.ID===8002?{...r,'质量编号':target}:r)};

  // Both pools were seeded into empty, name-checked Joint fixture databases.
  // Reject every UPDATE, even a no-op on some other table or a zero-row UPDATE.
  for (const pool of [u8,qinzhe]) {
    const {recordset: tables}=await pool.request().query(
      "SELECT QUOTENAME(name) AS tableName FROM sys.tables WHERE is_ms_shipped=0 AND schema_id=SCHEMA_ID('dbo') ORDER BY name");
    assert.ok(tables.length>0);
    for (const [index,table] of tables.entries()) {
      await pool.request().query(`CREATE TRIGGER dbo.fixture_no_updates_${index} ON dbo.${table.tableName} AFTER UPDATE AS
        BEGIN SET NOCOUNT ON; THROW 51007,'Unexpected UPDATE in an aligned domain',1; END`);
    }
  }
  await kfu.request().query('CREATE TABLE dbo.fixture_kfu_changes(id int,oldValue nvarchar(80),newValue nvarchar(80))');
  try {
    await kfu.request().query(`CREATE TRIGGER dbo.fixture_record_kfu_change ON dbo.momorderdetail AFTER UPDATE AS
      BEGIN SET NOCOUNT ON;
        IF (SELECT COUNT(*) FROM inserted)<>1 OR NOT EXISTS (
          SELECT 1 FROM inserted i JOIN deleted d ON d.ID=i.ID
          WHERE i.ID=8002 AND i.[账套号]=N'333' AND d.[质量编号]=N'SALES-QUALITY' AND i.[质量编号]=N'BATCH-ALIGNED')
          THROW 51008,'Unexpected KFU update or replay',1;
        INSERT dbo.fixture_kfu_changes(id,oldValue,newValue)
          SELECT i.ID,d.[质量编号],i.[质量编号] FROM inserted i JOIN deleted d ON d.ID=i.ID;
      END`);
    const source=await post('/api/lookup',{part});
    assert.equal(source.salesReference.status,'linked');
    assert.equal(source.salesReference.quality,sale);
    const first=await preview(target);
    assert.deepEqual(first.domains.map(d=>d.rows.map(r=>r.value)),[[target],[sale],[target,target]]);
    assert.equal(first.domains[2].preserved.filter(x=>x.reason.includes('归档')).reduce((n,x)=>n+x.count,0),2);
    const completed=await execute(first.id);
    function checkCompleted(op) {
      assert.equal(op.status,'complete',JSON.stringify(op.domains.map(d=>d.error)));
      assert.deepEqual(op.domains.map(d=>[d.name,d.status,d.after.map(r=>r.value)]),
        [['u8','complete',[target]],['kfu','complete',[target]],['qinzhe','complete',[target,target]]]);
    }
    async function checkStored() {
      assert.deepEqual(await values(),expected);
      assert.deepEqual((await kfu.request().query('SELECT id,oldValue,newValue FROM dbo.fixture_kfu_changes')).recordset,
        [{id:8002,oldValue:sale,newValue:target}]);
    }
    checkCompleted(completed);
    await checkStored();
    checkCompleted(await execute(first.id));
    const same=await preview(target);
    assert.notEqual(same.id,first.id);
    assert.ok(same.domains.every(d=>d.rows.every(row=>row.value===target)));
    checkCompleted(await execute(same.id));
    checkCompleted(await execute(same.id));
    assert.deepEqual((await post('/api/lookup',{part})).salesReference,source.salesReference);
    await checkStored();
  } finally {
    await kfu.request().query('DROP TABLE dbo.fixture_kfu_changes');
  }
}

async function checkPendingClientExport({u8,kfu,qinzhe,port,id}) {
  const instance='rc90000000001', target='JOINT-CERT';
  const url='http://127.0.0.1:'+port+'/api/operations/'+id;
  const directory=await mkdtemp(join(tmpdir(),'quality-joint-export-'));
  const left=join(directory,'P90001.png'), right=join(directory,'P90002.png');
  const load=name=>readFile(new URL('./fixtures/joint-'+name+'.png',import.meta.url));
  const [ordinary,old,current]=await Promise.all(['left','old','current'].map(load));
  async function check(rcId=instance) {
    const response=await fetch(url+'/check-export',{method:'POST',
      headers:{'Content-Type':'application/json','X-Requested-With':'quality-sync'},
      body:JSON.stringify({instance:rcId,directory})});
    return {ok:response.ok,data:await response.json()};
  }
  async function rejected(rcId) {
    const result=await check(rcId);
    assert.ok(!result.ok || result.data.matchesTarget===false);
  }
  async function stored() {
    const replies=await Promise.all([
      u8.request().query('SELECT MoDId,Define29 FROM dbo.mom_orderdetail ORDER BY MoDId'),
      kfu.request().query('SELECT ID,[质量编号],[批号] FROM dbo.momorderdetail ORDER BY ID'),
      qinzhe.request().query(`
        SELECT [零件编号],[质量编号] FROM dbo.[生产订单中间表新_明细] ORDER BY [零件编号];
        SELECT [零件编号],[质量编号] FROM dbo.[工艺清单汇总_主表] ORDER BY [零件编号];
        SELECT ExcelServerRCID,[类别质量编号] FROM dbo.[产品制造大纲流转卡_主表] ORDER BY ExcelServerRCID;
        SELECT ExcelServerRCID,[零件质量编号],[二维码],[零部件号加质量编号二维码]
          FROM dbo.[产品制造大纲流转卡临时追溯标识_主表] ORDER BY ExcelServerRCID;
        SELECT RcId,RtfId,PicNo,PhyFileName,FileType FROM dbo.ES_CasePic ORDER BY RcId,RtfId`),
    ]);
    return replies.map(result=>result.recordsets);
  }
  const detail=async()=>{
    const response=await fetch(url);
    assert.ok(response.ok);
    return response.json();
  };
  try {
    const journal=await detail(), before=await stored();
    assert.equal(journal.status,'certificate_pending');
    assert.ok(journal.sqlVerifiedAt && journal.events.length>0);
    assert.ok(journal.domains.every(d=>d.status==='complete' && d.after.every(row=>row.value===target)));
    assert.equal(before[0][0].find(row=>row.MoDId===7102).Define29,target);
    assert.equal(before[1][0].find(row=>row.ID===8002)['质量编号'],target);
    assert.equal(before[2][2][0]['类别质量编号'],target);
    assert.equal(before[2][3][0]['零件质量编号'],target);
    await writeFile(left,ordinary);
    await rejected(instance); // The SQL-located right image is missing.
    await writeFile(right,old);
    const stale=await check();
    assert.ok(stale.ok);
    assert.equal(stale.data.matchesTarget,false);
    assert.equal(stale.data.exportQuality,'JOINT-2');
    await writeFile(right,current);
    await rejected('rc90000000099');
    await writeFile(left,current); // A valid QR for the wrong role must not pass.
    await rejected(instance);
    await writeFile(left,ordinary);
    const good=await check();
    assert.ok(good.ok,JSON.stringify(good.data));
    assert.deepEqual([good.data.instance,good.data.part,good.data.databaseQuality,good.data.exportQuality,good.data.target,
      good.data.matchesTarget,good.data.operationStatusUpdated],[instance,part,target,target,target,true,false]);
    assert.ok(typeof good.data.message==='string' && good.data.message.length>0);
    assert.deepEqual(await stored(),before);
    assert.deepEqual(await detail(),journal);
    assert.deepEqual(await readFile(left),ordinary);
    assert.deepEqual(await readFile(right),current);

    // The exported pixels may agree with the current database after an external change.
    // They still cannot confirm this adjustment's different target.
    await qinzhe.request().query(`
      UPDATE dbo.[产品制造大纲流转卡_主表] SET [类别质量编号]='JOINT-2' WHERE ExcelServerRCID='rc90000000001';
      UPDATE dbo.[产品制造大纲流转卡临时追溯标识_主表] SET [零件质量编号]='JOINT-2' WHERE ExcelServerRCID='rc90000000001'`);
    await writeFile(right,old);
    const drifted=await stored(), result=await check();
    assert.ok(result.ok);
    assert.deepEqual([result.data.databaseQuality,result.data.exportQuality,result.data.target,result.data.matchesTarget,
      result.data.operationStatusUpdated],['JOINT-2','JOINT-2',target,false,false]);
    assert.deepEqual(await stored(),drifted);
    assert.deepEqual(await detail(),journal);
  } finally {
    await rm(directory,{recursive:true,force:true});
  }
}

async function runJointScenario(driver, scenario = 'workflow', t) {
  assert.equal(process.env.QUALITY_SYNC_TEST_SERVER, '127.0.0.1');
  const { default: sql } = await import('mssql');
  const options = { server: '127.0.0.1', port: Number(process.env.QUALITY_SYNC_TEST_PORT ?? '17322'),
    user: process.env.QUALITY_SYNC_TEST_USER, password: process.env.QUALITY_SYNC_TEST_PASSWORD,
    options: { encrypt: true, trustServerCertificate: true } };
  const directory = await mkdtemp(join(tmpdir(), 'infomat-quality-joint-'));
  const env = { QUALITY_SYNC_MODE: 'isolated', QUALITY_SYNC_PORT: '0', QUALITY_SYNC_WRITE_ENABLED: 'true',
    QUALITY_SYNC_SQL_DRIVER: driver,
    QUALITY_SYNC_DATA_DIR: directory };
  for (const [domain, database] of Object.entries(databases)) {
    const prefix = 'QUALITY_SYNC_'+domain+'_';
    for (const [key, value] of Object.entries({ SERVER: options.server, PORT: String(options.port), DATABASE: database,
      USER: options.user, PASSWORD: options.password, TRUST_SERVER_CERTIFICATE: 'true' })) env[prefix+key] = value;
  }
  // Verify the persisted values and create fixtures with a separate Tedious connection.
  const fixtureEnv = {...env, QUALITY_SYNC_SQL_DRIVER:'tedious'};
  const [u8, kfu, qinzhe] = Object.keys(databases).map(domain => new sql.ConnectionPool(connectionConfig(domain, fixtureEnv)));
  let upstreamSeeded = false, qinzheSeeded = false, instance, esweb;
  async function post(path, data) {
    const res = await fetch('http://127.0.0.1:'+instance.port+path, {
      method: 'POST', headers: { 'Content-Type':'application/json', 'X-Requested-With':'quality-sync' },
      body: JSON.stringify(data),
    });
    const result = await res.json();
    assert.ok(res.ok, (result.error ?? 'HTTP 请求失败')+' '+res.status);
    return result;
  }
  async function preview(target) {
    const op = await post('/api/preview', { part, target });
    assert.equal(op.status, 'preview', JSON.stringify(op.domains.map(d => d.issues)));
    return op;
  }
  const execute = id => post('/api/operations/'+id+'/execute', {});
  try {
    await Promise.all([u8.connect(), kfu.connect(), qinzhe.connect()]);
    await seedUpstreamFixture(u8, kfu, sql);
    upstreamSeeded = true;
    await seedQinzheFixture(qinzhe, sql);
    qinzheSeeded = true;
    if (scenario==='transfer-sql') return await checkTransferCorrectionSql({env,part,u8,kfu,qinzhe});
    if (scenario==='platform') {
      await seedInspectedQinzheFixture(qinzhe, sql);
      await verifyPlatformWrites({t,env,part,u8,kfu,qinzhe,
        verifyValues:async (first,second,third,inspection=third,siblingQuality='OLD')=>
          assertDomainValues(await readValues(u8,kfu,qinzhe,siblingQuality),first,second,third,inspection)});
      return;
    }
    if (scenario==='manual') {
      await seedExportCertificateQinzheFixture(qinzhe);
      instance=await startJointServer(env);
      await exerciseManualCompletion({u8,kfu,qinzhe,sql,base:()=>'http://127.0.0.1:'+instance.port,preview,execute,
        async restartReadOnly() {
          await instance.stop();
          instance=undefined;
          instance=await startJointServer({...env,QUALITY_SYNC_WRITE_ENABLED:'false'});
        },
      });
      return;
    }
    if (scenario==='export') {
      await seedExportCertificateQinzheFixture(qinzhe);
      instance=await startJointServer(env);
      const plan=await preview('JOINT-CERT');
      assert.deepEqual(plan.certificateChecks.map(c=>[c.rcId,c.deferred]),[['rc90000000001',true]]);
      assert.equal((await execute(plan.id)).status,'certificate_pending');
      await instance.stop();
      instance=undefined;
      instance=await startJointServer({...env,QUALITY_SYNC_WRITE_ENABLED:'false'});
      await checkPendingClientExport({u8,kfu,qinzhe,port:instance.port,id:plan.id});
      return;
    }
    if (scenario==='kfu') {
      instance=await startJointServer(env);
      await checkKfuOnlyRepair({u8,kfu,qinzhe,sql,preview,execute,post});
      return;
    }
    if (scenario==='qinzhe-coverage') {
      instance=await startJointServer(env);
      await checkQinzheCoverage({qinzhe,sql,post,preview,execute});
      return;
    }
    const lookupScript = fileURLToPath(new URL('../scripts/lookup-part.mjs',import.meta.url));
    const lookup = await promisify(execFile)(process.execPath,[lookupScript,part],{
      env:{...process.env,...env}, windowsHide:true, timeout:30000,
    });
    const report = JSON.parse(lookup.stdout);
    assert.equal(report.ok,true);
    assert.equal(report.sourceKey,'333/7001/7102');
    assert.equal(report.salesReference?.status,'linked');
    assert.equal(report.salesReference.quality,'SALES-QUALITY');
    assert.deepEqual(report.domains.map(d=>[d.name,d.rows.length]),[['u8',1],['kfu',1],['qinzhe',2]]);
    assert.ok(report.domains.every(d=>d.rows.every(row=>row.value==='OLD') && d.certificates.length===0));
    assert.deepEqual(await readdir(directory),[]);
    await seedInspectedQinzheFixture(qinzhe, sql);
    instance = await startJointServer(env);
    const salesSnapshot=await post('/api/lookup',{part});
    assert.deepEqual(salesSnapshot.salesReference,report.salesReference);
    assert.ok(salesSnapshot.domains.every(d=>!d.issues.length));
    const history=await fetch('http://127.0.0.1:'+instance.port+'/api/operations').then(r=>r.json());
    assert.equal(history.operations.length,0);
    const beforeDuplicate=await readValues(u8,kfu,qinzhe);
    const beforeConflict=await preview('STALE-KFU');
    await withOtherAccountHit(kfu,part,async()=>{
      const query=await post('/api/lookup',{part});
      const duplicate=query.domains.find(d=>d.name==='kfu');
      assert.equal(duplicate.kfuCheck.status,'multiple');
      assert.deepEqual(duplicate.kfuCheck.rows.map(r=>[r.account,r.interfaceId,r.value]),
        [['333','8002','OLD'],['444','8004','OTHER']]);
      assert.deepEqual(duplicate.rows.map(r=>r.interfaceId),['8002']);
      const blocked=await post('/api/preview',{part,target:'UNSAFE-KFU'});
      assert.equal(blocked.status,'blocked');
      assert.deepEqual(blocked.domains.find(d=>d.name==='kfu').kfuCheck,duplicate.kfuCheck);
      await assert.rejects(execute(blocked.id),/409/);
      const stopped=await execute(beforeConflict.id);
      assert.equal(stopped.status,'conflict');
      assert.ok(stopped.domains.every(d=>!d.attempted));
      assert.deepEqual(stopped.domains.find(d=>d.name==='kfu').kfuCheck,duplicate.kfuCheck);
      assert.deepEqual(await readValues(u8,kfu,qinzhe),beforeDuplicate);
    });
    await qinzhe.request().query(`UPDATE dbo.[产品制造大纲流转卡临时追溯标识_主表]
      SET [产品合格证数量]=1 WHERE ExcelServerRCID=N'current-card' AND [零件编号]=N'SC90000000012'`);
    const beforeMissingCode=await readValues(u8,kfu,qinzhe);
    const missingCode=await post('/api/preview',{part,target:'NO-CERT-IMAGE'});
    assert.equal(missingCode.status,'blocked');
    assert.ok(missingCode.domains.find(d=>d.name==='qinzhe').issues.some(message=>message.includes('合格证')));
    await assert.rejects(execute(missingCode.id),/409/);
    assert.deepEqual(await readValues(u8,kfu,qinzhe),beforeMissingCode);
    await qinzhe.request().query(`UPDATE dbo.[产品制造大纲流转卡临时追溯标识_主表]
      SET [产品合格证数量]=NULL WHERE ExcelServerRCID=N'current-card' AND [零件编号]=N'SC90000000012'`);
    const first = await preview('JOINT-1');
    const inspection = first.domains.find(d => d.name === 'qinzhe').rows.filter(row => row.label.includes('单工序检验_主表'));
    assert.ok(inspection.length > 0 && inspection.every(row => row.value === 'INSPECT'));
    const done = await execute(first.id);
    assert.equal(Object.hasOwn(done,'salesReference'),false);
    assert.equal(done.status, 'complete', JSON.stringify(done.domains.map(d => d.error)));
    assert.ok(done.domains.every(d => d.status === 'complete' && d.after.length && d.after.every(r => r.value === 'JOINT-1')));
    assertDomainValues(await readValues(u8,kfu,qinzhe), 'JOINT-1','JOINT-1','JOINT-1');
    const salesAfter=await post('/api/lookup',{part});
    assert.deepEqual(salesAfter.salesReference,report.salesReference);

    const next = await preview('JOINT-2');
    await kfu.request().query(`CREATE TRIGGER dbo.fixture_reject_step ON dbo.momorderdetail AFTER UPDATE AS
      BEGIN IF EXISTS(SELECT 1 FROM inserted WHERE ID=8002 AND [质量编号]=N'JOINT-2')
        THROW 51001, 'Joint fixture rejects KFU step', 1; END`);
    const partial = await execute(next.id);
    assert.equal(partial.status, 'partial');
    assert.deepEqual(partial.domains.map(d => d.status), ['complete','failed','pending']);
    assertDomainValues(await readValues(u8,kfu,qinzhe), 'JOINT-2','JOINT-1','JOINT-1');
    await kfu.request().query('DROP TRIGGER dbo.fixture_reject_step');
    await u8.request().query(`CREATE TRIGGER dbo.fixture_reject_replay ON dbo.mom_orderdetail AFTER UPDATE AS
      BEGIN IF EXISTS(SELECT 1 FROM inserted WHERE MoDId=7102 AND Define29=N'JOINT-2')
        THROW 51002, 'Joint fixture detects repeated write', 1; END`);
    await instance.stop();
    instance = undefined;
    instance = await startJointServer(env);
    const recovered = await execute(next.id);
    assert.equal(recovered.status, 'complete', JSON.stringify(recovered.domains.map(d => d.error)));
    assertDomainValues(await readValues(u8,kfu,qinzhe), 'JOINT-2','JOINT-2','JOINT-2');
    await u8.request().query('DROP TRIGGER dbo.fixture_reject_replay');
    const checked = await qinzhe.request().query(`
      SELECT CONVERT(char(10), CONVERT(date, [检验日期]), 23) AS day FROM dbo.[单工序检验_主表]
      WHERE [工序工时明细主键]=N'op-1'`);
    assert.equal(checked.recordset.length, 1);
    assert.equal(checked.recordset[0].day, '2026-01-02');

    const stale = await preview('NEVER-APPLY');
    await qinzhe.request().query(`
      INSERT dbo.[交付报表_明细](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[质量编号])
      VALUES(N'J',N'new-delivery',1,N'SC90000000012',N'ADDED')`);
    const expanded = await execute(stale.id);
    assert.equal(expanded.status, 'conflict');
    assertDomainValues(await readValues(u8,kfu,qinzhe), 'JOINT-2','JOINT-2','JOINT-2');
    const drift = await preview('NEVER-APPLY');
    await qinzhe.request().query(`
      UPDATE dbo.[交付报表_明细] SET [质量编号]=N'CHANGED' WHERE ExcelServerRTID=N'J' AND ExcelServerRCID=N'new-delivery' AND ExcelServerRN=1`);
    assert.equal((await execute(drift.id)).status, 'conflict');
    assertDomainValues(await readValues(u8,kfu,qinzhe), 'JOINT-2','JOINT-2','JOINT-2');
    const receipt = await qinzhe.request().query("SELECT [质量编号] AS value FROM dbo.[交付报表_明细] WHERE ExcelServerRCID=N'new-delivery'");
    assert.equal(receipt.recordset[0]?.value, 'CHANGED');

    await instance.stop();
    instance=undefined;
    await seedActiveCertificateQinzheFixture(qinzhe);
    instance=await startJointServer(env);
    const clientPreview=await preview('JOINT-DESK');
    assert.equal(clientPreview.certificateChecks.length,1);
    assert.equal(clientPreview.certificateChecks[0].deferred,true);
    const clientPending=await execute(clientPreview.id);
    assert.equal(clientPending.status,'certificate_pending');
    assert.ok(clientPending.sqlVerifiedAt);
    assertDomainValues(await readValues(u8,kfu,qinzhe),'JOINT-DESK','JOINT-DESK','JOINT-DESK');
    const clientRetry=await execute(clientPreview.id);
    assert.equal(clientRetry.status,'certificate_pending');
    assert.deepEqual(clientRetry.domains.map(d=>d.confirmedAt),clientPending.domains.map(d=>d.confirmedAt));
    await instance.stop();
    instance=undefined;
    esweb=await fixtureEsWeb(qinzhe);
    Object.assign(env,{QUALITY_SYNC_ESWEB_BASE_URL:esweb.base,QUALITY_SYNC_ESWEB_APP_KEY:'joint-key',QUALITY_SYNC_ESWEB_APP_SECRET:'joint-secret'});
    instance=await startJointServer(env);
    const certPreview=await preview('JOINT-CERT');
    assert.equal(certPreview.certificateChecks.length,1);
    const oldCheck=certPreview.certificateChecks[0];
    assert.equal(oldCheck.quality,'JOINT-2');
    assert.equal(oldCheck.read,true);
    const pending=await execute(certPreview.id);
    assert.equal(pending.status,'certificate_pending',JSON.stringify(pending.certificateChecks));
    assert.ok(pending.domains.every(d=>d.status==='complete'));
    assertDomainValues(await readValues(u8,kfu,qinzhe),'JOINT-CERT','JOINT-CERT','JOINT-CERT');
    const checkedTables=[[u8,'mom_orderdetail','MoDId=7102'],[kfu,'momorderdetail','ID=8002'],
      [qinzhe,'生产订单中间表新_明细',"[零件编号]=N'SC90000000012'"]];
    for (const [pool,table,condition] of checkedTables) {
      await pool.request().query(`CREATE TRIGGER dbo.fixture_certificate_no_rewrite ON dbo.[${table}] AFTER UPDATE AS
        BEGIN IF EXISTS(SELECT 1 FROM inserted WHERE ${condition}) THROW 51003, 'Joint fixture detects certificate re-write',1; END`);
    }
    const previousReads=esweb.readCount();
    const stillPending=await execute(certPreview.id);
    assert.equal(stillPending.status,'certificate_pending');
    assert.ok(esweb.readCount()>previousReads);
    assert.equal(stillPending.certificateChecks[0].imageSha256,oldCheck.imageSha256);
    const lastReads=esweb.readCount();
    esweb.refresh();
    esweb.duringNextImageRead(()=>qinzhe.request().query(`
      INSERT dbo.[交付报表_明细](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[质量编号])
      VALUES(N'J',N'during-certificate-scan',1,N'SC90000000012',N'LATE')`));
    const expandedDuringScan=await execute(certPreview.id);
    assert.equal(expandedDuringScan.certificateChecks[0].verified,true);
    assert.equal(expandedDuringScan.status,'partial');
    assert.equal(expandedDuringScan.domains.find(d=>d.name==='qinzhe').status,'conflict');
    await qinzhe.request().query(`DELETE dbo.[交付报表_明细] WHERE ExcelServerRCID=N'during-certificate-scan'`);
    const approved=await execute(certPreview.id);
    assert.equal(approved.status,'complete',JSON.stringify(approved.certificateChecks));
    assert.ok(esweb.readCount()>lastReads);
    assert.equal(approved.certificateChecks[0].quality,'JOINT-CERT');
    assert.equal(approved.certificateChecks[0].verified,true);
    assert.notEqual(approved.certificateChecks[0].imageSha256,oldCheck.imageSha256);
    assert.deepEqual(approved.domains.map(d=>d.confirmedAt),pending.domains.map(d=>d.confirmedAt));
    assert.ok(approved.domains.every(d=>d.status==='complete' && !d.error));
    assertDomainValues(await readValues(u8,kfu,qinzhe),'JOINT-CERT','JOINT-CERT','JOINT-CERT');
  } finally {
    try {
      if (instance) await instance.stop();
      if (esweb) await esweb.close();
      if (qinzheSeeded) await removeQinzheFixture(qinzhe);
      if (upstreamSeeded) {
        await kfu.request().query('DROP TABLE dbo.momorderdetail');
        await u8.request().query('DROP TABLE dbo.mom_orderdetail; DROP TABLE dbo.mom_order; DROP TABLE dbo.SO_SODetails');
      }
    } finally {
      await Promise.allSettled([u8.close(),kfu.close(),qinzhe.close()]);
      for (const filename of await readdir(directory)) await unlink(join(directory,filename));
      await rmdir(directory);
    }
  }
}

// Each round closes its pools and removes only its synthetic tables before the next one seeds the same databases.
if (process.argv[2]==='--joint-http-worker' && process.send) {
  const app = await start(process.env);
  process.once('disconnect', async () => {
    try { await app.stop(); } catch { process.exitCode=1; }
  });
  process.send({port:app.server.address().port});
} else {
  test('转单冲突 SQL 仅更正两处，按零组件图号识别占号并拒绝新占用及权限撤回',{
    skip:!process.env.QUALITY_SYNC_TEST_SERVER,timeout:90000,
  },()=>runJointScenario('tedious','transfer-sql'));
  test('专用 MySQL 与三套 LocalDB 的 HTTP 多件改号，跨件拒绝、部分提交独立续办及归档和销售保护',{
    skip:process.env.QUALITY_PLATFORM_DOCKER_TEST!=='1' || !process.env.QUALITY_SYNC_TEST_SERVER,timeout:240000,
  }, t=>runJointScenario('tedious','platform',t));
  for (const driver of ['tedious', 'windows-odbc']) {
    test(driver+' 真实工作台逐行更正勤哲全域活动字段，保护同单同号兄弟件', {
      skip: !process.env.QUALITY_SYNC_TEST_SERVER || (driver==='windows-odbc' && process.platform!=='win32'),
      timeout: 180000,
    }, () => runJointScenario(driver,'qinzhe-coverage'));
    test(driver+' 真实三库仅更正 KFU 销售沿用值，保护已对齐域、销售、同单件及归档，重复执行不再写入', {
      skip: !process.env.QUALITY_SYNC_TEST_SERVER || (driver==='windows-odbc' && process.platform!=='win32'),
      timeout: 180000,
    }, () => runJointScenario(driver,'kfu'));
    test(driver+' 只读 HTTP 核对已提交单证的客户端双码 PNG、当前库值与目标，保留待核验台账', {
      skip: !process.env.QUALITY_SYNC_TEST_SERVER || (driver==='windows-odbc' && process.platform!=='win32'),
      timeout: 180000,
    }, () => runJointScenario(driver,'export'));
    test(driver+' 两张导出合格证逐张登记，复扫办结、重启读取留档 PNG 与幂等回执，全程保护三库', {
      skip: !process.env.QUALITY_SYNC_TEST_SERVER || (driver==='windows-odbc' && process.platform!=='win32'),
      timeout:180000,
    }, () => runJointScenario(driver,'manual'));
    test(driver+' 真实 HTTP 联合三库回读、已检多人工时、部分失败重试和范围漂移', {
      skip: !process.env.QUALITY_SYNC_TEST_SERVER || (driver==='windows-odbc' && process.platform!=='win32'),
      timeout: 180000,
    }, () => runJointScenario(driver));
  }
}
