async function requireEmptyFixture(pool, allowed) {
  const { recordset: [state] } = await pool.request().query(`
    SELECT DB_NAME() AS name, (SELECT COUNT(*) FROM sys.tables WHERE is_ms_shipped = 0) AS tableCount`);
  if (!allowed.includes(state.name) || state.tableCount !== 0) {
    throw new Error('上游测试数据只能写入指定的空测试库。');
  }
}

const salesTableSql = `
  CREATE TABLE dbo.SO_SODetails(iSOsID int NOT NULL PRIMARY KEY,cSOCode nvarchar(40) NOT NULL,
    iRowNo int NOT NULL,cInvCode nvarchar(60) NOT NULL,cDefine29 nvarchar(80) NULL);
  EXEC sys.sp_addextendedproperty @name=N'InfomatQualitySyncFixture',@value=N'SalesReference-v1',
    @level0type=N'SCHEMA',@level0name=N'dbo',@level1type=N'TABLE',@level1name=N'SO_SODetails';
  INSERT dbo.SO_SODetails(iSOsID,cSOCode,iRowNo,cInvCode,cDefine29)
    VALUES(9102,N'SO9000000001',2,N'SALE-COMPONENT',N'SALES-QUALITY');`;
const salesColumnsSql = 'ALTER TABLE dbo.mom_orderdetail ADD OrderType smallint NULL,OrderDId int NULL,OrderCode nvarchar(40) NULL';
const linkSalesSql = `
  UPDATE dbo.mom_orderdetail SET OrderType=1,OrderDId=9102,OrderCode=N'SO9000000001'
    WHERE MoId=7001 AND MoDId=7102 AND SortSeq=2 AND Define28=N'SC90000000012'
      AND OrderType IS NULL AND OrderDId IS NULL AND OrderCode IS NULL;
  IF @@ROWCOUNT<>1 THROW 51004,'Sales fixture production row mismatch',1;`;

export async function upgradeDeskSalesReferenceFixture(u8Pool) {
  const tx=u8Pool.transaction();
  await tx.begin();
  try {
    const state=(await tx.request().query(`
      IF DB_NAME()<>N'QualitySyncTest_DeskU8' THROW 51005,N'未确认桌面演示库。',1;
      SELECT DB_NAME() AS db,
        (SELECT COUNT(*) FROM dbo.mom_orderdetail d WITH (UPDLOCK,HOLDLOCK)
         JOIN dbo.mom_order h ON h.MoId=d.MoId
         WHERE h.MoId=7001 AND h.MoCode=N'SC9000000001' AND d.SortSeq IN (1,2,3)
           AND d.MoDId=7100+d.SortSeq AND d.Define28=CONCAT(h.MoCode,d.SortSeq)) AS knownRows,
        (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID('dbo.mom_orderdetail')
         AND name IN ('OrderType','OrderDId','OrderCode')) AS existingColumns,
        OBJECT_ID('dbo.SO_SODetails') AS salesObject,
        (SELECT COUNT(*) FROM sys.extended_properties WHERE class=1 AND major_id=OBJECT_ID('dbo.SO_SODetails','U')
          AND minor_id=0 AND name=N'InfomatQualitySyncFixture' AND CONVERT(nvarchar(60),value)=N'SalesReference-v1') AS marker,
        (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SO_SODetails','U')) AS salesColumns,
        (SELECT COUNT(*) FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id
         WHERE i.object_id=OBJECT_ID('dbo.SO_SODetails','U') AND i.is_primary_key=1 AND ic.key_ordinal=1
           AND COL_NAME(ic.object_id,ic.column_id)=N'iSOsID'
           AND NOT EXISTS (SELECT 1 FROM sys.index_columns x WHERE x.object_id=i.object_id AND x.index_id=i.index_id
             AND x.key_ordinal>1)) AS hasSalesKey,
        (SELECT COUNT(*) FROM (VALUES
          (N'SO_SODetails',N'iSOsID',N'int',4,0),(N'SO_SODetails',N'cSOCode',N'nvarchar',80,0),
          (N'SO_SODetails',N'iRowNo',N'int',4,0),(N'SO_SODetails',N'cInvCode',N'nvarchar',120,0),
          (N'SO_SODetails',N'cDefine29',N'nvarchar',160,1),(N'mom_orderdetail',N'OrderType',N'smallint',2,1),
          (N'mom_orderdetail',N'OrderDId',N'int',4,1),(N'mom_orderdetail',N'OrderCode',N'nvarchar',80,1)
         ) spec(tbl,col,typ,bytes,nullable)
         JOIN sys.columns c ON c.object_id=OBJECT_ID(N'dbo.'+spec.tbl,'U') AND c.name=spec.col
           AND TYPE_NAME(c.user_type_id)=spec.typ AND c.max_length=spec.bytes AND c.is_nullable=spec.nullable) AS matchedColumns`)).recordset[0];
    if (state.db!=='QualitySyncTest_DeskU8' || state.knownRows!==3) throw new Error('未确认桌面演示库及其三条合成生产明细。');
    if (state.salesObject===null && state.existingColumns===0) {
      await tx.request().query(salesColumnsSql);
      await tx.request().query(salesTableSql);
      await tx.request().query(linkSalesSql);
    } else if (state.marker!==1 || state.salesColumns!==5 || state.matchedColumns!==8 || state.hasSalesKey!==1) {
      throw new Error('现有销售参考结构未核实为本演示样本。');
    }
    await tx.commit();
  } catch (error) {
    try { await tx.rollback(); } catch { /* The SQL batch may have aborted its own transaction. */ }
    throw error;
  }
}

