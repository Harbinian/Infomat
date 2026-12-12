import assert from 'node:assert/strict';
import { createLookupAdapters, createTransferCorrectionConnection } from '../sqlserver.mjs';
import { withOtherAccountHit } from './upstream-fixture.mjs';

async function checkOccupiedList({readTransferOccupied,qinzhe,part,trace,middle}) {
  const initial=await readTransferOccupied(part);
  assert.equal(initial.kfuCheck.status,'unique');
  assert.equal(initial.ownCardStatus,'issued');
  assert.deepEqual(initial.ownCards.map(row=>row.instance),['mine']);
  assert.deepEqual([initial.drawing,initial.current,initial.total,initial.nextOffset],['DRAW2','OLD',2,null]);
  assert.deepEqual(initial.items.map(r=>[r.quality,r.matchesCurrent]),[['BOOKED',false],['OLD',true]]);
  assert.deepEqual(initial.items[1].owners.map(r=>[r.instance,r.archiveState]),[['archive','archived'],['issued','unknown']]);
  assert.ok(initial.issues.some(issue=>issue.includes('AMBIG') && issue.includes('unknown')));
  assert.ok(initial.items.every(item=>item.owners.every(owner=>owner.part!==part)));
  assert.deepEqual(initial.pending,{items:[],offset:0,nextOffset:null,total:0,issues:[]});
  await assert.rejects(readTransferOccupied(part,-1),{status:400});
  await assert.rejects(readTransferOccupied(part,0,-1),{status:400});

  // Real source collation folds case and SQL padding. Duplicate spellings
  // across trace owners must consume exactly one slot on this drawing's page.
  await qinzhe.request().query(`
    INSERT ${trace}(ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[零组件图号],[零件质量编号])
      VALUES ('10.1','collated-old',1,'SC90000000013','DRAW2','old '),
        ('10.1','collated-sc',1,'sc90000000013','DRAW2','INVALID-SC'),
        ('10.1','header-mismatch',1,'SC90000000013','DRAW2','INVALID-HEADER'),
        ('10.1','only-mine',1,'SC90000000012','DRAW2','MINE'),
        ('10.1','blank-quality',1,'SC90000000013','DRAW2',NCHAR(9)),
        ('10.1','pending-uncertain',1,NULL,'OTHER','OLD');
    INSERT ${trace}(ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[u8零件编号],[零组件图号],[零件质量编号])
      VALUES ('10.1','pending-u8',1,'SC90000000305','OTHER',NULL);
    INSERT dbo.[产品制造大纲流转卡_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[类别质量编号],[制造大纲编号])
      VALUES ('10.1','collated-old',1,'SC90000000013','old','extra-active'),
        ('10.1','header-mismatch',1,'SC90000000011','OLD','extra-conflict'),
        ('10.1','pending-without-trace',1,'SC90000000303','HEADER','extra-pending'),
        ('10.1','pending-uncertain',1,'SC90000000304','OLD','extra-uncertain');
    INSERT ${middle}(ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[零件图号],[质量编号])
      VALUES ('61.1','pending-fixture',1,'SC90000000301','DRAW2','OLD'),
        ('61.1','pending-fixture',2,'SC90000000302','DRAW2','old '),
        ('61.1','pending-fixture',3,'SC90000000303','DRAW2','HEADER'),
        ('61.1','pending-fixture',4,'SC90000000304','DRAW2','UNCERTAIN'),
        ('61.1','pending-fixture',5,'SC90000000305','DRAW2','OTHER-DRAWING-ISSUED'),
        ('61.1','pending-fixture',6,'SC90000000306','DRAW2',NCHAR(9)),
        ('61.1','pending-fixture',7,'SC90000000307','OTHER','WRONG-DRAWING'),
        ('61.1','pending-fixture',8,'SC90000000011','DRAW2','ARCHIVED'),
        ('61.1','pending-fixture',9,'sc90000000309','DRAW2','BAD-SC');
    WITH nums AS (SELECT TOP (26) ROW_NUMBER() OVER (ORDER BY object_id) AS n FROM sys.all_objects)
    INSERT ${middle}(ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[零件图号],[质量编号])
      SELECT '61.1','pending-fixture',n+10,CONCAT('SC999999',n),'DRAW2',CONCAT('P-',n) FROM nums;
    WITH nums AS (SELECT TOP (30) ROW_NUMBER() OVER (ORDER BY object_id) AS n FROM sys.all_objects)
    INSERT ${trace}(ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[零组件图号],[零件质量编号])
      SELECT '10.1',CONCAT('paged-',n),1,'SC90000000013','DRAW2',CONCAT('Q-',n) FROM nums;`);
  try {
    const [first,next,beyond]=await Promise.all([0,25,50].map(offset=>readTransferOccupied(part,offset)));
    assert.equal(first.total,32);
    assert.deepEqual([first.items.length,first.nextOffset,next.items.length,next.nextOffset,beyond.total,beyond.items.length],[25,25,7,null,32,0]);
    assert.equal(new Set([...first.items,...next.items].map(item=>item.quality)).size,32);
    const matched=first.items.find(r=>r.matchesCurrent);
    assert.deepEqual(matched.owners.map(owner=>owner.archiveState),['archived','active','unknown']);
    assert.ok(first.issues.some(issue=>issue.includes('INVALID-SC')));
    assert.ok(first.issues.some(issue=>issue.includes('INVALID-HEADER')));
    assert.deepEqual(next.pending,first.pending);
    assert.equal(first.pending.total,28);
    assert.equal(first.pending.items.length,25);
    assert.equal(first.pending.nextOffset,25);
    const secondPending=await readTransferOccupied(part,0,25);
    assert.deepEqual(secondPending.items,first.items);
    assert.equal(secondPending.pending.offset,25);
    assert.equal(secondPending.pending.items.length,3);
    assert.equal(secondPending.pending.nextOffset,null);
    const pendingItems=[...first.pending.items,...secondPending.pending.items];
    const pendingOld=pendingItems.find(item=>item.matchesCurrent);
    assert.deepEqual(pendingOld.owners,[
      {part:'SC90000000301',template:'61.1',instance:'pending-fixture',row:'1'},
      {part:'SC90000000302',template:'61.1',instance:'pending-fixture',row:'2'},
    ]);
    assert.equal(pendingItems.find(item=>item.quality==='HEADER').owners[0].part,'SC90000000303');
    assert.equal(new Set(pendingItems.filter(item=>item.quality.startsWith('P-')).map(item=>item.quality)).size,26);
    assert.ok(first.pending.issues.some(issue=>issue.includes('UNCERTAIN')));
    assert.ok(first.pending.issues.some(issue=>issue.includes('BAD-SC')));

    // Neither a U8 anchor nor KFU interface row exists for this incoming SC.
    const orphan='SC90000000991';
    await qinzhe.request().input('orphan',orphan).query(`
      INSERT ${middle}(ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[零件图号],[质量编号])
        VALUES ('61.1','orphan',1,@orphan,'DRAW2','oLD')`);
    const fromMiddle=await readTransferOccupied(orphan);
    assert.equal(fromMiddle.kfuCheck.status,'missing');
    assert.equal(fromMiddle.total,33);
    assert.equal(fromMiddle.items.filter(item=>item.matchesCurrent).length,1);
    await qinzhe.request().input('orphan',orphan).query(`INSERT ${middle}
      (ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[零件图号],[质量编号]) VALUES ('61.1','orphan',2,@orphan,'DIFFERENT','OLD')`);
    const ambiguous=await readTransferOccupied(orphan);
    assert.equal(ambiguous.drawing,null);
    assert.ok(ambiguous.issues.some(issue=>issue.includes('图号')));
  } finally {
    await qinzhe.request().query(`DELETE FROM ${trace}
      WHERE ExcelServerRCID LIKE 'paged-%' OR ExcelServerRCID IN ('collated-old','collated-sc','header-mismatch','only-mine','blank-quality','pending-uncertain','pending-u8');
      DELETE FROM dbo.[产品制造大纲流转卡_主表] WHERE ExcelServerRCID IN ('collated-old','header-mismatch','pending-uncertain','pending-without-trace');
      DELETE FROM ${middle} WHERE ExcelServerRCID='pending-fixture';
      DELETE FROM ${middle} WHERE ExcelServerRCID='orphan' AND [零件编号]='SC90000000991'`);
  }
}

