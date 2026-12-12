import { createUpstreamAdapters, guardKfuSource, kfuConflict, readKfuCheck } from './upstream.mjs';
import { createQinzheAdapter, listQinzheQualityFields } from './qinzhe.mjs';
import { readTraceFields } from './trace-fields.mjs';
import { readTransferOccupied, transferCorrectionReader } from './transfer-correction-sql.mjs';
import { createPartLookup, RequestError, validatePart } from './workflow.mjs';

const domains = ['U8','KFU','QINZHE'];

export function connectionTargets(env) {
  const mode = env.QUALITY_SYNC_MODE ?? 'isolated';
  if (!['sqlserver','isolated'].includes(mode)) throw new Error('运行模式无效。');
  const targets = domains.map(domain => {
    const prefix = 'QUALITY_SYNC_'+domain+'_';
    return [env[prefix+'SERVER'],env[prefix+'PORT'] || '1433',env[prefix+'DATABASE']];
  });
  if (mode === 'isolated' && targets.some(([host,,db]) =>
    !['127.0.0.1','localhost','::1'].includes(host) || !/^QualitySyncTest_[A-Za-z0-9_]+$/.test(db || ''))) {
    throw new Error('隔离模式只连接本机 QualitySyncTest 系列专用数据库。');
  }
  if (mode === 'sqlserver' && (!/^UFDATA_333_\d{4}$/i.test(targets[0][2] || '') ||
      targets[1][2]?.toUpperCase() !== 'KFU8QZ' || targets[2][2]?.toUpperCase() !== 'CXSYSYS')) {
    throw new Error('当前适配范围为用友 333 账套、KFU8QZ 和 CXSYSYS，请核对连接目标。');
  }
  if (new Set(targets.map(t=>JSON.stringify(t).toLowerCase())).size!==domains.length)
    throw new Error('三个系统需要独立目标库。');
  return targets;
}

export async function sqlDriver(env = process.env) {
  const driver = env.QUALITY_SYNC_SQL_DRIVER || 'tedious';
  if (driver === 'tedious') return (await import('mssql')).default;
  if (driver !== 'windows-odbc' || process.platform !== 'win32') throw new Error('SQL Server 驱动设置无效。');
  try { return (await import('mssql/msnodesqlv8.js')).default; }
  catch { throw new Error('未能加载 Windows SQL Server 原生驱动组件。'); }
}

export function connectionConfig(domain, env = process.env, lookupOnly = false) {
  if (!['U8', 'KFU', 'QINZHE'].includes(domain)) throw new Error('未知数据库连接。');
  const prefix = `QUALITY_SYNC_${domain}_`;
  const read = name => {
    const value = env[prefix + name];
    if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少连接配置 ${prefix}${name}。`);
    return value;
  };
  const port = Number(env[prefix + 'PORT'] ?? '1433');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${prefix}PORT 无效。`);
  const trust = env[prefix + 'TRUST_SERVER_CERTIFICATE'] ?? 'false';
  if (!['true', 'false'].includes(trust)) throw new Error(`${prefix}TRUST_SERVER_CERTIFICATE 应为 true 或 false。`);
  const server = read('SERVER'), database = read('DATABASE');
  const localTestPipe = env.QUALITY_SYNC_MODE === 'isolated' && server === '127.0.0.1' &&
    port === 17323 && /^QualitySyncTest_[A-Za-z0-9_]+$/.test(database);
  // The existing factory connector uses this TLS policy for the legacy Qinzhe instance.
  const factoryQinzhe = (lookupOnly || env.QUALITY_SYNC_WRITE_ENABLED === 'true') && env.QUALITY_PLATFORM_QINZHE_FACTORY_TLS === 'true' &&
    env.QUALITY_SYNC_MODE === 'sqlserver' && env.QUALITY_SYNC_SQL_DRIVER === 'tedious' &&
    domain === 'QINZHE' && database === 'CXSYSYS' && /^192\.0\.2\.20(?:\\[\p{L}\p{Nd}_$-]+)?$/u.test(server);
  return {
    server, database, user: read('USER'), password: read('PASSWORD'), port,
    options: { encrypt: !localTestPipe, trustServerCertificate: trust === 'true', readOnlyIntent:lookupOnly, appName: 'Infomat-Quality-Sync',
      ...(factoryQinzhe && {cryptoCredentialsDetails:{minVersion:'TLSv1',ciphers:'DEFAULT:@SECLEVEL=0'}}) },
    pool: { min: 0, max: 6, idleTimeoutMillis: 30000 },
    connectionTimeout: 10000, requestTimeout: 30000,
    ...(env.QUALITY_SYNC_SQL_DRIVER === 'windows-odbc' && {
      // node-mssql's native driver builds the ODBC string before this hook.
      // Explicitly forward the same per-connection certificate and intent settings.
      beforeConnect(nativeConfig) {
        const base = nativeConfig.conn_str.replace(/;$/, '');
        const trustCertificate = trust === 'true' ? 'Yes' : 'No';
        const intent = lookupOnly ? 'ReadOnly' : 'ReadWrite';
        nativeConfig.conn_str = `${base};TrustServerCertificate=${trustCertificate};ApplicationIntent=${intent};APP=Infomat-Quality-Sync;`;
      },
    }),
  };
}

