import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import mysql from 'mysql2/promise';
import { listQinzheQualityFields } from './qinzhe.mjs';
import { RequestError, validatePart, validateTarget } from './workflow.mjs';
import { mysqlOperations, operationTables } from './operation-journal.mjs';

const sources = [
  {id:'u8', name:'用友 U8', engine:'SQL Server', access:'只读'},
  {id:'kfu', name:'KFU', engine:'SQL Server', access:'只读'},
  {id:'qinzhe', name:'勤哲', engine:'SQL Server', access:'只读'},
];

const field = (sourceId, tableName, fieldName, role, matchFields, description) =>
  ({sourceId, tableName, fieldName, role, matchFields, description});

const fields = [
  field('u8','dbo.mom_orderdetail','Define29','生产质量编号',['Define28','MoId','MoDId'],
    '按 SC 定位生产订单明细，核对生产单号及行号。'),
  field('u8','dbo.SO_SODetails','cDefine29','销售来源质量编号',['iSOsID','cSOCode','iRowNo'],
    '从生产明细的销售来源行读取组件质量编号，供核对销售来源。'),
  field('kfu','dbo.momorderdetail','质量编号','生产质量编号',['账套号','U8ID','U8AUTOID','零件编号','BOM编号','ID'],
    '先跨账套按零件编号核对勤哲的取数来源，再核对 333 账套的用友生产单、明细内码及接口行。'),
  ...listQinzheQualityFields().map(source => {
    const fields = [...source.owners, ...(source.op ? [source.op] : []), 'ExcelServerRTID','ExcelServerRCID','ExcelServerRN'];
    let description = '核对本件的编号字段，用模板、表单实例和行号定位原记录。';
    if (source.upstream) {
      fields.push('u8id','u8autoid');
      description += '用 U8 主单和明细内码核对三库生产订单来源。';
    }
    if (source.op) description += '核对本件的工序工时明细主键。';
    if (source.cardHeader) description += '并核对同实例的' + source.cardHeader + '。';
    if (source.work) {
      fields.push('ExcelServerWIID');
      description += '在办工作项参与预览，已完结工作项保留原值。';
    }
    if (source.field === '零部件号加质量编号') description += '按本行零部件号和质量编号核对组合字段。';
    return field('qinzhe','dbo.'+source.table,source.field,'生产质量编号',fields,description);
  }),
];

const rules = [
  {id:'u8-part-order',sourceId:'u8',description:'SC 对应用友生产订单明细的 Define28，或生产单号 MoCode 与正数行号 SortSeq 的拼接值。适配器校验唯一明细和两种标识的一致性。'},
  {id:'u8-sales-line',sourceId:'u8',description:'销售来源使用生产明细的 OrderType=1、OrderDId 与销售明细 iSOsID 关联，核对来源单号。销售订单的质量编号仅作来源参考。'},
  {id:'kfu-u8-detail',sourceId:'kfu',description:'按勤哲取数条件跨账套查询相同 SC，命中多行时列明记录并暂停改号。只允许改 333 账套，须按 U8ID、U8AUTOID 分别核对用友 MoId、MoDId，同时核对 SC 与生产单号。入库批号仅作提示。'},
  {id:'qinzhe-order',sourceId:'qinzhe',description:'生产订单中间表新_明细按零件编号定位，以 u8id、u8autoid 核对用友主单和明细。三个系统须指向同一生产明细。'},
  {id:'qinzhe-operation',sourceId:'qinzhe',description:'工序关联记录使用本件唯一的工序工时明细主键，并核对有值的零件编号。识别到的单工序检验记录随本件参与预览。'},
  {id:'qinzhe-history',sourceId:'qinzhe',description:'已确认归档的流转卡、历史工作项与已保存的打印快照保留当时值。在办副本按已核实的归属和工作状态识别。'},
  {id:'qinzhe-certificate',sourceId:'qinzhe',description:'在办产品合格证按流转卡实例定位。普通码对应 SC，组合码对应零部件号和质量编号。人工核验使用从在办原表重新导出的证书。'},
];

