import assert from 'node:assert/strict';
import test from 'node:test';
import { createQinzheAdapter } from '../qinzhe.mjs';
import { checkTraceFields } from './trace-fields-sql.mjs';
import { seedQinzheFixture, seedInspectedQinzheFixture, seedActiveCertificateQinzheFixture, removeQinzheFixture } from './qinzhe-fixture.mjs';

const part='SC90000000012', sibling='SC90000000013';
const fakeTypes={NVarChar:length=>length,MAX:-1};

function previewFixture(raw,issues=[]) {
  const pool={request() {
    return {input(){return this;},async query() {return {recordsets:[raw,issues.map(reason=>({label:'候选记录',reason})),[]]};}};
  }};
  return createQinzheAdapter(pool,fakeTypes).inspect(part);
}

const anchor={source:0,rt:'61.1',rc:'rc-order',rn:'1',value:null,owner0:part,header:'07001',detail:'07102'};
test('来源键按整数规范化，质量编号可以为空，且不参与行标识',async()=>{
  const before=await previewFixture([anchor]);
  const after=await previewFixture([{...anchor,value:'NEW'}]);
  assert.deepEqual(before.issues,[]);
  assert.equal(before.rows[0].value,null);
  assert.equal(before.rows[0].sourceKey,'333/7001/7102');
  assert.equal(before.rows[0].id,after.rows[0].id);
  assert.ok((await previewFixture([{...anchor,header:''}])).issues.some(text=>text.includes('订单主键')));
});

test('交叉字段或组合质量号需要核实，仅凭共享图号不会把记录放入写入集合',async()=>{
  const state=await previewFixture([anchor,{source:1,rt:'P',rc:'C',rn:'1',value:'A',owner0:sibling,owner1:part},
    {source:2,rt:'T',rc:'R',rn:'1',owner0:part,value:'A',archiveState:0},
    {source:4,rt:'T',rc:'R',rn:'1',owner0:part,value:'A',component:'X',combined:'unknown-A'}],['测量记录归属待核实']);
  assert.equal(state.rows.length,3);
  assert.ok(state.issues.some(s=>s.includes('指向其他零件')));
  assert.ok(state.issues.some(s=>s.includes('组合质量编号')));
  assert.ok(state.issues.some(s=>s.includes('测量记录归属待核实')));
});

test('在办卡声明有合格证而缺右码时阻止调整，零份和已归档卡保留原办理口径',async()=>{
  const header={source:2,rt:'10.1',rc:'current-card',rn:'1',owner0:part,value:'A',archiveState:0};
  const trace={source:4,rt:'10.1',rc:'current-card',rn:'1',owner0:part,value:'A',component:'DRAW',
    combined:'DRAW-A',ordinaryRef:'ordinaryImage',certificateRef:null,hasCertificate:0};
  for (const quantity of [null,0]) {
    const state=await previewFixture([anchor,header,{...trace,certificateQuantity:quantity}]);
    assert.deepEqual(state.certificates,[]);
    assert.deepEqual(state.issues,[]);
  }
  const withQuantity={...trace,certificateQuantity:2};
  const incomplete=await previewFixture([anchor,header,withQuantity]);
  assert.equal(incomplete.issues.length,1);
  assert.match(incomplete.issues[0],/current-card.*合格证数量大于零.*缺少右侧组合码/);
  const archived=await previewFixture([anchor,{...header,archiveState:1},withQuantity]);
  assert.deepEqual(archived.issues,[]);
  assert.deepEqual(archived.certificates,[]);
  assert.equal(archived.preserved.length,2);
});

test('正常和返工追溯页分别核对首页与本页的非空零件字段', async () => {
  for (const [headerSource, pageSource] of [[2,4],[8,9]]) {
    const card={source:headerSource,rt:'fixture',rc:'dual-owner',rn:'1',owner0:null,owner1:part,value:'A',archiveState:0};
    const page={source:pageSource,rt:card.rt,rc:card.rc,rn:'2',owner0:part,owner1:null,value:'TRACE'};
    for (const [header, tracePage] of [[card,page],[{...card,owner0:part,owner1:null},{...page,owner0:null,owner1:part}]]) {
      const state=await previewFixture([anchor,header,tracePage]);
      assert.deepEqual(state.issues,[]);
      assert.ok(state.rows.some(row=>row.value==='TRACE'));
    }
    for (const [header, tracePage] of [
      [{...card,owner0:sibling},page],[{...card,owner1:null},page],
      [card,{...page,owner1:sibling}],[card,{...page,owner0:null}]
    ]) {
      const state=await previewFixture([anchor,header,tracePage]);
      assert.ok(state.issues.length);
      assert.ok(!state.rows.some(row=>row.value==='TRACE'));
    }
  }
});

