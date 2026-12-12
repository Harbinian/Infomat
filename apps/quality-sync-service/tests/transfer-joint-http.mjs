import assert from 'node:assert/strict';
import { withOtherAccountHit } from './upstream-fixture.mjs';

export async function verifyTransferCorrection({post,u8,kfu,qinzhe,part,other,old,restart}) {
  for (const [pool,name] of [[u8,'U8'],[kfu,'KFU'],[qinzhe,'Qinzhe']]) {
    assert.equal((await pool.request().query('SELECT DB_NAME() AS name')).recordset[0].name,'QualitySyncTest_Joint'+name);
  }
  const target='INBOUND-NEW';
  const oldKfu='INBOUND-KFU-OLD';
  await kfu.request().input('part',part).input('old',oldKfu).query(
    'UPDATE dbo.momorderdetail SET [质量编号]=@old WHERE [零件编号]=@part AND ID=8003');
  const standby='SC90000000931';
  await qinzhe.request().input('other',other).input('old',old).input('target',target).input('standby',standby).query(`
    INSERT dbo.[生产订单中间表新_明细](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[零件图号],[质量编号])
      VALUES ('61.1','awaiting-card',1,@standby,'DRAW3',@target);
    INSERT dbo.[产品制造大纲流转卡_主表]
      (ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[制造大纲编号],[类别质量编号],[归档],[归档日期])
      VALUES ('10.1','transfer-used',1,@other,'OUTLINE-USED',@old,N'已归档','2026-01-01'),
        ('10.1','transfer-other-drawing',1,@other,'OUTLINE-OTHER',@target,NULL,NULL);
    INSERT dbo.[产品制造大纲流转卡临时追溯标识_主表]
      (ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[零组件图号],[产品图号],[零部件号],[零件质量编号])
      VALUES ('10.1','transfer-used',1,@other,'DRAW3','DIFFERENT','DIFFERENT',@old),
        ('10.1','transfer-other-drawing',1,@other,'OTHER','DRAW3','DRAW3',@target);`);

  const snapshot=async()=> {
    const [a,b,c]=await Promise.all([
      u8.request().query('SELECT MoDId,Define29 FROM dbo.mom_orderdetail ORDER BY MoDId; SELECT iSOsID,cDefine29 FROM dbo.SO_SODetails ORDER BY iSOsID'),
      kfu.request().input('part',part).query(`SELECT ID,[批号] FROM dbo.momorderdetail ORDER BY ID;
        SELECT ID,[质量编号] FROM dbo.momorderdetail WHERE [零件编号]<>@part ORDER BY ID`),
      qinzhe.request().input('part',part).query(`SELECT ExcelServerRCID,[零件质量编号],[零组件图号],[零部件号] FROM dbo.[产品制造大纲流转卡临时追溯标识_主表] ORDER BY ExcelServerRCID,ExcelServerRN;
        SELECT ExcelServerRCID,[类别质量编号] FROM dbo.[产品制造大纲流转卡_主表] ORDER BY ExcelServerRCID;
        SELECT [零件编号],[质量编号] FROM dbo.[工艺清单汇总_主表] ORDER BY [零件编号];
        SELECT [类别质量编号] FROM dbo.[单工序检验_主表] ORDER BY ExcelServerRCID;
        SELECT [零件编号],[质量编号] FROM dbo.[生产订单中间表新_明细] WHERE [零件编号]<>@part ORDER BY [零件编号]`),
    ]);
    return [a,b,c].map(r=>r.recordsets);
  };
  const baseline=await snapshot();
  const readTargets=async()=>Promise.all([
    kfu.request().input('part',part).query('SELECT [质量编号] AS value FROM dbo.momorderdetail WHERE [零件编号]=@part AND ID=8003'),
    qinzhe.request().input('part',part).query('SELECT [质量编号] AS value FROM dbo.[生产订单中间表新_明细] WHERE [零件编号]=@part'),
  ]).then(rs=>rs.map(r=>r.recordset.map(row=>row.value)));

  // This login can correct the two incoming records without updating the corresponding U8 field.
  await u8.request().query('DENY UPDATE ON OBJECT::dbo.mom_orderdetail(Define29) TO public');
  try {
    const used=await post('platform/transfer-occupied',{part});
    assert.equal(used.drawing,'DRAW3');
    assert.equal(used.current,old);
    assert.equal(used.ownCardStatus,'not_issued');
    assert.equal(used.total,1);
    assert.equal(used.pending.total,1);
    assert.deepEqual(used.pending.items.map(item=>[item.quality,item.owners[0].part]),[[target,standby]]);
    assert.deepEqual(used.items.map(item=>item.quality),[old]);
    assert.ok(used.items[0].owners.some(row=>row.part===other && row.instance==='transfer-used' && row.archiveState==='archived'));
    assert.equal(used.nextOffset,null);
    assert.deepEqual(await readTargets(),[[oldKfu],[old]]);
    const beforeIssue=await post('platform/transfer-preview',{part,target});
    assert.equal(beforeIssue.status,'preview');
    const beforeDuplicate=await post('platform/transfer-preview',{part,target});
    await withOtherAccountHit(kfu,part,async()=>{
      const listing=await post('platform/transfer-occupied',{part});
      assert.equal(listing.kfuCheck.status,'multiple');
      assert.deepEqual(listing.kfuCheck.rows.map(r=>r.interfaceId),['8003','8004']);
      const rejected=await post('platform/transfer-preview',{part,target});
      assert.equal(rejected.status,'needs_review');
      assert.equal(rejected.writeAllowed,false);
      assert.deepEqual(rejected.kfuCheck,listing.kfuCheck);
      const stopped=await post('platform/transfer-execute',{part,target,id:beforeDuplicate.id,confirmedTarget:target});
      assert.equal(stopped.status,'conflict');
      assert.deepEqual(stopped.kfuCheck,listing.kfuCheck);
      assert.ok(stopped.domains.every(d=>!d.attempted));
    });
    assert.deepEqual(await readTargets(),[[oldKfu],[old]]);
    await qinzhe.request().input('part',part).query(`
      INSERT dbo.[产品制造大纲流转卡临时追溯标识_主表]
        (ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[u8零件编号],[零组件图号],[零件质量编号])
        VALUES ('10.1','sibling-archive',1,@part,'DIFFERENT','PREVIOUS');`);
    const afterIssue=await post('platform/transfer-occupied',{part});
    assert.equal(afterIssue.ownCardStatus,'issued');
    assert.equal(afterIssue.ownCards[0].archiveState,'archived');
    const held=await post('platform/transfer-preview',{part,target});
    assert.equal(held.status,'needs_review');
    assert.equal(held.writeAllowed,false);
    await post('platform/transfer-execute',{part,target,id:held.id,confirmedTarget:target},409);
    const stopped=await post('platform/transfer-execute',{part,target,id:beforeIssue.id,confirmedTarget:target});
    assert.equal(stopped.status,'conflict');
    assert.equal(stopped.ownCardStatus,'issued');
    assert.deepEqual(await readTargets(),[[oldKfu],[old]]);
    await qinzhe.request().query("DELETE FROM dbo.[产品制造大纲流转卡临时追溯标识_主表] WHERE ExcelServerRCID='sibling-archive'");

    const preview=await post('platform/transfer-preview',{part,target});
    assert.equal(preview.status,'preview',JSON.stringify(preview.issues));
    assert.equal(preview.writeAllowed,true,JSON.stringify(preview.permissionIssues));
    assert.deepEqual(preview.rows.map(row=>[row.system,row.before,row.after]),[['kfu',oldKfu,target],['qinzhe',old,target]]);
    assert.ok(preview.evidence.some(row=>row.part===other && row.instance==='transfer-used' && row.drawing==='DRAW3' && row.quality===old));
    assert.deepEqual(preview.targetEvidence,[]);
    const intent={part,id:preview.id,target,confirmedTarget:target};
    await post('platform/transfer-execute',{...intent,confirmedTarget:old},400);
    assert.deepEqual(await readTargets(),[[oldKfu],[old]]);
    await qinzhe.request().query(`CREATE TRIGGER dbo.test_transfer_stop ON dbo.[生产订单中间表新_明细] AFTER UPDATE AS
      THROW 51100,'Temporary test outage in the incoming order sheet',1;`);
    let partial;
    try { partial=await post('platform/transfer-execute',intent); }
    finally {await qinzhe.request().query('DROP TRIGGER dbo.test_transfer_stop');}
    assert.equal(partial.status,'partial',partial.message);
    assert.deepEqual(await readTargets(),[[target],[old]]);
    assert.deepEqual(await snapshot(),baseline);
    await restart();
    assert.ok((await post('platform/transfer-history',{part})).operations.some(op=>op.id===partial.id && op.status==='partial'));
    assert.ok(!(await post('platform/operations',{part})).operations.some(op=>op.id===partial.id));
    const completed=await post('platform/transfer-execute',intent);
    assert.equal(completed.status,'complete',completed.message);
    assert.ok(completed.rows.every(row=>row.readback===target));
    assert.deepEqual(await readTargets(),[[target],[target]]);
    assert.deepEqual(await snapshot(),baseline);
    assert.equal((await post('platform/transfer-detail',{part,id:completed.id})).verifiedAt,completed.verifiedAt);
    assert.equal((await post('platform/transfer-execute',intent)).verifiedAt,completed.verifiedAt);
  } finally {
    await u8.request().query('REVOKE UPDATE ON OBJECT::dbo.mom_orderdetail(Define29) FROM public');
  }

  // A newly issued card after the first commit can only be handled through a
  // separately confirmed three-system adjustment with current source evidence.
  const next='FULL-SCOPE';
  await qinzhe.request().input('standby',standby).input('target',target).query(`
    INSERT dbo.[产品制造大纲流转卡临时追溯标识_主表]
      (ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[零组件图号],[零件质量编号])
      VALUES ('10.1','standby-issued',1,@standby,'DRAW3',@target);`);
  const nowIssued=await post('platform/transfer-occupied',{part});
  assert.equal(nowIssued.pending.total,0);
  assert.ok(nowIssued.items.some(item=>item.matchesCurrent && item.owners[0].part===standby));
  const plan=await post('platform/transfer-preview',{part,target:next});
  assert.equal(plan.status,'preview');
  const intent={part,id:plan.id,target:next,confirmedTarget:next};
  await qinzhe.request().query(`CREATE TRIGGER dbo.test_transfer_stop ON dbo.[生产订单中间表新_明细] AFTER UPDATE AS
    THROW 51100,'Temporary outage before a new trace is issued',1;`);
  try {assert.equal((await post('platform/transfer-execute',intent)).status,'partial');}
  finally {await qinzhe.request().query('DROP TRIGGER dbo.test_transfer_stop');}
  await qinzhe.request().input('part',part).query(`
    INSERT dbo.[产品制造大纲流转卡临时追溯标识_主表]
      (ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[零组件图号],[零件质量编号])
      VALUES ('10.1','sibling-archive',1,@part,'DRAW3','OLD');`);
  const conflict=await post('platform/transfer-execute',intent);
  assert.equal(conflict.status,'conflict');
  assert.equal(conflict.ownCardStatus,'issued');
  assert.deepEqual(await readTargets(),[[next],[target]]);
  await post('platform/transfer-execute',intent,409);
  const full=await post('readonly-preview',{part,target:next});
  assert.equal(full.status,'preview',JSON.stringify(full.domains.map(d=>d.issues)));
  assert.deepEqual(await readTargets(),[[next],[target]]);
  const complete=await post('platform/execute',{...intent,id:full.draftId});
  assert.equal(complete.status,'complete',complete.message);
  assert.equal(complete.supersedes,plan.id);
  assert.equal((await post('platform/transfer-detail',{part,id:plan.id})).supersededBy,complete.id);
  assert.deepEqual(await readTargets(),[[next],[next]]);
  assert.equal((await u8.request().query('SELECT Define29 AS quality FROM dbo.mom_orderdetail WHERE MoDId=7103')).recordset[0].quality,next);
  assert.equal((await qinzhe.request().query("SELECT [零件质量编号] AS quality FROM dbo.[产品制造大纲流转卡临时追溯标识_主表] WHERE ExcelServerRCID='sibling-archive'")).recordset[0].quality,'OLD');
}
