import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PNG } from 'pngjs';
import { decodePng } from '../certificate.mjs';

const part='SC90000000012', target='JOINT-CERT';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
// OpenCV encoded this synthetic second card independently, in QR byte mode.
const secondImage=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAIQAAACECAAAAAB0L9x7AAABf0lEQVR42u2awW7DMAxDrWL//8vaqYAR2KScy6Ls5damNQiQpmgmkePvr88ABCAAAQhAAAIQjUH8XL8I8eO83J8/5/T/LKwDHX00seJMaWWlk9N1oOP5mhiC51kHX09QZ5cwGoGOPpoYhufZH2IxO6Dj/2hiNRvyphago5cm0nhEdS4kdLxCE3E4P3Y+EdDxCk24fa3mRBz6A3Q8EkTs9nZlPjiv2HUV9BO9NKF0EIVuQuWNnb9Ax/N9Qu15pZ0o6AI6euaJFbe77tr1ElnIm9DRxyeU76+0obqrIE+8Znas5oDKpWG8gTzRM2OOG1kxzAwiT/TNE6szhcqa18wRZhYFs6N1P6F6hRB+UNUXdPQ5d6jZ7zqtk2wJHT004d6PUh1WmD4DOvrmCeUPKjdW8iR5om/GdM85XA51a0JHP02488jurJGFrAod79KEO1eovMozsP79RCUPzO/p7jpQ5xXQ0aOfqPQMrr/YdRdkzF6agA5AAAIQgAAEIABxeP0CoQSSCkRkKZsAAAAASUVORK5CYII=','base64');

async function addSecondCertificate(pool) {
  await pool.request().query(`
    IF DB_NAME()<>N'QualitySyncTest_JointQinzhe' THROW 51006,'Expected joint Qinzhe fixture',1;
    INSERT dbo.[产品制造大纲流转卡_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[制造大纲编号],[类别质量编号])
      VALUES ('10.1','rc90000000002',1,'SC90000000012','SC90000000012','outline-2','JOINT-2');
    INSERT dbo.[产品制造大纲流转卡临时追溯标识_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],
      [零件质量编号],[产品合格证数量],[二维码],[零部件号加质量编号二维码])
      VALUES ('10.1','rc90000000002',1,'SC90000000012','SC90000000012','JOINT-2',1,'P90003','P90004');
    INSERT dbo.ES_CasePic(RcId,RtfId,PicNo,PhyFileName,FileType)
      VALUES ('rc90000000002',2066,'P90003','P_rc90000000002_P90003.png','.png'),
             ('rc90000000002',4066,'P90004','P_rc90000000002_P90004.png','.png')`);
}

async function guardBusinessWrites(u8,kfu,qinzhe) {
  // Created after the original commits. Every later business-table DML by the service fails,
  // including an otherwise invisible UPDATE that writes an identical value.
  const tables=[[u8,['mom_order','mom_orderdetail','SO_SODetails']],[kfu,['momorderdetail']],
    [qinzhe,['生产订单中间表新_明细','工艺清单汇总_主表','产品制造大纲流转卡_主表','产品制造大纲流转卡临时追溯标识_主表','ES_CasePic']]];
  for (const [pool,names] of tables) {
    for (const [i,table] of names.entries()) {
      await pool.request().query(`CREATE TRIGGER dbo.fixture_manual_evidence_${i} ON dbo.[${table}] AFTER INSERT,UPDATE,DELETE AS
        BEGIN IF ISNULL(TRY_CONVERT(int,SESSION_CONTEXT(N'manual_fixture_edit')),0)<>1
          THROW 51010,'Manual evidence must not write source data',1; END`);
    }
  }
}

