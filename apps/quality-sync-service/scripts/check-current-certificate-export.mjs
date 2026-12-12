import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectionConfig, sqlDriver } from '../sqlserver.mjs';
import { checkLocatedCertificateExport, validateExportDirectory } from './check-certificate-export.mjs';

const scope = '勤哲数据库当前值与本次客户端导出扫码';
const locatorUrl = new URL('./certificate-export-locator.sql', import.meta.url);
const fields = ['instance', 'part', 'component', 'quality', 'traceQuality', 'fieldId',
  'ordinaryPictureId', 'qualityPictureId', 'ordinaryFileName', 'storedFileName'];
const owners = [['headerPart','headerU8Part'], ['tracePart','traceU8Part']];
const isolatedDatabases = new Set(['QualitySyncTest_Qinzhe', 'QualitySyncTest_JointQinzhe', 'QualitySyncTest_DeskQinzhe']);

function failure(code, message) {
  return {code, result: {scope, verified: false, message, operationStatusUpdated: false}};
}

function currentConfig(env) {
  const config = connectionConfig('QINZHE', env, true);
  const mode = env.QUALITY_SYNC_MODE ?? 'isolated';
  const valid = mode === 'sqlserver' ? config.database.toUpperCase() === 'CXSYSYS' :
    mode === 'isolated' && ['127.0.0.1', 'localhost', '::1'].includes(config.server) && isolatedDatabases.has(config.database);
  if (!valid) throw new Error('请选择勤哲正式业务库或本机专用勤哲隔离库。');
  return config;
}

async function readLocation(pool, sql, statement, part, instance) {
  let result;
  try {
    result = await pool.request().input('part', sql.NVarChar(128), part)
      .input('instance', sql.NVarChar(66), instance).query(statement);
  } catch {
    throw new Error('勤哲单证定位查询失败，请核对只读权限与连接。');
  }
  if (result.recordset?.length !== 1) throw new Error('此次定位未唯一命中一张双码合格证。');
  const row = result.recordset[0];
  if (!row || row.part !== part || row.instance !== instance || fields.some(field => row[field] == null)) {
    throw new Error('定位结果与指定零件、实例或双码字段不符。');
  }
  for (const page of owners) {
    const values = page.map(key => row[key]).filter(value => value!=null && String(value).trim()!=='');
    if (page.some(key => !Object.hasOwn(row,key)) || !values.length || values.some(value => value!==part)) {
      throw new Error('流转卡首页与追溯页的零件归属须分别明确指向指定零件。');
    }
  }
  return row;
}

// A local export documents its own pixels. Reading SQL again checks whether the
// form still references the same values and pictures during this comparison.
export async function runCurrentCertificateExport(args, {env = process.env, loadDriver = sqlDriver, includeImageBytes = false} = {}) {
  const [part, instance, exportDirectory] = args;
  if (args.length !== 3 || typeof part !== 'string' || !/^SC[0-9]{1,126}$/u.test(part) ||
      typeof instance !== 'string' || !/^rc[0-9]{1,64}$/iu.test(instance) ||
      typeof exportDirectory !== 'string' || !exportDirectory.trim()) {
    return failure(2, '用法：node scripts/check-current-certificate-export.mjs <完整SC> <表单实例号> <本次导出目录>');
  }

  let pool, report;
  try {
    const directory = await validateExportDirectory(exportDirectory);
    const config = currentConfig(env);
    const statement = await readFile(locatorUrl, 'utf8');
    let sql, actual;
    try {
      sql = await loadDriver(env);
      pool = new sql.ConnectionPool(config);
      await pool.connect();
      actual = await pool.request().query('SELECT DB_NAME() AS currentDatabase');
    } catch {
      throw new Error('未能建立勤哲只读连接并确认目标库。');
    }
    if (actual.recordset?.length !== 1 || actual.recordset[0]?.currentDatabase?.toUpperCase() !== config.database.toUpperCase()) {
      throw new Error('实际连接的数据库与指定勤哲目标不一致。');
    }
    const before = await readLocation(pool, sql, statement, part, instance);
    let imageBytes;
    const scan = await checkLocatedCertificateExport(directory, before, {
      captureImages:includeImageBytes===true ? bytes => { imageBytes=bytes; } : undefined,
    });
    const after = await readLocation(pool, sql, statement, part, instance);
    if ([...fields, ...owners.flat()].some(field => before[field] !== after[field])) {
      throw new Error('扫码前后的勤哲表单、质量编号或图片引用已变化，请重新导出并核验。');
    }
    report = {code: scan.verified ? 0 : 1, result: {...scan, scope, databaseQuality: after.quality,
      databaseTraceQuality: after.traceQuality, ordinaryPictureId: after.ordinaryPictureId, qualityPictureId: after.qualityPictureId}};
    if (imageBytes) report.imageBytes = imageBytes;
  } catch (error) {
    const message = error?.code || !(error instanceof Error) ? '无法完成本次单证或导出文件的读取。' : error.message;
    report = failure(1, message);
  } finally {
    if (pool) {
      try { await pool.close(); }
      catch { report = failure(1, '勤哲只读连接未能正常关闭。'); }
    }
  }
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {code, result} = await runCurrentCertificateExport(process.argv.slice(2));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = code;
}