const digest = value => createHash('sha256').update(value).digest('hex');
// Keep older release catalogs intact. Concurrent application versions can each
// describe the exact mapping they actually use.
const charset = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin';
const schema = [
  ...operationTables,
  `CREATE TABLE IF NOT EXISTS qp_sources (
    revision CHAR(64) CHARACTER SET ascii NOT NULL, id VARCHAR(16) CHARACTER SET ascii NOT NULL,
    name VARCHAR(100) NOT NULL, engine VARCHAR(30) NOT NULL, access_mode VARCHAR(30) NOT NULL,
    PRIMARY KEY(revision,id)) ${charset}`,
  `CREATE TABLE IF NOT EXISTS qp_fields (
    revision CHAR(64) CHARACTER SET ascii NOT NULL, source_id VARCHAR(16) CHARACTER SET ascii NOT NULL,
    table_name VARCHAR(128) NOT NULL, field_name VARCHAR(128) NOT NULL, field_role VARCHAR(64) NOT NULL,
    match_fields JSON NOT NULL, description TEXT NOT NULL,
    PRIMARY KEY(revision,source_id,table_name,field_name)) ${charset}`,
  `CREATE TABLE IF NOT EXISTS qp_rules (
    revision CHAR(64) CHARACTER SET ascii NOT NULL, id VARCHAR(64) CHARACTER SET ascii NOT NULL,
    source_id VARCHAR(16) CHARACTER SET ascii NOT NULL, description TEXT NOT NULL,
    PRIMARY KEY(revision,id)) ${charset}`,
  `CREATE TABLE IF NOT EXISTS qp_previews (
    id CHAR(64) CHARACTER SET ascii NOT NULL, owner_key CHAR(64) CHARACTER SET ascii NOT NULL,
    part VARCHAR(128) CHARACTER SET ascii NOT NULL, target TEXT NOT NULL, queried_at DATETIME(3) NOT NULL,
    saved_at DATETIME(3) NOT NULL, snapshot JSON NOT NULL, PRIMARY KEY(id),
    KEY qp_owner_part_time (owner_key,part,saved_at,id)) ${charset}`,
];

async function seedCatalog(pool,sources,revision) {
  const connection = await pool.getConnection();
  try {
    for (const statement of schema) await connection.query(statement);
    await connection.beginTransaction();
    await connection.query('INSERT INTO qp_sources (revision,id,name,engine,access_mode) VALUES ? ON DUPLICATE KEY UPDATE id=qp_sources.id', [
      sources.map(s=>[revision,s.id,s.name,s.engine,s.access]),
    ]);
    await connection.query('INSERT INTO qp_fields (revision,source_id,table_name,field_name,field_role,match_fields,description) VALUES ? ON DUPLICATE KEY UPDATE source_id=qp_fields.source_id', [
      fields.map(f=>[revision,f.sourceId,f.tableName,f.fieldName,f.role,JSON.stringify(f.matchFields),f.description]),
    ]);
    await connection.query('INSERT INTO qp_rules (revision,id,source_id,description) VALUES ? ON DUPLICATE KEY UPDATE id=qp_rules.id', [
      rules.map(r=>[revision,r.id,r.sourceId,r.description]),
    ]);
    await connection.commit();
  } catch (error) {
    await connection.rollback().catch(()=>{});
    throw error;
  } finally {
    connection.release();
  }
}

function ownerKey(actor) {
  if (typeof actor !== 'string' || !actor.trim()) throw new RequestError(403,'无法识别预览记录所属用户。');
  return digest(actor);
}

const columns = 'id,part,target,queried_at AS queriedAt,saved_at AS savedAt';
const summary = row => ({id:row.id,part:row.part,target:row.target,
  queriedAt:row.queriedAt.toISOString(),savedAt:row.savedAt.toISOString()});

async function withDatabase(action) {
  try { return await action(); }
  catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(503,'平台 MySQL 暂不可用，请检查专用平台库后重试。');
  }
}