async function changeU8(u8,sql,value) {
  await u8.request().input('value',sql.NVarChar(80),value).query(`
    BEGIN TRY
      EXEC sys.sp_set_session_context @key=N'manual_fixture_edit',@value=1;
      UPDATE dbo.mom_orderdetail SET Define29=@value WHERE MoId=7001 AND MoDId=7102;
      IF @@ROWCOUNT<>1 THROW 51011,'Expected only the joint fixture row',1;
      EXEC sys.sp_set_session_context @key=N'manual_fixture_edit',@value=NULL;
    END TRY BEGIN CATCH
      EXEC sys.sp_set_session_context @key=N'manual_fixture_edit',@value=NULL;
      THROW;
    END CATCH`);
}

async function snapshotSources(u8,kfu,qinzhe) {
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
  return replies.map(r=>r.recordsets);
}

export async function exerciseManualCompletion({u8,kfu,qinzhe,sql,base,preview,execute,restartReadOnly}) {
  await addSecondCertificate(qinzhe);
  const root=await mkdtemp(join(tmpdir(),'quality-manual-export-'));
  const raster=name=>readFile(new URL('./fixtures/joint-'+name+'.png',import.meta.url));
  const [ordinary,current]=await Promise.all(['left','current'].map(raster));
  const cards=[
    {instance:'rc90000000001',component:'outline-1',ordinaryPictureId:'P90001',qualityPictureId:'P90002',right:current},
    {instance:'rc90000000002',component:'outline-2',ordinaryPictureId:'P90003',qualityPictureId:'P90004',right:secondImage},
  ].map(c=>({...c,directory:join(root,c.instance)}));
  const [first,second]=cards;
  const file=(c,side)=>join(c.directory,c[side+'PictureId']+'.png');
  const checkEvidence=(entries,expected,operator)=>{
    assert.equal(entries.length,expected.length);
    for (const card of expected) {
      const entry=entries.find(item=>item.instance===card.instance);
      assert.ok(entry,card.instance);
      assert.deepEqual([entry.part,entry.component,entry.quality,entry.operator,resolve(entry.directory),
        entry.ordinaryPictureId,entry.qualityPictureId],
        [part,card.component,target,operator,card.directory,card.ordinaryPictureId,card.qualityPictureId]);
      assert.ok(Number.isFinite(Date.parse(entry.checkedAt)));
      assert.equal(entry.images.length,2);
      assert.equal(new Set(entry.images.map(i=>i.role)).size,2);
      for (const [pic,bytes] of [[card.ordinaryPictureId,ordinary],[card.qualityPictureId,card.right]]) {
        const image=entry.images.find(i=>i.fileName===pic+'.png');
        assert.ok(image?.role);
        assert.equal(image.sha256,hash(bytes));
      }
    }
  };
  try {
    for (const card of cards) {
      assert.equal(decodePng(card.right),card.component+'    '+target);
      await mkdir(card.directory);
    }
    assert.equal(decodePng(ordinary),part);
    // Real target pixels exported before submission must not qualify as fresh evidence.
    await writeFile(file(first,'ordinary'),ordinary);
    await writeFile(file(first,'quality'),first.right);
    const otherPlan=await preview('OTHER-ORDER-TARGET');
    const plan=await preview(target);
    assert.deepEqual(plan.certificateChecks.map(c=>c.rcId).sort(),cards.map(c=>c.instance));
    const pending=await execute(plan.id);
    assert.equal(pending.status,'certificate_pending');
    assert.ok(pending.domains.every(d=>d.status==='complete' && d.after.every(r=>r.value===target)));
    assert.ok((await stat(file(first,'quality'))).mtimeMs<Date.parse(pending.sqlVerifiedAt));
    const sources=await snapshotSources(u8,kfu,qinzhe);
    await guardBusinessWrites(u8,kfu,qinzhe);
    const path=(id=plan.id)=>base()+'/api/operations/'+id;
    const detail=async()=>{
      const response=await fetch(path()); assert.equal(response.status,200); return response.json();
    };
    const request=async(action,data)=>{
      const response=await fetch(path()+'/'+action,{method:'POST',
        headers:{'Content-Type':'application/json','X-Requested-With':'quality-sync'},body:JSON.stringify(data)});
      return {ok:response.ok,body:await response.json()};
    };
    const record=card=>request('record-export',{instance:card.instance,directory:card.directory});
    const complete=()=>request('manual-complete',{confirmedFresh:true});
    async function successful(promise) {
      const result=await promise; assert.ok(result.ok,JSON.stringify(result.body)); return result.body;
    }
    async function incomplete(promise) {
      const result=await promise;
      assert.ok(!result.ok || result.body.status!=='complete');
      assert.notEqual((await detail()).status,'complete');
    }
    await incomplete(record(first));
    assert.equal(((await detail()).manualExports ?? []).length,0);
    // Replace both files after SQL submission, independently for each form.
    for (const card of cards) {
      for (const side of ['ordinary','quality']) await rm(file(card,side),{force:true});
      await writeFile(file(card,'ordinary'),ordinary);
      await writeFile(file(card,'quality'),card===first?card.right:first.right);
    }
    const one=await successful(record(first));
    const operator=pending.operator;
    assert.ok(operator);
    checkEvidence(one.manualExports,[first],operator);
    await incomplete(complete());
    await incomplete(record(second)); // The first certificate's right QR is on the second certificate.
    assert.ok(!(await detail()).manualExports.some(e=>e.instance===second.instance));
    await writeFile(file(second,'quality'),second.right);
    const two=await successful(record(second));
    checkEvidence(two.manualExports,cards,operator);
    await incomplete(request('manual-complete',{confirmedFresh:false}));

    // Same decoded content but a different original PNG must be registered again.
    first.right=PNG.sync.write(PNG.sync.read(current),{colorType:6,deflateLevel:1});
    assert.notEqual(hash(current),hash(first.right));
    assert.equal(decodePng(first.right),decodePng(current));
    await writeFile(file(first,'quality'),first.right);
    await incomplete(complete());
    await successful(record(first));
    await changeU8(u8,sql,'EXTERNAL-CHANGE');
    await incomplete(complete());
    await changeU8(u8,sql,target);
    await restartReadOnly();
    const done=await successful(complete());
    assert.equal(done.status,'complete');
    const evidence=done.manualVerification;
    assert.equal(evidence.method,'client_export');
    assert.equal(evidence.operator,operator);
    assert.equal(evidence.confirmedFresh,true);
    assert.ok(Number.isFinite(Date.parse(evidence.at)));
    checkEvidence(evidence.certificates,cards,operator);
    assert.deepEqual(evidence.domains.map(d=>[d.name,d.rows]).sort(),
      pending.domains.map(d=>[d.name,d.after.length]).sort());
    assert.deepEqual(await snapshotSources(u8,kfu,qinzhe),sources);
    const journal=await detail();
    assert.ok(journal.events.some(e=>e.status==='complete'));
    for (const c of cards) await rename(c.directory,c.directory+'-moved');
    await restartReadOnly();
    assert.deepEqual(await detail(),journal);
    for (const c of cards) {
      for (const bytes of [ordinary,c.right]) {
        const evidencePath='/evidence/'+hash(bytes);
        const response=await fetch(path()+evidencePath);
        assert.equal(response.status,200);
        assert.match(response.headers.get('content-type')??'',/^image\/png\b/i);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
        const foreign=await fetch(path(otherPlan.id)+evidencePath);
        assert.ok(!foreign.ok,'Evidence was accessible from a different adjustment');
        await foreign.arrayBuffer();
      }
    }
    const again=await successful(complete());
    assert.deepEqual(again.manualVerification,evidence);
    assert.deepEqual(await detail(),journal);
    assert.deepEqual(await snapshotSources(u8,kfu,qinzhe),sources);
  } finally {
    await rm(root,{recursive:true,force:true});
  }
}
