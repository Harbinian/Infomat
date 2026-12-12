import assert from 'node:assert/strict';
import test from 'node:test';
import { createUpstreamAdapters } from '../upstream.mjs';
import { connectionConfig } from '../sqlserver.mjs';
import { createReadOnlyPreview } from '../workflow.mjs';
import { seedUpstreamFixture, upgradeDeskSalesReferenceFixture, withOtherAccountHit } from './upstream-fixture.mjs';

const part = 'SC90000000012';
const fakeTypes = { NVarChar: n => n, BigInt: 'bigint' };
const u8Record = { headerId: '7001', detailId: '7102', orderCode: 'SC9000000001', sequence: 2, storedPart: part, value: 'OLD' };
const kfuRecord = { ...u8Record, interfaceId: '8002', account:'333', matchesPart:1, isTargetAccount:1,
  rawHeaderId:'7001',rawDetailId:'7102' };

function readPool(recordset) {
  return { request() { return { input() { return this; }, async query() { return { recordset }; } }; } };
}

test('销售来源只认订单类型、生产行来源内码和销售单号，空值原样返回', async () => {
  const [source]=createUpstreamAdapters({u8Pool:readPool([u8Record]),sql:fakeTypes});
  const [anchor]=(await source.inspect(part)).rows;
  const sale={...u8Record, orderType:1,referenceId:'9102',recordedOrder:'SO1',salesDetailId:'9102',
    salesOrder:'SO1',salesLineNo:2,inventoryCode:'SALE-COMPONENT',quality:null};
  async function read(records,row=anchor) {
    const [adapter]=createUpstreamAdapters({u8Pool:readPool(records),sql:fakeTypes});
    return adapter.readSalesReference(row);
  }
  assert.deepEqual(await read([sale]),{status:'linked',salesOrder:'SO1',salesDetailId:'9102',salesLineNo:2,
    inventoryCode:'SALE-COMPONENT',quality:null});
  for (const [records,status] of [
    [[], 'unavailable'], [[sale,sale],'ambiguous'], [[{...sale,storedPart:'SC90000000013'}],'ambiguous'],
    [[{...sale,referenceId:'0'}],'unlinked'], [[{...sale,orderType:3}],'unlinked'],
    [[{...sale,salesDetailId:null}],'unlinked'], [[{...sale,recordedOrder:'SO2'}],'ambiguous'],
  ]) {
    const result=await read(records);
    assert.equal(result.status,status);
    assert.equal(result.quality,undefined);
  }
  assert.equal((await read([sale],{...anchor,headerId:'7002'})).status,'unavailable');
  const [offline]=createUpstreamAdapters({u8Pool:{request(){throw new Error('internal driver details');}},sql:fakeTypes});
  assert.deepEqual(await offline.readSalesReference(anchor),{status:'unavailable',reason:'当前无法读取用友销售来源明细。'});
});

test('已有桌面销售样本再次启动时保留其原值及引用，遇未识别的表或结构拒绝改写',async()=>{
  const known={db:'QualitySyncTest_DeskU8',knownRows:3,existingColumns:3,salesObject:111,
    marker:1,salesColumns:5,matchedColumns:8,hasSalesKey:1};
  for (const change of [null,{marker:0},{hasSalesKey:0},{matchedColumns:7},{knownRows:2}]) {
    let queries=0;
    const tx={async begin(){},async commit(){},async rollback(){},request(){return {async query(){
      queries++;
      return {recordset:[{...known,...change}]};
    }};}};
    const upgrade=upgradeDeskSalesReferenceFixture({transaction:()=>tx});
    if (change) await assert.rejects(upgrade);
    else await upgrade;
    assert.equal(queries,1);
  }
});

test('两个上游域核对同一来源键，允许用友仅保存可唯一推导的 SC 编号', async () => {
  const [u8, kfu] = createUpstreamAdapters({ u8Pool: readPool([{ ...u8Record, storedPart: null }]),
    kfuPool: readPool([kfuRecord]), sql: fakeTypes });
  for (const adapter of [u8, kfu]) {
    const result = await adapter.inspect(part);
    assert.deepEqual(result.issues, []);
    assert.equal(result.rows[0].sourceKey, '333/7001/7102');
  }
});