async function checkTraceOwnership(pool,sql,adapter) {
  for (const [header,page,template] of [
    ['产品制造大纲流转卡_主表','产品制造大纲流转卡临时追溯标识_主表','10.1'],
    ['返修返工制造大纲流转卡_主表','返修返工制造大纲流转卡追溯页_主表','31.1']
  ]) {
    const query=text=>pool.request().input('part',sql.NVarChar(100),part)
      .input('sibling',sql.NVarChar(100),sibling).input('template',sql.NVarChar(100),template).query(text);
    await query(`
      INSERT dbo.[${header}](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[U8零件编号],[制造大纲编号],[类别质量编号],[归档],[归档日期])
      VALUES(@template,'scope-active',1,@part,'test-outline-a','header-a',NULL,NULL),
        (@template,'scope-archived',1,@part,'test-outline-b','header-b','archived','2026-01-01'),
        (@template,'scope-other',1,@sibling,'test-outline-c','header-c',NULL,NULL);
      INSERT dbo.[${page}](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[零件质量编号])
      VALUES(@template,'scope-active',1,NULL,'','orphan'),(@template,'scope-active',2,NULL,NULL,NULL),
        (@template,'scope-archived',1,NULL,NULL,'archive-original'),(@template,'scope-other',1,NULL,NULL,'sibling-original'),
        ('different-template','scope-active',1,NULL,NULL,'other-template');
    `);
    const blocked=await adapter.inspect(part);
    assert.equal(blocked.issues.length,1,`漏查或误查 ${page} 的实例`);
    assert.match(blocked.issues[0],/scope-active/);
    assert.ok(!blocked.rows.some(row=>row.value==='orphan'));
    await assert.rejects(adapter.apply(part,'OLD',blocked));
    assert.ok(blocked.preserved.some(group=>group.label===page && group.count===1));
    await query(`UPDATE dbo.[${page}] SET [零件编号]=@part WHERE ExcelServerRTID=@template AND ExcelServerRCID='scope-active' AND ExcelServerRN=1`);
    const valid=await adapter.inspect(part);
    assert.deepEqual(valid.issues,[]);
    assert.ok(valid.rows.some(row=>row.value==='orphan'));
    if (template==='10.1') {
      for (const [field,value] of [['产品合格证数量',1],['零部件号加质量编号','DRAW-Q'],['零部件号加质量编号二维码','cert-file']]) {
        await pool.request().input('value',value).query(`UPDATE dbo.[${page}] SET [${field}]=@value
          WHERE ExcelServerRTID='10.1' AND ExcelServerRCID='scope-active' AND ExcelServerRN=2`);
        const ambiguous=await adapter.inspect(part);
        assert.equal(ambiguous.issues.length,1);
        assert.match(ambiguous.issues[0],/scope-active 第 2 行/);
        await assert.rejects(adapter.apply(part,'OLD',valid),/scope-active/);
        await query(`UPDATE dbo.[${page}] SET [${field}]=NULL WHERE ExcelServerRTID=@template AND ExcelServerRCID='scope-active' AND ExcelServerRN=2`);
      }
    }
    await adapter.apply(part,'OLD',valid);
    const saved=await query(`SELECT [零件质量编号] AS value FROM dbo.[${page}] WHERE ExcelServerRCID LIKE 'scope-%'`);
    assert.deepEqual(saved.recordset.map(row=>row.value).sort(),['OLD',null,'archive-original','sibling-original','other-template'].sort());
    await query(`DELETE FROM dbo.[${page}] WHERE ExcelServerRCID IN ('scope-active','scope-archived','scope-other');
      DELETE FROM dbo.[${header}] WHERE ExcelServerRCID IN ('scope-active','scope-archived','scope-other')`);
  }
}

const isolatedSql = {skip: !process.env.QUALITY_SYNC_TEST_SERVER};
async function withQinzheFixture(run) {
  const {default:sql}=await import('mssql');
  const server=process.env.QUALITY_SYNC_TEST_SERVER;
  assert.ok(['127.0.0.1','localhost','::1'].includes(server));
  const pool=new sql.ConnectionPool({server,port:Number(process.env.QUALITY_SYNC_TEST_PORT??17322),
    database:'QualitySyncTest_Qinzhe',user:process.env.QUALITY_SYNC_TEST_USER,password:process.env.QUALITY_SYNC_TEST_PASSWORD,
    options:{encrypt:process.env.QUALITY_SYNC_TEST_PORT!=="17323",trustServerCertificate:true}});
  await pool.connect();
  let seeded=false;
  try {
    await seedQinzheFixture(pool,sql);
    seeded=true;
    await run(pool,sql);
  } finally {
    try { if (seeded) await removeQinzheFixture(pool); } finally { await pool.close(); }
  }
}

