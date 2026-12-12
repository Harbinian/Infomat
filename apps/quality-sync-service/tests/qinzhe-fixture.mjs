const part = '零件编号';
const alternate = 'U8零件编号';
const op = '工序工时明细主键';
const quality = '质量编号';
const category = '类别质量编号';
const both = [part, alternate];
const operation = [...both, op, category];
const identity = ['ExcelServerRTID', 'ExcelServerRCID', 'ExcelServerRN'];
const tables = new Map([
  ['生产订单中间表新_明细', [part, quality, 'u8id', 'u8autoid', '零件图号', '生产编号']],
  ['工艺清单汇总_主表', [...both, '任务零件编号', quality, '零组件图号', '生产编号']],
  ['产品制造大纲流转卡_主表', [...both, category, '制造大纲编号','归档','归档日期']],
  ['已做流程卡质量编号_主表', [part, quality, '制造大纲编号']],
  ['产品制造大纲流转卡临时追溯标识_主表', [...both, '零组件图号','产品图号','零部件号','零件质量编号','零部件号加质量编号','零部件号加质量编号二维码','二维码','产品合格证数量']],
  ['返修返工制造大纲流转卡_主表', [...both, category, '制造大纲编号','归档','归档日期','返工返修零件编号','返工返修工序工时明细主键']],
  ['返修返工制造大纲流转卡追溯页_主表', [...both, '零部件号','零件质量编号','返工返修零件编号','返工返修工序工时明细主键','二维码']],
  ['生产工序信息_主表', [...operation, '流水工序号','返工返修零件编号']],
  ['单工序检验_主表', [...operation,'检验日期']],
  ['返工返修工序检验_主表', [...operation,'返工返修流转卡上级零件编号']],
  ['工序主任分配_明细', operation],
  ['多人员多工序分配工序_明细', operation],
  ['修改工序班组长分配_主表', operation],
  ['修改工序分配人员_主表', operation],
  ['人员工时信息_主表', [...both, op, quality, '操作工','登录账户']],
  ['报废工序补工时_明细', [...both, quality]],
  ['工序委外申请定价单_明细', [...both, op, quality]],
  ['工序委外定价单修改_明细', [...both, op, quality]],
  ['外协信息基础表_主表', [...both, op, quality]],
  ['制造大纲流转卡临时更改单增补工序_主表', ['增补工序零件编号','增补工序u8零件编号','增补工序工时明细主键',category]],
  ['交付报表_明细', [part,quality]],
  ['CMM_Req_01', ['图号',quality]], ['CMM_Req_03', ['图号',quality]],
  ['质量批量生成产品数字化测量申请_明细', ['图号',quality]],
  ['工序委外定价单打印_明细', ['生产编号','零件图号',quality]],
  ['产品制造大纲材料页_明细',['质量编号材料牌号']], ['产品制造大纲流转卡材料页_明细',['质量编号材料牌号']],
  ['返修返工制造大纲流转卡材料页_明细',['质量编号材料牌号']], ['临时制造大纲材料页_明细',['质量编号材料牌号']],
  ['按零件编号查询信息_明细', ['零件编号']],
  ['按零件编号查询信息工序信息_明细', ['零件编号', '工序工时明细主键']],
  ['报废工序补工时_明细_wi', ['零件编号', 'u8零件编号',quality]],
  ['查询应该发料和入库流程卡_出料明细', ['零件编号']],
  ['查询应该发料和入库流程卡入库_明细', ['零件编号']],
  ['车间工序工时统计_明细', ['零件编号', '工序工时明细主键']],
  ['车间工序工时统计按零件统计_明细', ['零件编号', '工序工时明细主键']],
  ['大纲打印模板_主表', ['零件编号', 'U8零件编号']],
  ['大纲打印模板临时追溯标识_主表', ['零件编号', 'u8零件编号']],
  ['工序委外申请定价单_明细_wi', ['零件编号', 'u8零件编号', '工序工时明细主键',quality]],
  ['固化工序工时查询_明细', ['零件编号']],
  ['人员工时信息_主表_2507041619', ['零件编号', 'U8零件编号', '工序工时明细主键']],
  ['人员工时信息_主表_2507081645', ['零件编号', 'U8零件编号', '工序工时明细主键']],
  ['人员工时信息_主表_copy1202508211427', ['零件编号', 'U8零件编号', '工序工时明细主键']],
  ['人员工时信息_主表_copy1202510161436', ['零件编号', 'U8零件编号', '工序工时明细主键']],
  ['生产工序信息_主表_copy1202508211412', ['零件编号', 'U8零件编号', '返工返修零件编号', '工序工时明细主键']],
  ['生产工序信息_主表_copy1202510161434', ['零件编号', 'U8零件编号', '返工返修零件编号', '工序工时明细主键']],
  ['所有工时统计查询_工时明细', ['零件编号', 'u8零件编号', '工序工时明细主键']],
  ['所有工时统计查询零件编号_明细', ['U8零件编号']],
  ['修改流转卡质量编号_主表', ['零件编号', '原零件编号']],
  ['已分配工人工序查询_明细', ['零件编号']],
  ['制造大纲流转卡归档_主表', ['零件编号', 'u8零件编号']],
  ['制造大纲流转卡临时更改单增补工序_主表_wi', ['增补工序零件编号', '增补工序u8零件编号', '增补工序工时明细主键',category]],
  ['CMM_Req_01_wi', ['图号']],
  ['CMM_Req_03_wi', ['图号']],
  ['质量批量生成产品数字化测量申请_明细_wi', ['图号']],
  ['大纲打印模板材料页_明细', ['质量编号材料牌号']],
  ['产品制造大纲材料页_明细_wi', ['质量编号材料牌号']],
  ['需要修改质量编号的零件编号',[part,quality]],
]);