async function prepareAdapters(env, lookupOnly) {
  connectionTargets(env);
  const readOnly = lookupOnly || env.QUALITY_SYNC_WRITE_ENABLED !== 'true';
  const configs = domains.map(name => connectionConfig(name, env, readOnly));
  const sql = await sqlDriver(env);
  const pools = configs.map(config => new sql.ConnectionPool(config));
  const close = () => Promise.all(pools.map(pool => pool.close()));
  const [u8Pool, kfuPool, qinzhePool] = pools;
  const qinzhe = createQinzheAdapter(qinzhePool, sql);
  const adapters = [...createUpstreamAdapters({ u8Pool, kfuPool, sql }),
    {...qinzhe,apply:guardKfuSource(kfuPool,sql,qinzhe.apply)}];
  return {configs, pools, adapters, close, sql};
}

async function connectToTarget(pool, config) {
  await pool.connect();
  const result = await pool.request().query('SELECT DB_NAME() AS currentDatabase');
  if (result.recordset[0]?.currentDatabase?.toUpperCase() !== config.database.toUpperCase())
    throw new Error('实际数据库与指定目标不一致。');
}

const qualityFields = new Map(listQinzheQualityFields().map(({table,field}) =>
  [table + '.' + field, {table:'dbo.' + table, field}]));
const upstreamQualityFields = {
  u8: {table:'dbo.mom_orderdetail',field:'Define29'},
  kfu: {table:'dbo.momorderdetail',field:'质量编号'},
};

// Table and column names are data parameters, sourced only from adapter mappings.
// Column-level permissions must be evaluated even when a table-level privilege exists.
async function inspectPermissions(domain, pool, sql) {
  const {name,rows} = domain;
  const unique = new Map();
  for (const row of rows) {
    const field = name === 'qinzhe' ? qualityFields.get(row.label) : upstreamQualityFields[name];
    if (!field) throw new Error('待调整字段不在已映射的质量编号范围内。');
    unique.set(field.table+'.'+field.field,field);
  }
  const fields = [...unique.values()];
  if (!fields.length) return {name,rowCount:0,fields:[],allowed:false};
  const request = pool.request();
  const values = fields.map(({table,field},i)=>{
    request.input('table'+i,sql.NVarChar(256),table).input('field'+i,sql.NVarChar(128),field);
    return '(@table'+i+', @field'+i+')';
  });
  const result = await request.query(`SELECT f.tableName, f.fieldName,
    HAS_PERMS_BY_NAME(f.tableName, 'OBJECT', 'SELECT', f.fieldName, 'COLUMN') AS canRead,
    HAS_PERMS_BY_NAME(f.tableName, 'OBJECT', 'UPDATE', f.fieldName, 'COLUMN') AS canUpdate,
    CONVERT(nvarchar(60), DATABASEPROPERTYEX(DB_NAME(), 'Updateability')) AS databaseAccess
    FROM (VALUES ${values.join(',')}) AS f(tableName,fieldName)`);
  const permissions = result.recordset.map(r=>({table:r.tableName,field:r.fieldName,read:r.canRead === 1,
    update:r.canUpdate === 1,writableDatabase:r.databaseAccess === 'READ_WRITE'}));
  return {name,rowCount:rows.length,fields:permissions,
    allowed:!domain.issues.length && permissions.length === fields.length && permissions.every(p=>p.read && p.update && p.writableDatabase)};
}