export async function openPlatformStore(env=process.env,{writeEnabled=false}={}) {
  const catalogSources = writeEnabled ? sources.map(s=>({...s,access:'查询；受控改号需核对字段权限'})) : sources;
  const revision = digest(JSON.stringify([catalogSources,fields,rules]));
  const config = suffix=>env['QUALITY_PLATFORM_MYSQL_'+suffix];
  const database = config('DATABASE') || 'quality_sync_platform';
  const passwordFile = config('PASSWORD_FILE') || '/run/secrets/quality_mysql_password';
  const port = Number(config('PORT') || 3306);
  if (!/^quality_sync_platform(?:_test(?:_[a-z0-9]{1,20})?)?$/.test(database) ||
      !config('HOST') || !config('USER') || !Number.isInteger(port) || port<1 || port>65535) {
    throw new RequestError(503,'请配置平台专用 MySQL 主机、端口、数据库及应用账号。');
  }
  let pool;
  try {
    const password = (await readFile(passwordFile,'utf8')).replace(/\r?\n$/, '');
    if (!password) throw new Error();
    pool = mysql.createPool({host:config('HOST'),port,database,user:config('USER'),password,
      charset:'utf8mb4',timezone:'Z',connectionLimit:4,connectTimeout:5000,enableKeepAlive:true});
    const [[active]] = await pool.query('SELECT DATABASE() AS db');
    if (active.db !== database) throw new Error();
    await seedCatalog(pool,catalogSources,revision);
  } catch {
    if (pool) await pool.end().catch(()=>{});
    throw new RequestError(503,'无法初始化平台专用 MySQL，请核对连接、挂载的凭据和库内权限。');
  }

  return {
    operationJournal:(dataset,actor) => mysqlOperations(pool,dataset,actor),
    async health() {
      const [[row]] = await withDatabase(()=>pool.execute('SELECT DATABASE() AS db, COUNT(*) AS registered FROM qp_sources WHERE revision=?',[revision]));
      if (row.db !== database || Number(row.registered) !== sources.length) throw new RequestError(503,'平台来源目录尚未就绪。');
      return {engine:'mysql',ready:true};
    },
    async catalog() {
      const queries = [
        'SELECT id,name,engine,access_mode AS access FROM qp_sources WHERE revision=? ORDER BY FIELD(id,\'u8\',\'kfu\',\'qinzhe\')',
        'SELECT source_id AS sourceId,table_name AS tableName,field_name AS fieldName,field_role AS role,match_fields AS matchFields,description FROM qp_fields WHERE revision=? ORDER BY FIELD(source_id,\'u8\',\'kfu\',\'qinzhe\'),table_name,field_name',
        'SELECT id,source_id AS sourceId,description FROM qp_rules WHERE revision=? ORDER BY FIELD(source_id,\'u8\',\'kfu\',\'qinzhe\'),id',
      ];
      const [sources,fields,rules] = await withDatabase(()=>Promise.all(queries.map(q=>pool.execute(q,[revision]).then(([rows])=>rows))));
      return {sources,fields,rules};
    },
    async savePreview(preview,actor) {
      const owner = ownerKey(actor);
      validatePart(preview?.part);
      validateTarget(preview.target);
      const queriedAt = new Date(preview.queriedAt);
      if (typeof preview.queriedAt !== 'string' || !Number.isFinite(queriedAt.getTime()) ||
          !['preview','needs_review'].includes(preview.status) || !Array.isArray(preview.domains) ||
          sources.some((s,i)=>preview.domains[i]?.name!==s.id) || preview.domains.length!==sources.length) {
        throw new RequestError(400,'无法保存缺少取数时间或三库明细的预览。');
      }
      const body = JSON.stringify(preview);
      const id = digest(owner+'\n'+body);
      return withDatabase(async () => {
        await pool.execute(`INSERT INTO qp_previews (id,owner_key,part,target,queried_at,saved_at,snapshot)
          VALUES (?,?,?,?,?,UTC_TIMESTAMP(3),?) ON DUPLICATE KEY UPDATE id=qp_previews.id`,
          [id,owner,preview.part,preview.target,queriedAt,body]);
        const [[row]] = await pool.execute('SELECT '+columns+' FROM qp_previews WHERE id=? AND owner_key=?',[id,owner]);
        return summary(row);
      });
    },
    async listPreviews(part,actor) {
      const owner = ownerKey(actor);
      validatePart(part);
      const [rows] = await withDatabase(()=>pool.execute('SELECT '+columns+' FROM qp_previews WHERE owner_key=? AND part=? ORDER BY saved_at DESC,id DESC',[owner,part]));
      return rows.map(summary);
    },
    async getPreview(part,id,actor) {
      const owner = ownerKey(actor);
      validatePart(part);
      if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new RequestError(400,'预览记录标识无效。');
      const [[row]] = await withDatabase(()=>pool.execute('SELECT '+columns+',snapshot FROM qp_previews WHERE id=? AND owner_key=? AND part=?',[id,owner,part]));
      return row ? {...summary(row),preview:row.snapshot} : null;
    },
    close:()=>pool.end(),
  };
}