const primary = new Map([
  ['产品制造大纲流转卡_主表',['制造大纲编号',category]],
  ['生产工序信息_主表',[part,'流水工序号']],
  ['单工序检验_主表',[op]],
  ['人员工时信息_主表',[op,'操作工','登录账户']],
]);
const quote = name => '['+name+']';

const certificateTables={
  ES_RTF_IDBIND:'RtfId int, BindRtfId int, StdId int, PartId int',
  ES_Rtfs:'RtfId int PRIMARY KEY, RtId nvarchar(100), FldId int',
  ES_DataField:'FldId int PRIMARY KEY, DtId int, RealName nvarchar(100)',
  ES_DataTable:'DtId int PRIMARY KEY, RealName nvarchar(100)',
  ES_2dBarcode:'StdId int PRIMARY KEY,PartNum int,SplitChars nvarchar(20),CodeType int',
  ES_2dBarcodePart:'StdId int,PartId int,[No] int,PRIMARY KEY(StdId,PartId)',
  ES_CasePic:'RcId nvarchar(100),RtfId int,PicNo nvarchar(100),PRIMARY KEY(RcId,RtfId,PicNo)',
};

async function installCertificateModel(ctx) {
  for (const [table,columns] of Object.entries(certificateTables)) {
    await ctx.request().query("IF OBJECT_ID(N'dbo."+table+"') IS NULL CREATE TABLE dbo."+table+'('+columns+')');
  }
  await ctx.request().query(`
    IF COL_LENGTH(N'dbo.ES_RTF_IDBIND',N'StdId') IS NULL ALTER TABLE dbo.ES_RTF_IDBIND ADD StdId int;
    IF COL_LENGTH(N'dbo.ES_RTF_IDBIND',N'PartId') IS NULL ALTER TABLE dbo.ES_RTF_IDBIND ADD PartId int;`);
  await ctx.request().query(`
    INSERT dbo.ES_DataTable SELECT v.* FROM (VALUES(1,N'产品制造大纲流转卡临时追溯标识_主表'),(4,N'产品制造大纲流转卡_主表')) v(id,n)
      WHERE NOT EXISTS(SELECT 1 FROM dbo.ES_DataTable t WHERE t.DtId=v.id);
    INSERT dbo.ES_DataField SELECT v.* FROM (VALUES(1,1,N'二维码'),(2,1,N'零件编号'),(5,1,N'零部件号加质量编号二维码'),(6,4,N'制造大纲编号'),(7,4,N'类别质量编号')) v(id,t,n)
      WHERE NOT EXISTS(SELECT 1 FROM dbo.ES_DataField t WHERE t.FldId=v.id);
    INSERT dbo.ES_Rtfs SELECT v.* FROM (VALUES(2066,'10.1',1),(1933,'10.1',2),(4066,'10.1',5),(343,'10.1',6),(370,'10.1',7)) v(id,rt,f)
      WHERE NOT EXISTS(SELECT 1 FROM dbo.ES_Rtfs t WHERE t.RtfId=v.id);
    INSERT dbo.ES_2dBarcode SELECT v.* FROM (VALUES(89,1,N'|',1),(180,2,N'    ',1)) v(id,p,s,c)
      WHERE NOT EXISTS(SELECT 1 FROM dbo.ES_2dBarcode b WHERE b.StdId=v.id);
    INSERT dbo.ES_2dBarcodePart SELECT v.* FROM (VALUES(89,1,1),(180,2,1),(180,1,2)) v(id,p,n)
      WHERE NOT EXISTS(SELECT 1 FROM dbo.ES_2dBarcodePart b WHERE b.StdId=v.id AND b.PartId=v.p);
    INSERT dbo.ES_RTF_IDBIND(RtfId,BindRtfId,StdId,PartId)
      SELECT v.* FROM (VALUES(2066,1933,89,1),(4066,343,180,2),(4066,370,180,1)) v(id,b,st,p)
      WHERE NOT EXISTS(SELECT 1 FROM dbo.ES_RTF_IDBIND b WHERE b.RtfId=v.id AND b.BindRtfId=v.b);
    UPDATE dbo.ES_RTF_IDBIND SET StdId=89,PartId=1 WHERE RtfId=2066 AND BindRtfId=1933 AND StdId IS NULL AND PartId IS NULL;`);
}