test('用友标识不一致、重复候选以及 KFU 父单或行引用漂移都会阻止调整', async () => {
  for (const candidates of [[], [u8Record, u8Record], [{ ...u8Record, storedPart: part + '0' }]]) {
    const [u8, kfu] = createUpstreamAdapters({ u8Pool: readPool(candidates), kfuPool: readPool([]), sql: fakeTypes });
    assert.ok((await u8.inspect(part)).issues.length);
    assert.ok((await kfu.inspect(part)).issues.length);
  }
  for (const conflict of [{ headerId: '7002' }, { detailId: '7103' }, { orderCode: 'other' }, { storedPart: part + '0' }]) {
    const mismatch={...kfuRecord,...conflict,rawHeaderId:conflict.headerId ?? kfuRecord.headerId,
      rawDetailId:conflict.detailId ?? kfuRecord.detailId,matchesPart:conflict.storedPart ? 0 : 1};
    const [, kfu] = createUpstreamAdapters({ u8Pool: readPool([u8Record]), kfuPool: readPool([mismatch]), sql: fakeTypes });
    assert.ok((await kfu.inspect(part)).issues.length);
  }
});

test('勤哲只按 SC 取数，跨账套、同账套、同质量编号和空质量编号都按实际行数核对', async () => {
  const foreign={...kfuRecord,interfaceId:'8004',account:'444',isTargetAccount:0,orderCode:'SC9000000044',
    rawHeaderId:'00017',rawDetailId:'NOT-NUMERIC',headerId:'17',detailId:null};
  const blank={...foreign,interfaceId:'8005',account:null,value:null};
  const sameAccount={...kfuRecord,interfaceId:'8006'};
  async function inspect(records,anchors=[u8Record]) {
    const [,kfu]=createUpstreamAdapters({u8Pool:readPool(anchors),kfuPool:readPool(records),sql:fakeTypes});
    return kfu.inspect(part);
  }
  const checked=await inspect([kfuRecord,foreign,blank]);
  assert.ok(checked.issues.some(s=>s.includes('跨账套') && s.includes('KFU')));
  assert.deepEqual(checked.rows.map(r=>r.interfaceId),['8002']);
  assert.equal(checked.kfuCheck.status,'multiple');
  assert.deepEqual(checked.kfuCheck.rows.map(r=>[r.account,r.interfaceId,r.storedPart,r.orderCode,r.headerId,r.detailId,r.value]),[
    ['333','8002',part,'SC9000000001','7001','7102','OLD'],
    ['444','8004',part,'SC9000000044','00017','NOT-NUMERIC','OLD'],
    [null,'8005',part,'SC9000000044','00017','NOT-NUMERIC',null],
  ]);
  const duplicate=await inspect([kfuRecord,sameAccount]);
  assert.equal(duplicate.kfuCheck.status,'multiple');
  assert.equal(duplicate.kfuCheck.rows.length,2);
  assert.ok(duplicate.issues.length);
  for (const anchors of [[u8Record],[],[u8Record,u8Record]]) {
    const otherOnly=await inspect([foreign,blank],anchors);
    assert.deepEqual(otherOnly.rows,[]);
    assert.equal(otherOnly.kfuCheck.status,'multiple');
    assert.deepEqual(otherOnly.kfuCheck.rows.map(r=>r.interfaceId),['8004','8005']);
    assert.ok(otherOnly.issues.length);
  }
  const onlyForeign=await inspect([foreign]);
  assert.equal(onlyForeign.kfuCheck.status,'unique');
  assert.ok(onlyForeign.issues.length);
  assert.deepEqual(onlyForeign.rows,[]);
  const missing=await inspect([]);
  assert.equal(missing.kfuCheck.status,'missing');
  assert.deepEqual(missing.kfuCheck.rows,[]);
  assert.ok(missing.issues.length);
  const wrongPart={...sameAccount,storedPart:part+'0',matchesPart:0};
  const drift=await inspect([kfuRecord,wrongPart]);
  assert.equal(drift.kfuCheck.status,'unique');
  assert.deepEqual(drift.kfuCheck.rows.map(r=>r.interfaceId),['8002']);
  assert.ok(drift.issues.length);
});

test('三库只读预览展示跨账套全部命中，其他账套不可成为待改行',async()=>{
  const other={...kfuRecord,interfaceId:'8004',account:'444',isTargetAccount:0,storedPart:part+' ',value:'OTHER'};
  const adapters=createUpstreamAdapters({u8Pool:readPool([u8Record]),kfuPool:readPool([kfuRecord,other]),sql:fakeTypes});
  const qinzhe={name:'qinzhe',async inspect(){return {rows:[{id:'q',sourceKey:'333/7001/7102',value:'OLD'}],issues:[]};}};
  const preview=await createReadOnlyPreview([...adapters,qinzhe])(part,'OLD');
  assert.equal(preview.status,'needs_review');
  const domain=preview.domains.find(d=>d.name==='kfu');
  assert.equal(domain.kfuCheck.status,'multiple');
  assert.deepEqual(domain.kfuCheck.rows.map(r=>r.storedPart),[part,part+' ']);
  assert.deepEqual(domain.rows.map(r=>[r.interfaceId,r.action]),[['8002','review']]);
});

