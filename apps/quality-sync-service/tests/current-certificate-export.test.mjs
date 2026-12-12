import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runCurrentCertificateExport } from '../scripts/check-current-certificate-export.mjs';
import { connectionConfig } from '../sqlserver.mjs';

const instance = 'rc701', part = 'SC90000000012', quality = 'JOINT-CERT';
const row = {instance, part, component: 'outline-1', quality, traceQuality: quality, fieldId: 4066,
  headerPart:part, headerU8Part:part, tracePart:part, traceU8Part:part,
  ordinaryPictureId: 'P7', qualityPictureId: 'P8', ordinaryFileName: 'P_rc701_P7.png', storedFileName: 'P_rc701_P8.png'};
const statement = await readFile(new URL('../scripts/certificate-export-locator.sql', import.meta.url), 'utf8');
const env = {QUALITY_SYNC_MODE: 'isolated', QUALITY_SYNC_QINZHE_SERVER: '127.0.0.1',
  QUALITY_SYNC_QINZHE_DATABASE: 'QualitySyncTest_Qinzhe', QUALITY_SYNC_QINZHE_USER: 'synthetic', QUALITY_SYNC_QINZHE_PASSWORD: 'synthetic'};

async function exportFolder(t, right = 'joint-current') {
  const directory = await mkdtemp(path.join(await realpath(tmpdir()), 'qs-current-export-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  for (const [source, name] of [['joint-left', 'P7.png'], [right, 'P8.png']]) {
    const image = await readFile(new URL('./fixtures/' + source + '.png', import.meta.url));
    await writeFile(path.join(directory, name), image);
  }
  return directory;
}

function database({snapshots = [[row], [row]], actual = env.QUALITY_SYNC_QINZHE_DATABASE, closeFails = false} = {}) {
  const calls = [];
  let reads = 0;
  class ConnectionPool {
    constructor(config) {
      assert.equal(config.database, env.QUALITY_SYNC_QINZHE_DATABASE);
      assert.equal(config.options.readOnlyIntent, true);
      calls.push('open');
    }
    async connect() {}
    request() {
      const parameters = {};
      return {
        input(name, type, value) { parameters[name] = [type, value]; return this; },
        async query(text) {
          if (text === 'SELECT DB_NAME() AS currentDatabase') {
            calls.push('identify');
            return {recordset: [{currentDatabase:actual}]};
          }
          assert.equal(text, statement);
          assert.deepEqual(parameters, {part:[128, part], instance:[66, instance]});
          calls.push('locate');
          const snapshot = snapshots[reads++];
          if (snapshot instanceof Error) throw snapshot;
          return {recordset:snapshot};
        },
      };
    }
    async close() { calls.push('close'); if (closeFails) throw new Error('private connection details'); }
  }
  return {env, calls, loadDriver: async () => ({ConnectionPool, NVarChar: length => length})};
}

test('用同一勤哲只读连接前后定位，逐张解码导出 PNG，同时报告当前库值和扫码值', async t => {
  for (const [right, verified, observed] of [['joint-current', true, quality], ['joint-old', false, 'JOINT-2']]) {
    const directory = await exportFolder(t, right);
    const db = database();
    const report = await runCurrentCertificateExport([part, instance, directory], db);
    const {code,result} = report;
    assert.equal(Object.hasOwn(report,'imageBytes'),false);
    assert.equal(code, verified ? 0 : 1);
    assert.equal(result.verified, verified);
    assert.match(result.message, verified ? /^本次导出.*核对值一致/ : /^本次导出.*核对值不一致/);
    assert.match(result.scope, /数据库当前值与本次客户端导出扫码/);
    assert.equal(result.databaseQuality, quality);
    assert.equal(result.databaseTraceQuality, quality);
    assert.equal(result.observedQuality, observed);
    assert.equal(result.ordinaryPart, part);
    assert.equal(result.ordinaryPictureId, row.ordinaryPictureId);
    assert.equal(result.qualityPictureId, row.qualityPictureId);
    assert.equal(result.operationStatusUpdated, false);
    assert.ok(result.images.length === 2 && result.images.every(i => /^[0-9a-f]{64}$/u.test(i.sha256)));
    assert.ok(result.images.every(i=>new Date(i.observedWrittenAt).toISOString()===i.observedWrittenAt));
    assert.deepEqual(db.calls, ['open','identify','locate','locate','close']);
  }
});

test('拒绝数据库身份错误、样本不唯一、第二次读取变化或失败、连接未正常关闭', async t => {
  const directory = await exportFolder(t);
  const cases = [
    [{actual:'another'}, /目标不一致/],
    [{snapshots:[[]]}, /未唯一命中/],
    [{snapshots:[[row], [row, row]]}, /未唯一命中/],
    [{snapshots:[[{...row, part:'SC19'}]]}, /指定零件/],
    [{snapshots:[[{...row, headerPart:null,headerU8Part:''}]]}, /零件归属/],
    [{snapshots:[[{...row, tracePart:'',traceU8Part:' '}]]}, /零件归属/],
    [{snapshots:[[{...row, traceU8Part:'SC90000000013'}]]}, /零件归属/],
    [{snapshots:[[row], [{...row, headerPart:null}]]}, /已变化/],
    [{snapshots:[[{...row, ordinaryPictureId:undefined}]]}, /双码字段/],
    [{snapshots:[[{...row, traceQuality:'DIFFERENT'}]]}, /质量编号不一致/],
    [{snapshots:[[row], [{...row, traceQuality:'later'}]]}, /已变化/],
    [{snapshots:[[row], [{...row, component:'other'}]]}, /已变化/],
    [{snapshots:[[row], [{...row, qualityPictureId:'P9', storedFileName:'P_rc701_P9.png'}]]}, /已变化/],
    [{snapshots:[[row], [null]]}, /指定零件/],
    [{snapshots:[[row], new Error('private connection details')]}, /定位查询失败/],
    [{closeFails:true}, /未能正常关闭/],
  ];
  for (const [options, message] of cases) {
    const db = database(options);
    const report = await runCurrentCertificateExport([part,instance,directory], {...db,includeImageBytes:true});
    const {code,result} = report;
    assert.equal(Object.hasOwn(report,'imageBytes'),false);
    assert.equal(code,1);
    assert.equal(result.verified,false);
    assert.equal(result.operationStatusUpdated,false);
    assert.match(result.message,message);
    assert.ok(!JSON.stringify(result).includes('private connection details'));
    assert.equal(db.calls.at(-1),'close');
  }
});

test('仅在调用方明确要求且双码、两次定位和关闭均成功时，按图片清单顺序返回原始字节',async t=>{
  const directory=await exportFolder(t);
  const alternate={...row,headerPart:null,traceU8Part:''};
  const db=database({snapshots:[[alternate],[alternate]]});
  const report=await runCurrentCertificateExport([part,instance,directory],{...db,includeImageBytes:true});
  assert.equal(report.code,0);
  assert.equal(Object.hasOwn(report.result,'imageBytes'),false);
  assert.equal(report.imageBytes.length,2);
  for (const [index,bytes] of report.imageBytes.entries()) {
    const image=report.result.images[index];
    assert.ok(Buffer.isBuffer(bytes));
    assert.deepEqual(bytes,await readFile(path.join(directory,image.fileName)));
    assert.equal(createHash('sha256').update(bytes).digest('hex'),image.sha256);
  }
  const mismatched=await exportFolder(t,'joint-old');
  const failed=await runCurrentCertificateExport([part,instance,mismatched],{...database(),includeImageBytes:true});
  assert.equal(failed.code,1);
  assert.equal(Object.hasOwn(failed,'imageBytes'),false);
});

test('先核对参数、导出目录和数据库范围，拒绝越界调用且不打开驱动', async t => {
  const directory = await exportFolder(t);
  let loads = 0;
  const loadDriver = async () => { loads++; throw new Error('unexpected network attempt'); };
  for (const args of [[], [part,instance,''], ['SC_1',instance,directory], [part,'rc;X',directory],
    [part,instance,directory,'extra']]) {
    assert.equal((await runCurrentCertificateExport(args, {env,loadDriver})).code,2);
  }
  for (const [args, supplied] of [
    [[part,instance,'//example/share'],env],
    [[part,instance,path.join(directory,'missing')],env],
    [[part,instance,directory],{...env, QUALITY_SYNC_MODE:'sqlserver'}],
    [[part,instance,directory],{...env, QUALITY_SYNC_QINZHE_DATABASE:'QualitySyncTest_KFU'}],
    [[part,instance,directory],{...env, QUALITY_SYNC_QINZHE_SERVER:'another-machine'}],
  ]) {
    assert.equal((await runCurrentCertificateExport(args, {env:supplied,loadDriver})).code,1);
  }
  assert.equal(loads,0);
});

test('真实 SQL 单证定位逐页核对 SC 和在办状态，排除归档、不明确、相互矛盾和重复的候选记录',{
  skip:!process.env.QUALITY_SYNC_TEST_SERVER,
},async()=>{
  assert.equal(process.env.QUALITY_SYNC_TEST_SERVER,'127.0.0.1');
  const {default:sql}=await import('mssql');
  const config=connectionConfig('QINZHE',{...env,QUALITY_SYNC_QINZHE_PORT:process.env.QUALITY_SYNC_TEST_PORT??'17322',
    QUALITY_SYNC_QINZHE_USER:process.env.QUALITY_SYNC_TEST_USER,QUALITY_SYNC_QINZHE_PASSWORD:process.env.QUALITY_SYNC_TEST_PASSWORD,
    QUALITY_SYNC_QINZHE_TRUST_SERVER_CERTIFICATE:'true'},true);
  const pool=new sql.ConnectionPool(config);
  // Execute the shipping SELECT with connection-local copies of its three physical tables.
  const locate=statement.replaceAll('dbo.[产品制造大纲流转卡_主表]','#header')
    .replaceAll('dbo.[产品制造大纲流转卡临时追溯标识_主表]','#trace').replaceAll('dbo.ES_CasePic','#pictures');
  const batch=`
    SET NOCOUNT ON;
    CREATE TABLE #header(ExcelServerRCID nvarchar(100),ExcelServerRTID nvarchar(100),[零件编号] nvarchar(100),[U8零件编号] nvarchar(100),
      [制造大纲编号] nvarchar(100),[类别质量编号] nvarchar(100),[归档] nvarchar(100),[归档日期] datetime);
    CREATE TABLE #trace(ExcelServerRCID nvarchar(100),ExcelServerRTID nvarchar(100),[零件编号] nvarchar(100),[u8零件编号] nvarchar(100),
      [零件质量编号] nvarchar(100),[零部件号加质量编号二维码] nvarchar(100),[二维码] nvarchar(100));
    CREATE TABLE #pictures(RcId nvarchar(100),RtfId int,PicNo nvarchar(100),FileType nvarchar(20),PhyFileName nvarchar(100));
    INSERT #header VALUES(@instance,'10.1',@hl,@hu,'outline-1','Q',@archive,@archiveDate);
    INSERT #trace VALUES(@instance,@traceTemplate,@tl,@tu,'Q','P8','P7');
    INSERT #pictures VALUES(@instance,2066,'P7','.png','P_rc701_P7.png'),(@instance,4066,'P8','.png','P_rc701_P8.png');
    IF @duplicate='header' INSERT #header SELECT * FROM #header;
    IF @duplicate='trace' INSERT #trace SELECT * FROM #trace;
    ${locate};
    DROP TABLE #pictures,#trace,#header;`;
  const sibling='SC90000000013';
  try {
    await pool.connect();
    assert.equal((await pool.request().query('SELECT DB_NAME() AS name')).recordset[0].name,'QualitySyncTest_Qinzhe');
    for (const [overrides,expected] of [
      [{},1], [{hl:null,tu:null},1], [{hu:'',tl:' '},1], [{archive:' '},1],
      [{hl:null,hu:null},0], [{tl:' ',tu:null},0], [{hl:part,hu:sibling},0], [{tl:sibling,tu:part},0],
      [{tl:sibling,tu:sibling},0], [{tl:part.toLowerCase()},0], [{tu:part+' '},0],
      [{archive:'已归档'},0], [{archiveDate:'20260101'},0], [{archive:'已归档',archiveDate:'20260101'},0],
      [{traceTemplate:'31.1'},0], [{duplicate:'header'},0], [{duplicate:'trace'},0],
    ]) {
      const values={hl:part,hu:part,tl:part,tu:part,archive:null,archiveDate:null,traceTemplate:'10.1',duplicate:null,...overrides};
      const request=pool.request().input('part',sql.NVarChar(128),part).input('instance',sql.NVarChar(66),instance);
      for (const [key,value] of Object.entries(values)) request.input(key,sql.NVarChar(128),value);
      const {recordset}=await request.query(batch);
      assert.equal(recordset.length,expected,JSON.stringify(overrides));
      if (expected) {
        const [r]=recordset;
        assert.deepEqual([r.part,r.headerPart,r.headerU8Part,r.tracePart,r.traceU8Part],[part,values.hl,values.hu,values.tl,values.tu]);
        assert.deepEqual([r.ordinaryPictureId,r.qualityPictureId],['P7','P8']);
      }
    }
  } finally {await pool.close();}
});