async function requireFixture(pool, empty) {
  const {recordset:[row]} = await pool.request().query('SELECT DB_NAME() AS name, (SELECT COUNT(*) FROM sys.tables WHERE is_ms_shipped=0) AS tableCount');
  if (!['QualitySyncTest_Qinzhe','QualitySyncTest_JointQinzhe','QualitySyncTest_DeskQinzhe'].includes(row.name) || (empty && row.tableCount!==0)) {
    throw new Error('勤哲测试数据只能在指定的隔离测试库中管理，建表前必须为空库。');
  }
}

export async function seedQinzheFixture(pool,sql) {
  await requireFixture(pool,true);
  const creates=[`
    CREATE TABLE dbo.ES_WorkItem (WiId nvarchar(100) PRIMARY KEY, RcId nvarchar(100), TId int, State int);
    CREATE TABLE dbo.ES_WfTask (TId int PRIMARY KEY,RtId nvarchar(100));
`];
  for (const [table,attrs] of tables) {
    const columns = table==='需要修改质量编号的零件编号' ? attrs : [...identity,...attrs];
    if (table.endsWith('_wi')) columns.push('ExcelServerWIID');
    const pk=primary.get(table) ?? [];
    const cols=columns.map(name=>{
      const type = name==='归档日期' ? 'datetime' : ['ExcelServerRN','流水工序号','产品合格证数量'].includes(name) ? 'int' : 'nvarchar(100)';
      return quote(name)+' '+type+(pk.includes(name)?' NOT NULL':' NULL');
    });
    if (pk.length) cols.push('PRIMARY KEY ('+pk.map(quote).join(',')+')');
    creates.push('CREATE TABLE dbo.'+quote(table)+'('+cols.join(', ')+')');
  }
  const tx = pool.transaction();
  await tx.begin();
  try {
    await tx.request().query(creates.join(';\n'));
    await installCertificateModel(tx);
    for (const [line,oldValue] of [[1,'COMPONENT'],[2,'OLD'],[3,'OLD']]) {
      await tx.request().input('part',sql.NVarChar(100),'SC9000000001'+line).input('quality',sql.NVarChar(100),oldValue)
        .input('line',sql.Int,line).input('detail',sql.Int,7100+line)
        .query(`
          INSERT dbo.[生产订单中间表新_明细](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[质量编号],u8id,u8autoid,[零件图号],[生产编号])
            VALUES (N'61.1',N'order-fixture',@line,@part,@quality,7001,@detail,CONCAT(N'DRAW',@line),N'PLAN');
          INSERT dbo.[工艺清单汇总_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[任务零件编号],[质量编号],[零组件图号],[生产编号])
            VALUES (N'P',N'list-fixture',@line,@part,@part,@part,@quality,CONCAT(N'DRAW',@line),N'PLAN');`);
    }
    await tx.commit();
  } catch (error) {
    await tx.rollback();
    throw error;
  }
}

export async function removeQinzheFixture(pool) {
  await requireFixture(pool,false);
  const drops=[...tables.keys(),'ES_WorkItem','ES_WfTask',...Object.keys(certificateTables)].map(table=>'DROP TABLE dbo.'+quote(table));
  await pool.request().query(drops.join(';\n'));
}

export async function upgradeDeskQinzheFixture(pool) {
  const {recordset:[marker]}=await pool.request().query(`
    SELECT DB_NAME() AS name, CASE WHEN EXISTS(
      SELECT 1 FROM dbo.[生产订单中间表新_明细]
      WHERE ExcelServerRCID='order-fixture' AND [零件编号]='SC90000000012'
      AND u8id='7001' AND u8autoid='7102'
    ) THEN 1 ELSE 0 END AS knownFixture`);
  if (marker.name!=='QualitySyncTest_DeskQinzhe' || !marker.knownFixture) throw new Error('目标不是已识别的勤哲演示库。');
  await installCertificateModel(pool);
  await pool.request().query(`
    IF COL_LENGTH(N'dbo.[产品制造大纲流转卡临时追溯标识_主表]',N'产品合格证数量') IS NULL
      ALTER TABLE dbo.[产品制造大纲流转卡临时追溯标识_主表] ADD [产品合格证数量] int NULL;`);
  for (const table of ['产品制造大纲流转卡_主表','返修返工制造大纲流转卡_主表']) {
    await pool.request().query(`
      IF COL_LENGTH(N'dbo.[${table}]',N'归档') IS NULL ALTER TABLE dbo.[${table}] ADD [归档] nvarchar(100) NULL;
      IF COL_LENGTH(N'dbo.[${table}]',N'归档日期') IS NULL ALTER TABLE dbo.[${table}] ADD [归档日期] datetime NULL;`);
  }
}