test('仅唯一核对到的 KFU 生产行已入库且非空批号等于本行质量编号时提示', async () => {
  const hit = { ...kfuRecord, receiptFlag: '是', receiptLot: 'OLD' };
  async function lookup(records) {
    const [, kfu] = createUpstreamAdapters({ u8Pool: readPool([u8Record]), kfuPool: readPool(records), sql: fakeTypes });
    return kfu.inspect(part);
  }
  assert.match((await lookup([hit])).rows[0].note, /接口批号/);
  for (const change of [{ receiptLot: null }, { value: '', receiptLot: '' }, { value: ' ', receiptLot: ' ' },
    { receiptLot: 'OTHER' }, { receiptFlag: '否' }, { detailId: '7103' }]) {
    assert.equal((await lookup([{ ...hit, ...change }])).rows[0].note, undefined);
  }
  assert.ok((await lookup([hit, hit])).rows.every(row => row.note === undefined));
});

test('质量字段容量、编码或定长填充无法保留原值时，预览得到具体原因', async () => {
  const sample = '中文';
  async function validate(field, representation) {
    const responses = [[field], [representation]];
    const pool = { request() { return readPool(responses.shift()).request(); } };
    const [adapter] = createUpstreamAdapters({ u8Pool: pool, kfuPool: pool, sql: fakeTypes });
    return adapter.validateTarget(part, sample);
  }
  const unicode = { typeName: 'nvarchar', collation: 'Chinese_PRC_CI_AS', capacity: 4 };
  const complete = { bytes: 4, roundTrip: sample };
  assert.deepEqual(await validate(unicode, complete), []);
  assert.match((await validate({ ...unicode, capacity: 2 }, complete))[0], /长度不足/);
  assert.match((await validate({ ...unicode, typeName: 'varchar' }, { bytes: 2, roundTrip: '??' }))[0], /字符集/);
  assert.match((await validate({ ...unicode, typeName: 'nchar', capacity: 6 }, complete))[0], /定长/);
});