async function scopedConnections(env, part, lookupOnly, readSnapshot) {
  validatePart(part);
  const withinScope = env.QUALITY_PLATFORM_WRITE_SCOPE === undefined ? env.QUALITY_PLATFORM_WRITE_PART === part :
    env.QUALITY_PLATFORM_WRITE_SCOPE === 'selected-part' && env.QUALITY_PLATFORM_WRITE_PART === undefined;
  if (!withinScope || (!lookupOnly && env.QUALITY_SYNC_WRITE_ENABLED !== 'true'))
    throw new RequestError(403,'此零件未开放正式改号。');
  const {configs,pools,adapters,close} = await prepareAdapters(env,lookupOnly);
  try {
    const opened = await Promise.allSettled(pools.map((pool,i)=>connectToTarget(pool,configs[i])));
    if (opened.some(result=>result.status !== 'fulfilled')) throw new Error('三库连接不完整。');
    // The authenticated lookup handler may supply its just-read rows for the
    // permission display. Every writable connection always inspects again.
    const snapshot = lookupOnly && readSnapshot ? readSnapshot : await createPartLookup(adapters)(part);
    if (snapshot.part !== part || snapshot.domains.length !== adapters.length ||
        adapters.some((adapter,i)=>snapshot.domains[i].name !== adapter.name)) throw new Error('权限核对的零件或来源不匹配。');
    const sql = await sqlDriver(env);
    const checked = await Promise.all(snapshot.domains.map((domain,i)=>inspectPermissions(domain,pools[i],sql)));
    const check = snapshot.domains.find(d=>d.name==='kfu').kfuCheck;
    if (check && check.status!=='unique') checked.find(d=>d.name==='kfu').kfuCheck=check;
    const report = {part,allowed:checked.every(d=>d.allowed) && !kfuConflict(check),domains:checked};
    return {adapters,close,report};
  } catch {
    await close().catch(()=>{});
    throw new RequestError(503,'未能完整核对三套业务库的来源、目标字段和权限，请核对连接后重试。');
  }
}

export async function inspectPlatformWritePermissions(env,part,readSnapshot) {
  const {close,report} = await scopedConnections(env,part,true,readSnapshot);
  try { return report; } finally { await close(); }
}

export function platformPermissionCache(check, clock = Date.now) {
  let last;
  return (part,snapshot,fresh=false) => {
    if (!fresh && !snapshot && last && last.part === part && clock() < last.validUntil) return last.report;
    const entry = {part,validUntil:Infinity};
    last = entry;
    entry.report = Promise.resolve().then(()=>check(part,snapshot)).then(report=>{
      entry.validUntil = clock() + 30000;
      return report;
    },error=>{
      entry.validUntil = 0;
      throw error;
    });
    return entry.report;
  };
}