export async function seedActiveCertificateQinzheFixture(pool) {
  await requireFixture(pool,false);
  await pool.request().query(`
    UPDATE dbo.[产品制造大纲流转卡临时追溯标识_主表] SET [产品合格证数量]=1, [零部件号加质量编号二维码]='certImage'
      WHERE ExcelServerRCID='current-card' AND [零件编号]='SC90000000012';
    IF @@ROWCOUNT<>1 THROW 50001,N'需先创建目标零件的已检流转卡样本',1;
    INSERT dbo.ES_CasePic(RcId,RtfId,PicNo) VALUES ('current-card',2066,'ordinaryImage'),('current-card',4066,'certImage');`);
}

export async function seedExportCertificateQinzheFixture(pool) {
  const tx=pool.transaction();
  await tx.begin();
  try {
    await tx.request().query(`
      IF DB_NAME()<>N'QualitySyncTest_JointQinzhe' THROW 51006,'Expected joint Qinzhe fixture',1;
      IF NOT EXISTS (SELECT 1 FROM dbo.[生产订单中间表新_明细] WHERE ExcelServerRCID=N'order-fixture'
        AND [零件编号]=N'SC90000000012' AND u8id='7001' AND u8autoid='7102')
        THROW 51007,'Expected synthetic production line',1;
      ALTER TABLE dbo.ES_CasePic ADD PhyFileName nvarchar(260),FileType nvarchar(16)`);
    await tx.request().query(`
      INSERT dbo.[产品制造大纲流转卡_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[制造大纲编号],[类别质量编号])
        VALUES ('10.1','rc90000000001',1,'SC90000000012','SC90000000012','outline-1','JOINT-2');
      INSERT dbo.[产品制造大纲流转卡临时追溯标识_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],
        [零件质量编号],[产品合格证数量],[二维码],[零部件号加质量编号二维码])
        VALUES ('10.1','rc90000000001',1,'SC90000000012','SC90000000012','JOINT-2',1,'P90001','P90002');
      INSERT dbo.ES_CasePic(RcId,RtfId,PicNo,PhyFileName,FileType)
        VALUES ('rc90000000001',2066,'P90001','P_rc90000000001_P90001.png','.png'),
               ('rc90000000001',4066,'P90002','P_rc90000000001_P90002.png','.png')`);
    await tx.commit();
  } catch (error) {
    try {await tx.rollback();} catch { /* The fixture transaction may already have rolled back. */ }
    throw error;
  }
}

export async function seedInspectedQinzheFixture(pool,sql) {
  await pool.request().input('part',sql.NVarChar(100),'SC90000000012').query(`
    INSERT dbo.[产品制造大纲流转卡_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[制造大纲编号],[类别质量编号])
      VALUES ('10.1','current-card',1,@part,@part,'outline-1','OLD');
    INSERT dbo.[生产工序信息_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[流水工序号],[工序工时明细主键],[类别质量编号])
      VALUES ('OP','operation',1,@part,@part,10,'op-1','OLD');
    INSERT dbo.[单工序检验_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[工序工时明细主键],[类别质量编号],[检验日期])
      VALUES ('I','inspection',1,@part,@part,'op-1','INSPECT','2026-01-02');
    INSERT dbo.[工序主任分配_明细](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[工序工时明细主键],[类别质量编号])
      VALUES ('D','dispatch',1,@part,@part,'op-1',NULL);
    INSERT dbo.[人员工时信息_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[工序工时明细主键],[操作工],[登录账户],[质量编号])
      VALUES ('H','hour',1,@part,@part,'op-1','w1','a1','OLD'),('H','hour',2,NULL,NULL,'op-1','w2','a2','OLD');
    INSERT dbo.[产品制造大纲流转卡临时追溯标识_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[零件质量编号],[二维码],[零部件号加质量编号二维码])
      VALUES ('10.1','current-card',1,@part,@part,'OLD','ordinaryImage',NULL);
    INSERT dbo.[外协信息基础表_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[工序工时明细主键],[质量编号])
      VALUES ('OUT','outsource',1,@part,@part,'op-1','OLD');
    INSERT dbo.[返工返修工序检验_主表](ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[工序工时明细主键],[类别质量编号])
      VALUES ('RW','rework',1,@part,@part,'op-1','OLD');`);
}