test('SQL Server 隔离验证上游回读、重试、原值冲突和同单其他件保护', {
  skip: !process.env.QUALITY_SYNC_TEST_SERVER,
}, async () => {
  const { default: sql } = await import('mssql');
  const server = process.env.QUALITY_SYNC_TEST_SERVER;
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(server));
  function fixturePool(domain) {
    const prefix = 'QUALITY_SYNC_'+domain+'_';
    return new sql.ConnectionPool(connectionConfig(domain, {
      QUALITY_SYNC_MODE: 'isolated', [prefix+'SERVER']: server,
      [prefix+'PORT']: process.env.QUALITY_SYNC_TEST_PORT ?? '17322', [prefix+'DATABASE']: 'QualitySyncTest_'+domain,
      [prefix+'USER']: process.env.QUALITY_SYNC_TEST_USER, [prefix+'PASSWORD']: process.env.QUALITY_SYNC_TEST_PASSWORD,
      [prefix+'TRUST_SERVER_CERTIFICATE']: 'true',
    }));
  }
  const u8Pool = fixturePool('U8'), kfuPool = fixturePool('KFU');
  let seeded = false;
  try {
    await u8Pool.connect();
    await kfuPool.connect();
    await seedUpstreamFixture(u8Pool, kfuPool, sql);
    seeded = true;
    const adapters = createUpstreamAdapters({ u8Pool, kfuPool, sql });
    const [u8,kfu]=adapters;
    const [anchor]=(await u8.inspect(part)).rows;
    const linked={status:'linked',salesOrder:'SO9000000001',salesDetailId:'9102',salesLineNo:2,
      inventoryCode:'SALE-COMPONENT',quality:'SALES-QUALITY'};
    assert.deepEqual(await u8.readSalesReference(anchor),linked);
    const [sibling]=(await u8.inspect('SC90000000013')).rows;
    assert.equal((await u8.readSalesReference(sibling)).status,'unlinked');
    await u8Pool.request().query(`UPDATE dbo.mom_orderdetail SET OrderCode=N'SO-CONFLICT' WHERE MoDId=7102`);
    assert.equal((await u8.readSalesReference(anchor)).status,'ambiguous');
    await u8Pool.request().query(`UPDATE dbo.mom_orderdetail SET OrderType=3,OrderCode=N'SO9000000001' WHERE MoDId=7102`);
    assert.equal((await u8.readSalesReference(anchor)).status,'unlinked');
    await u8Pool.request().query('UPDATE dbo.mom_orderdetail SET OrderType=1 WHERE MoDId=7102');
    await assert.rejects(upgradeDeskSalesReferenceFixture(u8Pool),/桌面演示库/);
    const unique=await kfu.inspect(part);
    assert.equal(unique.kfuCheck.status,'unique');
    assert.deepEqual(unique.kfuCheck.rows.map(r=>r.interfaceId),['8002']);
    // SQL Server equality pads the two operands. JavaScript strict equality would miss this row.
    await withOtherAccountHit(kfuPool,part+' ',async()=>{
      const conflict=await kfu.inspect(part);
      assert.equal(conflict.kfuCheck.status,'multiple');
      assert.deepEqual(conflict.kfuCheck.rows.map(r=>[r.account,r.interfaceId,r.value]),
        [['333','8002','OLD'],['444','8004','OTHER']]);
      assert.deepEqual(conflict.rows.map(r=>r.interfaceId),['8002']);
      await assert.rejects(kfu.apply(part,'UNSAFE',unique),/跨账套/);
      assert.deepEqual((await kfuPool.request().query(
        'SELECT [质量编号] AS v FROM dbo.momorderdetail WHERE ID IN (8002,8004) ORDER BY ID')).recordset.map(r=>r.v),['OLD','OTHER']);
    });
    for (const adapter of adapters) {
      const baseline = await adapter.inspect(part);
      assert.deepEqual(baseline.issues, []);
      assert.deepEqual(await adapter.validateTarget(part, '中文质量编号', baseline.rows), []);
      assert.ok((await adapter.validateTarget(part, '长'.repeat(81), baseline.rows)).length);
      const original = baseline.rows[0];
      assert.equal(original.sourceKey, '333/7001/7102');
      assert.equal(original.value, 'OLD');
      const changed = await adapter.apply(part, 'TARGET', baseline);
      assert.equal(changed.rows[0].value, 'TARGET');
      assert.equal(changed.rows[0].id, original.id);
      assert.equal((await adapter.apply(part, 'TARGET', baseline)).rows[0].value, 'TARGET');
      await assert.rejects(adapter.apply(part, 'OTHER', baseline), /原值|已改变/);
      await assert.rejects(adapter.apply(part, 'TARGET', [{ ...original, id: 'different' }]), /范围已改变/);
      assert.equal((await adapter.inspect('SC90000000013')).rows[0].value, 'OLD');
      assert.equal((await adapter.inspect('SC90000000011')).rows[0].value, 'COMPONENT');
    }
    assert.deepEqual(await u8.readSalesReference(anchor),linked);
    await u8Pool.request().query('DROP TABLE dbo.SO_SODetails');
    assert.equal((await u8.readSalesReference(anchor)).status,'unavailable');
    const current=await u8.inspect(part);
    assert.equal((await u8.apply(part,'TARGET-2',current)).rows[0].value,'TARGET-2');
    const { recordset: [values] } = await kfuPool.request().query(`
      SELECT (SELECT [批号] FROM dbo.momorderdetail WHERE ID=8002) AS lot,
             (SELECT [质量编号] FROM dbo.momorderdetail WHERE ID=8004) AS otherAccount`);
    assert.deepEqual(values, { lot: 'LOT-2', otherAccount: 'OTHER' });
    await kfuPool.request().query(`
      ALTER TABLE dbo.momorderdetail ALTER COLUMN [质量编号] varchar(80) COLLATE Latin1_General_100_BIN2`);
    assert.match((await adapters[1].validateTarget(part, '中文'))[0], /字符集/);
    assert.deepEqual(await adapters[1].validateTarget(part, 'Q-ASCII'), []);
    await kfuPool.request().query(`UPDATE dbo.momorderdetail SET U8ID=N'7002' WHERE ID=8002`);
    assert.ok((await adapters[1].inspect(part)).issues.length);
  } finally {
    try {
      if (seeded) {
        await kfuPool.request().query('DROP TABLE dbo.momorderdetail');
        await u8Pool.request().query('DROP TABLE IF EXISTS dbo.SO_SODetails; DROP TABLE dbo.mom_orderdetail; DROP TABLE dbo.mom_order');
      }
    } finally {
      await Promise.allSettled([u8Pool.close(), kfuPool.close()]);
    }
  }
});