export async function seedUpstreamFixture(u8Pool, kfuPool, sql) {
  await Promise.all([
    requireEmptyFixture(u8Pool, ['QualitySyncTest_U8', 'QualitySyncTest_JointU8', 'QualitySyncTest_DeskU8']),
    requireEmptyFixture(kfuPool, ['QualitySyncTest_KFU', 'QualitySyncTest_JointKFU', 'QualitySyncTest_DeskKFU']),
  ]);
  await u8Pool.request().query(`
    CREATE TABLE dbo.mom_order(MoId int PRIMARY KEY, MoCode nvarchar(40) NOT NULL UNIQUE);
    CREATE TABLE dbo.mom_orderdetail(MoDId int PRIMARY KEY, MoId int REFERENCES dbo.mom_order(MoId),
      SortSeq int NOT NULL, Define28 nvarchar(120), Define29 nvarchar(80), UNIQUE(MoId,SortSeq));
    INSERT dbo.mom_order VALUES(7001,N'SC9000000001');
    INSERT dbo.mom_orderdetail VALUES(7101,7001,1,N'SC90000000011',N'COMPONENT'),
      (7102,7001,2,N'SC90000000012',N'OLD'), (7103,7001,3,N'SC90000000013',N'OLD');`);
  await u8Pool.request().query(salesColumnsSql);
  await u8Pool.request().query(salesTableSql);
  await u8Pool.request().query(linkSalesSql);
  await kfuPool.request().query(`
    CREATE TABLE dbo.momorderdetail(ID int PRIMARY KEY, U8ID nvarchar(30), U8AUTOID nvarchar(30),
      [账套号] nvarchar(8), [BOM编号] nvarchar(40), [零件编号] nvarchar(120), [质量编号] nvarchar(80), [批号] nvarchar(80), [是否入库] nvarchar(8));
    INSERT dbo.momorderdetail VALUES
      (8001,N'7001',N'7101',N'333',N'SC9000000001',N'SC90000000011',N'COMPONENT',N'LOT-1',N'是'),
      (8002,N'7001',N'7102',N'333',N'SC9000000001',N'SC90000000012',N'OLD',N'LOT-2',N'否'),
      (8003,N'7001',N'7103',N'333',N'SC9000000001',N'SC90000000013',N'OLD',N'LOT-3',N'否'),
      (8004,N'7001',N'7102',N'444',N'SC9000000044',N'SC90000000442',N'OTHER',N'LOT-4',N'否');`);
}

// Keep the same U8 keys in the other account, but reuse the SC only during the conflict check.
export async function withOtherAccountHit(kfuPool, part, run) {
  async function move(from, to) {
    await kfuPool.request().input('fromPart',from).input('toPart',to).query(`
      IF DB_NAME() NOT IN (N'QualitySyncTest_KFU',N'QualitySyncTest_JointKFU')
        THROW 51009,'Unexpected KFU fixture database',1;
      UPDATE dbo.momorderdetail SET [零件编号]=@toPart
        WHERE ID=8004 AND [账套号]=N'444' AND [零件编号]=@fromPart;
      IF @@ROWCOUNT<>1 THROW 51010,'Unexpected KFU fixture row',1;`);
  }
  const original='SC90000000442';
  await move(original,part);
  try { await run(); }
  finally { await move(part,original); }
}