test('按零件读取追溯页的动态有值字段并区分多卡、多行及归属冲突',isolatedSql,()=>withQinzheFixture(checkTraceFields));

test('隔离 SQL Server 验证未投产及已检各表写入、并发漂移、同号零件与复合唯一约束',isolatedSql,
  ()=>withQinzheFixture(async(pool,sql)=>{
    const adapter=createQinzheAdapter(pool,sql);
    await checkTraceOwnership(pool,sql,adapter);
    const baseline=await adapter.inspect(part);
    assert.deepEqual(baseline.issues,[]);
    assert.equal(baseline.rows.length,2);
    assert.deepEqual(await adapter.validateTarget(part,'A',baseline.rows),[]);
    assert.ok((await adapter.validateTarget(part,'x'.repeat(101),baseline.rows)).length);
    const changed=await adapter.apply(part,'A',baseline);
    assert.ok(changed.rows.every(row=>row.value==='A'));
    assert.deepEqual((await adapter.apply(part,'A',baseline)).rows,changed.rows);
    assert.ok((await adapter.inspect(sibling)).rows.every(row=>row.value==='OLD'));
    // One current list field has a legacy type. An unrelated pre-existing
    // duplicate is on outline X, while only an outline Y row needs a new value.
    await pool.request().query(`
      ALTER TABLE dbo.[工艺清单汇总_主表] ALTER COLUMN [质量编号] varchar(100);
      INSERT dbo.[已做流程卡质量编号_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[制造大纲编号],[质量编号])
        VALUES ('T','existing-outline',1,'SC90000000012','X','A'), ('T','existing-outline',2,'SC90000000013','X','A'),
               ('T','changing-outline',1,'SC90000000012','Y',NULL)`);
    const partial=await adapter.inspect(part);
    assert.deepEqual(partial.issues,[]);
    assert.deepEqual(await adapter.validateTarget(part,'A',partial.rows),[]);
    assert.ok((await adapter.validateTarget(part,'NEW',partial.rows)).some(m=>m.includes('工艺清单汇总_主表')));
    for (const [owner,oldValue] of [[part,'A'],[sibling,'A'],[part,'ALSO-CHANGING']]) {
      await pool.request().input('owner',sql.NVarChar(100),owner).input('oldValue',sql.NVarChar(100),oldValue).query(`
        INSERT dbo.[已做流程卡质量编号_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[制造大纲编号],[质量编号])
          VALUES ('T','occupied-outline',1,@owner,'Y',@oldValue)`);
      const collision=await adapter.inspect(part);
      assert.ok((await adapter.validateTarget(part,'A',collision.rows)).some(m=>m.includes('同一制造大纲')));
      await assert.rejects(adapter.apply(part,'A',collision),/同一制造大纲/);
      await pool.request().query("DELETE dbo.[已做流程卡质量编号_主表] WHERE ExcelServerRCID='occupied-outline'");
    }
    assert.ok((await adapter.apply(part,'A',partial)).rows.every(row=>row.value==='A'));
    await pool.request().query(`
      DELETE dbo.[已做流程卡质量编号_主表] WHERE ExcelServerRCID IN ('existing-outline','changing-outline');
      ALTER TABLE dbo.[工艺清单汇总_主表] ALTER COLUMN [质量编号] nvarchar(100)`);
    await seedInspectedQinzheFixture(pool,sql);
    await assert.rejects(adapter.apply(part,'B',changed),/记录或归属已变化/);
    await pool.request().query("INSERT dbo.CMM_Req_01([图号],[质量编号]) VALUES(N'DRAW2',N'OLD')");
    const inspected=await adapter.inspect(part);
    assert.deepEqual(inspected.rows.find(row=>row.label==='单工序检验_主表.类别质量编号').sourceLocation,
      {instance:'inspection',row:'1',partFields:['零件编号','U8零件编号'],operation:'op-1'});
    assert.deepEqual(inspected.rows.find(row=>row.label==='人员工时信息_主表.质量编号' && row.sourceLocation.row==='2').sourceLocation,
      {instance:'hour',row:'2',partFields:[],operation:'op-1'});
    assert.ok(inspected.findings.some(x=>x.label==='CMM_Req_01' && x.count===1));
    assert.deepEqual(inspected.issues,[]);
    assert.equal(inspected.rows.length,11);
    assert.ok(inspected.rows.some(row=>row.value===null));
    await pool.request().input('sibling',sql.NVarChar(100),sibling).query(`
      INSERT dbo.[产品制造大纲流转卡_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[制造大纲编号],[类别质量编号])
      VALUES ('T','traveler',2,@sibling,@sibling,'outline-1','OCCUPIED')`);
    assert.ok((await adapter.validateTarget(part,'OCCUPIED',inspected.rows)).some(m=>m.includes('同一制造大纲')));
    await assert.rejects(adapter.apply(part,'OCCUPIED',inspected),/同一制造大纲/);
    assert.deepEqual((await adapter.inspect(part)).rows,inspected.rows);
    const verified=await adapter.apply(part,'B',inspected);
    assert.deepEqual(verified.rows.map(r=>r.id),inspected.rows.map(r=>r.id));
    assert.ok(verified.rows.every(row=>row.value==='B'));
    assert.ok(!(await adapter.inspect(sibling)).rows.some(row=>row.value==='B'));
    await pool.request().input('part',sql.NVarChar(100),part).input('sibling',sql.NVarChar(100),sibling).query(`
      INSERT dbo.ES_WfTask VALUES(42,'W');
      INSERT dbo.ES_WorkItem VALUES('live','report',42,1),('done','report',42,2);
      INSERT dbo.[工序委外申请定价单_明细_wi](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,ExcelServerWIID,[零件编号],[U8零件编号],[工序工时明细主键],[质量编号])
        VALUES ('W','report',1,'live',@part,@part,'op-1','BEFORE'),('W','report',1,'done',@part,@part,'op-1','HISTORY'),
        ('W','report',2,'live',@sibling,@sibling,'op-other','SIBLING');
      INSERT dbo.[制造大纲流转卡归档_主表]([零件编号]) VALUES(@part);
      INSERT dbo.[大纲打印模板_主表]([零件编号]) VALUES(@part);
    `);
    const withWork=await adapter.inspect(part);
    assert.equal(withWork.rows.find(row=>row.value==='BEFORE').sourceLocation.workItem,'live');
    assert.deepEqual(withWork.issues,[]);
    assert.equal(withWork.preserved.length,3);
    assert.ok(withWork.preserved.every(x=>x.count===1));
    assert.ok(withWork.rows.some(r=>r.value==='BEFORE'));
    const confirmedWork=await adapter.apply(part,'B',withWork);
    assert.ok(confirmedWork.rows.every(r=>r.value==='B'));
    const statuses=(await pool.request().query('SELECT [质量编号] AS val FROM dbo.[工序委外申请定价单_明细_wi]')).recordset;
    assert.deepEqual(statuses.map(r=>r.val).sort(),['B','HISTORY','SIBLING']);
    await pool.request().query("UPDATE dbo.ES_WorkItem SET RcId=N'wrong' WHERE WiId=N'live'");
    assert.ok((await adapter.inspect(part)).issues.some(text=>text.includes('工作项状态')));
    await pool.request().query("UPDATE dbo.ES_WorkItem SET RcId=N'report' WHERE WiId=N'live'");
    await pool.request().query("UPDATE dbo.[产品制造大纲流转卡临时追溯标识_主表] SET [零部件号]=N'DRAW',[零部件号加质量编号]=N'DRAW-B'");
    const combined=await adapter.inspect(part);
    assert.deepEqual(combined.issues,[]);
    assert.equal(combined.rows.find(r=>r.prefix==='DRAW-').storedValue,'DRAW-B');
    assert.deepEqual(combined.rows.find(r=>r.prefix==='DRAW-').sourceLocation,
      combined.rows.find(r=>r.label==='产品制造大纲流转卡临时追溯标识_主表.零件质量编号').sourceLocation);
    const converted=await adapter.apply(part,'BC',combined);
    assert.equal(converted.rows.find(r=>r.prefix==='DRAW-').storedValue,'DRAW-BC');
    const images=(await pool.request().query('SELECT [二维码] AS firstQr,[零部件号加质量编号二维码] AS secondQr FROM dbo.[产品制造大纲流转卡临时追溯标识_主表]')).recordset;
    assert.deepEqual(images,[{firstQr:'ordinaryImage',secondQr:null}]);
    await pool.request().input('part',sql.NVarChar(100),part).query(`
      INSERT dbo.[产品制造大纲流转卡_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[制造大纲编号],[类别质量编号],[归档],[归档日期])
        VALUES('10.1','archived-card',1,@part,@part,'outline-archived','ARCH','archived','2026-01-01');
      INSERT dbo.[产品制造大纲流转卡临时追溯标识_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[零件质量编号])
        VALUES('10.1','archived-card',1,@part,@part,'ARCH');
      INSERT dbo.[产品制造大纲流转卡材料页_明细](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[质量编号材料牌号]) VALUES('10.1','archived-card',1,'ARCH-MAT');
    `);
    await pool.request().query("UPDATE dbo.[产品制造大纲流转卡临时追溯标识_主表] SET [零部件号加质量编号二维码]=N'archivedImage' WHERE ExcelServerRCID=N'archived-card'");
    const archive=await adapter.inspect(part);
    assert.deepEqual(archive.issues,[]);
    assert.ok(archive.preserved.some(x=>x.label==='产品制造大纲流转卡_主表'));
    assert.ok(archive.preserved.some(x=>x.label==='产品制造大纲流转卡临时追溯标识_主表'));
    assert.ok(archive.preserved.some(x=>x.label==='产品制造大纲流转卡材料页_明细'));
    const archiveResult=await adapter.apply(part,'BD',archive);
    assert.ok(archiveResult.rows.every(row=>row.value==='BD'));
    const hist=await pool.request().query("SELECT [类别质量编号] AS val FROM dbo.[产品制造大纲流转卡_主表] WHERE ExcelServerRCID=N'archived-card' UNION ALL SELECT [零件质量编号] FROM dbo.[产品制造大纲流转卡临时追溯标识_主表] WHERE ExcelServerRCID=N'archived-card'");
    assert.deepEqual(hist.recordset.map(r=>r.val),['ARCH','ARCH']);
    await pool.request().query("UPDATE dbo.[产品制造大纲流转卡_主表] SET [归档日期]=NULL WHERE ExcelServerRCID=N'archived-card'");
    assert.ok((await adapter.inspect(part)).issues.some(x=>x.includes('归档日期仅一项有值')));
    await pool.request().query("UPDATE dbo.[产品制造大纲流转卡_主表] SET [归档日期]='2026-01-01' WHERE ExcelServerRCID=N'archived-card'");
    await pool.request().query("UPDATE dbo.[产品制造大纲流转卡临时追溯标识_主表] SET [产品合格证数量]=1 WHERE ExcelServerRCID=N'current-card'");
    const missingRight=await adapter.inspect(part);
    assert.ok(missingRight.issues.some(s=>s.includes('current-card') && s.includes('缺少右侧组合码')));
    await assert.rejects(adapter.apply(part,'BLOCKED',archive),/缺少右侧组合码/);
    await seedActiveCertificateQinzheFixture(pool);
    const withCert=await adapter.inspect(part);
    assert.deepEqual(withCert.issues,[]);
    assert.equal(withCert.certificates.length,1);
    const cert=withCert.certificates[0];
    assert.equal(cert.templateId,'10.1');
    assert.equal(cert.rcId,'current-card');
    assert.equal(cert.component,'outline-1');
    assert.equal(cert.quality,'BD');
    assert.equal(cert.ordinaryPictureId,'ordinaryImage');
    assert.equal(cert.qualityPictureId,'certImage');
    const afterCert=await adapter.apply(part,'BE',withCert);
    assert.equal(afterCert.certificates[0].id,cert.id);
    assert.equal(afterCert.certificates[0].quality,'BE');
    await pool.request().query('UPDATE dbo.ES_2dBarcodePart SET [No]=3 WHERE StdId=180 AND PartId=2');
    assert.ok((await adapter.inspect(part)).issues.some(s=>s.includes('编码顺序')));
    await pool.request().query('UPDATE dbo.ES_2dBarcodePart SET [No]=1 WHERE StdId=180 AND PartId=2');
    await pool.request().query("UPDATE dbo.[生产工序信息_主表] SET [类别质量编号]=N'CHANGE'");
    await assert.rejects(adapter.apply(part,'C',afterCert),/已变化/);
    await pool.request().query("UPDATE dbo.[产品制造大纲流转卡临时追溯标识_主表] SET [零部件号加质量编号]=N'item-B'");
    await pool.request().query("UPDATE dbo.[产品制造大纲流转卡临时追溯标识_主表] SET [零部件号加质量编号二维码]=N'orphanImage' WHERE ExcelServerRCID=N'current-card'");
    const blocked=await adapter.inspect(part);
    assert.ok(blocked.issues.some(s=>s.includes('组合质量编号')));
    assert.ok(blocked.issues.some(s=>s.includes('产品合格证')));
    await assert.rejects(adapter.apply(part,'C',blocked),/组合质量编号/);
  }));