export async function createScopedWriteAdapters(env,part) {
  const {adapters,close,report} = await scopedConnections(env,part,false);
  if (!report.allowed) {
    await close();
    const conflict = kfuConflict(report.domains.find(d=>d.name==='kfu')?.kfuCheck);
    if (conflict) throw conflict;
    const missing = report.domains.filter(d=>!d.allowed).map(d=>{
      const fields = d.fields.filter(f=>!f.read || !f.update || !f.writableDatabase).map(f=>f.table+'.'+f.field);
      return d.name+' '+(fields.join('、') || '本件记录归属待核对');
    });
    throw new RequestError(403,'三库未全部通过本件归属和字段读写权限核对：'+missing.join('；'));
  }
  const scoped = adapters.map(adapter=>{
    const requireScope = fn => (selected,...args)=>{
      if (selected !== part) throw new RequestError(403,'写入连接只用于本单指定的零件。');
      return fn(selected,...args);
    };
    return {name:adapter.name,inspect:requireScope(adapter.inspect),
      validateTarget:requireScope(adapter.validateTarget),apply:requireScope(adapter.apply)};
  });
  return {adapters:scoped,close};
}

export async function createTransferCorrectionConnection(env,part,writeEnabled=false) {
  validatePart(part);
  const scopeAllowed = env.QUALITY_PLATFORM_WRITE_SCOPE === 'selected-part' && env.QUALITY_PLATFORM_WRITE_PART === undefined;
  if (!scopeAllowed || typeof writeEnabled!=='boolean' || (writeEnabled && env.QUALITY_SYNC_WRITE_ENABLED!=='true'))
    throw new RequestError(403,'当前工作台未开放转单质量编号更正。');
  connectionTargets(env);
  const sql = await sqlDriver(env);
  const configs = domains.map(name=>connectionConfig(name,env,!writeEnabled || name==='U8'));
  const pools = configs.map(config=>new sql.ConnectionPool(config));
  const close = () => Promise.all(pools.map(pool=>pool.close()));
  try {
    const started=await Promise.allSettled(pools.map((pool,i)=>connectToTarget(pool,configs[i])));
    if (started.some(result=>result.status==='rejected')) throw new Error('目标库未核实。');
    return {...transferCorrectionReader({part,sql,pools,permissions:inspectPermissions,writeEnabled}),close};
  } catch {
    await close().catch(()=>{});
    throw new RequestError(503,'未能连接本件的订单来源及转入数据库，请核对连接和读取权限。');
  }
}

export async function createSqlAdapters(env = process.env) {
  const {configs, pools, adapters, close} = await prepareAdapters(env,false);
  try {
    for (const [index, pool] of pools.entries()) await connectToTarget(pool, configs[index]);
    return {adapters, close};
  } catch {
    await Promise.allSettled(pools.map(pool => pool.close()));
    throw new Error('未能建立质量编号同步的专用数据库连接，请检查三域连接配置。');
  }
}

export async function createLookupAdapters(env = process.env) {
  const {configs, pools, adapters, close, sql} = await prepareAdapters(env,true);
  const targetsReady = [];
  function openTarget(index) {
    return targetsReady[index] ??= connectToTarget(pools[index], configs[index]);
  }
  async function traceFields(part) {
    validatePart(part);
    await openTarget(2);
    return readTraceFields(pools[2],sql,part);
  }
  async function occupied(part,offset,pendingOffset) {
    validatePart(part);
    await openTarget(2);
    const ledger = await readTransferOccupied(pools[2],sql,part,offset,pendingOffset);
    // Keep Qinzhe's lists available even when the KFU check fails.
    try {
      await openTarget(1);
      return {...ledger,kfuCheck:await readKfuCheck(pools[1],sql,part)};
    } catch {
      return {...ledger,kfuCheck:{status:'unavailable',rows:[]}};
    }
  }
  return {close, readTraceFields:traceFields, readTransferOccupied:occupied, adapters: adapters.map((adapter,index)=>({
    name: adapter.name,
    ...(adapter.readSalesReference && {readSalesReference: adapter.readSalesReference}),
    validateTarget: adapter.validateTarget,
    async inspect(part) {
      try {
        await openTarget(index);
        // KFU also reads the U8 order detail to verify the source key.
        if (adapter.name === 'kfu') await openTarget(0);
      } catch {
        throw new Error('未能确认此域的只读连接和目标库，请核对连接、证书和读取权限。');
      }
      return adapter.inspect(part);
    },
  }))};
}