export async function checkTransferCorrectionSql({env,part,u8,kfu,qinzhe}) {
  const target='FREE-2', base={...env,QUALITY_PLATFORM_WRITE_SCOPE:'selected-part'};
  const trace='dbo.[产品制造大纲流转卡临时追溯标识_主表]', middle='dbo.[生产订单中间表新_明细]';
  assert.equal((await qinzhe.request().query('SELECT DB_NAME() AS db')).recordset[0].db,'QualitySyncTest_JointQinzhe');
  await u8.request().query('DENY UPDATE ON OBJECT::dbo.mom_orderdetail TO public');
  await kfu.request().query("UPDATE dbo.momorderdetail SET [质量编号]=N'KFU-OLD' WHERE ID=8002");
  await qinzhe.request().query(`
    INSERT ${trace}(ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[u8零件编号],
      [零组件图号],[产品图号],[零部件号],[零件质量编号])
    VALUES ('10.1','mine',1,'SC90000000012',NULL,'DRAW2','X','Z','OLD'),
      ('10.1','other-drawing',1,'SC90000000013',NULL,'ELSE','DRAW2','DRAW2','OLD'),
      ('10.1','other-quality',1,'SC90000000013',NULL,'DRAW2','X','Z','BOOKED'),
      ('10.1','issued',1,NULL,'SC90000000013','DRAW2','X','Z','OLD'),
      ('10.1','archive',1,'SC90000000011',NULL,'DRAW2','X','Z','OLD'),
      ('10.1','unknown',1,NULL,NULL,'DRAW2','X','Z','AMBIG');
    INSERT dbo.[产品制造大纲流转卡_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],
      [类别质量编号],[制造大纲编号],[归档],[归档日期])
      VALUES ('10.1','archive',1,'SC90000000011','OLD','drawing-archive','Y','2026-01-01');
    DENY UPDATE ON OBJECT::${trace} TO public;
    DENY UPDATE ON OBJECT::dbo.[产品制造大纲流转卡_主表] TO public;`);
  const read=await createTransferCorrectionConnection(base,part);
  let write;
  try {
    assert.equal(read.apply,undefined);
    const issued=await read.inspect(target);
    assert.equal(issued.ownCardStatus,'issued');
    assert.equal(issued.writeAllowed,false);
    assert.ok(issued.issues.some(reason=>reason.includes('本件已下发')));
    assert.deepEqual(issued.evidence.map(r=>[r.instance,r.part,r.quality]),[
      ['archive','SC90000000011','OLD'],['issued','SC90000000013','OLD'],
    ]);
    assert.deepEqual(issued.rows.map(r=>[r.system,r.before,r.after]),[['kfu','KFU-OLD',target],['qinzhe','OLD',target]]);
    const taken=await read.inspect('BOOKED');
    assert.equal(taken.targetEvidence[0].instance,'other-quality');
    assert.ok(taken.issues.length);
    const unknown=await read.inspect('AMBIG');
    assert.ok(unknown.issues.some(s=>s.includes('归属')));
    // An unavailable KFU must not hide Qinzhe's occupied or pending reference lists.
    const offline=await createLookupAdapters({...base,QUALITY_SYNC_U8_PORT:'1',QUALITY_SYNC_KFU_PORT:'1'});
    try {
      const unavailable=await offline.readTransferOccupied(part);
      assert.equal(unavailable.kfuCheck.status,'unavailable');
      assert.equal(unavailable.total,2);
      assert.equal(unavailable.ownCardStatus,'issued');
    } finally {await offline.close();}
    const lookup=await createLookupAdapters({...base,QUALITY_SYNC_U8_PORT:'1'});
    try {
      await checkOccupiedList({readTransferOccupied:lookup.readTransferOccupied,qinzhe,part,trace,middle});
      await withOtherAccountHit(kfu,part,async()=>{
        const duplicate=await lookup.readTransferOccupied(part);
        assert.equal(duplicate.ownCardStatus,'issued');
        assert.equal(duplicate.kfuCheck.status,'multiple');
        assert.deepEqual(duplicate.kfuCheck.rows.map(r=>[r.account,r.interfaceId,r.value]),
          [['333','8002','KFU-OLD'],['444','8004','OTHER']]);
        assert.equal(duplicate.total,2);
      });
    } finally {await lookup.close();}
    write=await createTransferCorrectionConnection(base,part,true);
    await assert.rejects(write.apply('kfu',target,issued),{status:409});
    await qinzhe.request().query(`DELETE FROM ${trace} WHERE ExcelServerRCID='mine'`);
    const plan=await read.inspect(target);
    assert.equal(plan.ownCardStatus,'not_issued');
    assert.equal(plan.kfuCheck.status,'unique');
    assert.deepEqual(plan.issues,[]);
    assert.equal(plan.writeAllowed,true);
    await withOtherAccountHit(kfu,part,async()=>{
      const duplicate=await read.inspect(target);
      assert.equal(duplicate.kfuCheck.status,'multiple');
      assert.equal(duplicate.writeAllowed,false);
      assert.ok(duplicate.issues.some(reason=>reason.includes('跨账套')));
      assert.deepEqual(duplicate.rows.map(r=>[r.system,r.before]),[['kfu','KFU-OLD'],['qinzhe','OLD']]);
      await assert.rejects(write.apply('kfu',target,plan),{status:409});
      assert.equal((await kfu.request().query('SELECT [质量编号] AS v FROM dbo.momorderdetail WHERE ID=8002')).recordset[0].v,'KFU-OLD');
    });
    // A late archive with only the alternate SC must stop a previously valid plan,
    // regardless of the drawing or the presence of a quality number on the trace.
    await qinzhe.request().input('part',part).query(`
      INSERT dbo.[产品制造大纲流转卡_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],
        [类别质量编号],[制造大纲编号],[归档],[归档日期])
        VALUES ('10.1','mine-late',1,@part,'PREVIOUS','late-outline','Y','2026-01-01');
      INSERT ${trace}(ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[u8零件编号],[零组件图号])
        VALUES ('10.1','mine-late',1,@part,'OTHER');`);
    const late=await read.inspect(target);
    assert.equal(late.ownCardStatus,'issued');
    assert.equal(late.ownCards[0].archiveState,'archived');
    await assert.rejects(write.apply('kfu',target,plan),{status:409});
    assert.equal((await kfu.request().query('SELECT [质量编号] AS v FROM dbo.momorderdetail WHERE ID=8002')).recordset[0].v,'KFU-OLD');
    await qinzhe.request().query(`DELETE FROM ${trace} WHERE ExcelServerRCID='mine-late';
      INSERT ${trace}(ExcelServerRTID,ExcelServerRCID,ExcelServerRN) VALUES ('10.1','mine-late',1);`);
    const unclear=await read.inspect(target);
    assert.equal(unclear.ownCardStatus,'uncertain');
    assert.equal(unclear.writeAllowed,false);
    await assert.rejects(write.apply('kfu',target,plan),{status:409});
    await qinzhe.request().query(`DELETE FROM ${trace} WHERE ExcelServerRCID='mine-late'`);
    await qinzhe.request().query(`DENY UPDATE ON OBJECT::${middle}([质量编号]) TO public`);
    assert.equal((await read.inspect(target)).writeAllowed,false);
    await assert.rejects(write.apply('kfu',target,plan),{status:403});
    await qinzhe.request().query(`REVOKE UPDATE ON OBJECT::${middle}([质量编号]) FROM public;
      REVOKE UPDATE ON OBJECT::${trace} FROM public;
      UPDATE ${trace} SET [零件质量编号]=N'FREE-2' WHERE ExcelServerRCID=N'other-quality';
      DENY UPDATE ON OBJECT::${trace} TO public`);
    await assert.rejects(write.apply('kfu',target,plan),{status:409});
    assert.equal((await kfu.request().query('SELECT [质量编号] AS v FROM dbo.momorderdetail WHERE ID=8002')).recordset[0].v,'KFU-OLD');
    await qinzhe.request().query(`REVOKE UPDATE ON OBJECT::${trace} FROM public;
      UPDATE ${trace} SET [零件质量编号]=N'BOOKED' WHERE ExcelServerRCID=N'other-quality';
      DENY UPDATE ON OBJECT::${trace} TO public`);
    await write.apply('kfu',target,plan);
    await withOtherAccountHit(kfu,part,async()=>{
      await assert.rejects(write.apply('qinzhe',target,plan),{status:409});
      assert.equal((await qinzhe.request().input('part',part).query(
        `SELECT [质量编号] AS v FROM ${middle} WHERE [零件编号]=@part`)).recordset[0].v,'OLD');
    });
    await qinzhe.request().input('part',part).query(`INSERT ${trace}(ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号])
      VALUES ('10.1','mine-late',1,@part)`);
    await assert.rejects(write.apply('qinzhe',target,plan),{status:409});
    assert.equal((await qinzhe.request().query(`SELECT [质量编号] AS v FROM ${middle} WHERE [零件编号]='SC90000000012'`)).recordset[0].v,'OLD');
    await qinzhe.request().query(`DELETE FROM ${trace} WHERE ExcelServerRCID='mine-late'`);
    await write.apply('qinzhe',target,plan);
    const actual=await read.inspect(target,'OLD');
    assert.deepEqual(actual.rows.map(r=>r.before),[target,target]);
    assert.deepEqual(actual.evidence,plan.evidence);
    assert.equal((await u8.request().query('SELECT Define29 AS v FROM dbo.mom_orderdetail WHERE MoDId=7102')).recordset[0].v,'OLD');
    assert.deepEqual((await kfu.request().query('SELECT [质量编号] AS v FROM dbo.momorderdetail ORDER BY ID')).recordset.map(r=>r.v),
      ['COMPONENT',target,'OLD','OTHER']);
    assert.deepEqual((await qinzhe.request().query('SELECT [质量编号] AS v FROM dbo.[工艺清单汇总_主表] ORDER BY [零件编号]')).recordset.map(r=>r.v),
      ['COMPONENT','OLD','OLD']);
    assert.deepEqual((await qinzhe.request().query(`SELECT [零件质量编号] AS v FROM ${trace} ORDER BY ExcelServerRCID`)).recordset.map(r=>r.v),
      ['OLD','OLD','OLD','BOOKED','AMBIG']);
  } finally {await write?.close();await read.close();}
}
