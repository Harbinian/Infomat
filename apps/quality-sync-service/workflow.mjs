import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { checkCertificates, sameCertificates } from './certificate.mjs';

export const systems = ['u8', 'kfu', 'qinzhe'];
const now = () => new Date().toISOString();

export class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
// An observed mismatch invalidates this particular export. A read failure
// only prevents the current attempt and may be retried with the same files.
class ChangedExport extends RequestError {}
export function validatePart(part) {
  if (typeof part !== 'string' || !/^SC[0-9]+$/.test(part) || part.length > 128) {
    throw new RequestError(400, '请输入完整的 SC 零件编号。');
  }
}
export function validateTarget(target) {
  if (typeof target !== 'string' || !target.trim() || target.trim() !== target ||
      target.length > 4000 || /[\u0000-\u001f\u007f]/u.test(target)) {
    throw new RequestError(400, '请输入项目管理部指定的新质量编号，核对首尾空白及控制字符。');
  }
}
export const writesConfirmed = op => op.readbackOnly===true || !!op.sqlVerifiedAt ||
  (op.domains?.length===systems.length && op.domains.every(d=>!!d.confirmedAt));
function errorText(err) {
  if (err instanceof RequestError) return err.message;
  // Driver errors can include SQL text, account details or business values.
  if (!err?.code && err?.constructor === Error && /^[\u3400-\u9fff]/u.test(err.message) && err.message.length <= 240)
    return err.message;
  return '数据库操作未确认成功。请核对连接、字段容量、唯一性约束和数据库权限后重试。';
}
function checkSnapshot(snapshot) {
  if (!Array.isArray(snapshot?.rows) || !Array.isArray(snapshot.issues)) throw new Error('系统返回的核对结果不完整。');
  const ids = new Set();
  for (const row of snapshot.rows) {
    if (!row.id || ids.has(row.id) || (row.value !== null && typeof row.value !== 'string')) {
      throw new Error('关联行标识重复或质量编号值无效。');
    }
    ids.add(row.id);
  }
  return snapshot;
}
function sameScope(expected, current) {
  const originals = new Map(expected.map(r => [r.id, r]));
  return originals.size === current.length && current.every(r => {
    const old = originals.get(r.id);
    return old && old.sourceKey === r.sourceKey && old.fingerprint === r.fingerprint;
  });
}
function sameValues(expected, current) {
  const values = new Map(expected.map(r => [r.id, r.value]));
  return current.every(r => r.value === values.get(r.id));
}
function hasPictureLocations(certs, part) {
  const nonblank = value => typeof value === 'string' && value.trim().length > 0;
  return new Set(certs.map(c=>c.id)).size === certs.length &&
    new Set(certs.map(c=>c.rcId)).size === certs.length &&
    certs.every(c=>c.templateId === '10.1' && c.part === part &&
      [c.id,c.rcId,c.rowNo,c.component,c.ordinaryPictureId,c.qualityPictureId].every(nonblank) &&
      c.ordinaryFieldId === 2066 && c.qualityFieldId === 4066 && c.ordinaryPictureId !== c.qualityPictureId);
}
function samePictures(before, after) {
  return before.ordinaryPictureId === after.ordinaryPictureId && before.qualityPictureId === after.qualityPictureId;
}
function pendingCertificates(op) {
  if (op.status !== 'certificate_pending' || !Number.isFinite(Date.parse(op.sqlVerifiedAt)))
    throw new RequestError(409,'仅能核验三库已回读、正在等待合格证的调整单。');
  const certs = op.domains.find(d => d.name === 'qinzhe')?.certificates ?? [];
  if (!certs.length || certs.some(c => !c.rcId || c.part !== op.part) ||
      new Set(certs.map(c => c.rcId)).size !== certs.length)
    throw new RequestError(409,'本单未能唯一定位每张在办合格证。');
  return certs;
}
function selectedCertificate(op, {instance,directory}) {
  const certs = pendingCertificates(op);
  if (typeof instance !== 'string' || typeof directory !== 'string' || !isAbsolute(directory))
    throw new RequestError(400,'请选择本单合格证并填写本次导出的本机绝对目录。');
  const cert = certs.find(c => c.rcId === instance);
  if (!cert) throw new RequestError(400,'所选表单实例不属于本单的在办合格证。');
  return cert;
}
async function scanExport(op, cert, directory, readExport, keepImages = false) {
  const {result,imageBytes} = await readExport([op.part,cert.rcId,directory],{includeImageBytes:keepImages});
  if (result.instance !== cert.rcId || result.part !== op.part)
    throw new RequestError(422,result.message || '无法读取指定合格证的双码导出。');
  if (result.component !== cert.component)
    throw new ChangedExport(409,'合格证的零部件号与本单预览不一致，请核对当前流转卡。');
  const matchesTarget = result.verified === true && result.ordinaryPart === op.part &&
    result.databaseQuality === op.target && result.databaseTraceQuality === op.target && result.observedQuality === op.target;
  let message = result.message;
  if (matchesTarget) message = '本次导出的双码及勤哲当前质量编号与本单目标相符。';
  else if (result.databaseQuality !== op.target) message = '勤哲当前质量编号与本单目标不一致。';
  const comparison = {instance:cert.rcId,part:op.part,target:op.target,matchesTarget,databaseQuality:result.databaseQuality,
    exportQuality:result.observedQuality,message,operationStatusUpdated:false};
  if (!keepImages) return comparison;
  if (!matchesTarget) throw new ChangedExport(422,cert.rcId + '：' + (message || '导出双码未能通过核验。'));
  const checkedAt = now();
  const expectedPictures = [result.qualityPictureId,result.ordinaryPictureId];
  if (!Array.isArray(result.images) || result.images.length !== 2 || imageBytes?.length !== 2 ||
      expectedPictures.some(p => !p) || expectedPictures[0] === expectedPictures[1])
    throw new RequestError(422,'未取得本次实扫的两张独立图片及其定位信息。');
  for (const [i,image] of result.images.entries()) {
    const bytes = imageBytes[i];
    if (!Buffer.isBuffer(bytes) || createHash('sha256').update(bytes).digest('hex') !== image.sha256 ||
        image.fileName.toLowerCase() !== (expectedPictures[i]+'.png').toLowerCase())
      throw new RequestError(422,'留存的码图与本次扫码证据不一致。');
    const written = Date.parse(image.observedWrittenAt);
    if (!Number.isFinite(written) || written <= Date.parse(op.sqlVerifiedAt) || written > Date.parse(checkedAt))
      throw new ChangedExport(422,cert.rcId + ' 的导出时间无法对应本次调整，请从在办原表重新导出到新目录。');
  }
  const evidence = {instance:cert.rcId,component:cert.component,part:op.part,ordinaryPart:result.ordinaryPart,
    quality:result.observedQuality,databaseQuality:result.databaseQuality,traceQuality:result.databaseTraceQuality,
    ordinaryPictureId:result.ordinaryPictureId,qualityPictureId:result.qualityPictureId,
    images:result.images,checkedAt,directory:resolve(directory)};
  return {evidence,imageBytes};
}
function bindDomains(domains) {
  const keys = domains.map(d => new Set(d.rows.map(r => r.sourceKey).filter(Boolean)));
  if (keys.some(s => s.size !== 1) || new Set(keys.flatMap(s => [...s])).size !== 1) {
    for (const d of domains) d.issues.push('三套系统未共同定位到同一条生产订单明细。');
  }
}
export function createPartLookup(adapters, { includeSalesReference = false } = {}) {
  if (systems.some((name, i) => adapters[i]?.name !== name) || adapters.length !== 3)
    throw new Error('三个系统的接口配置不完整。');
  return async function lookup(part, target) {
    validatePart(part);
    const domains = await Promise.all(adapters.map(async adapter => {
      try {
        const snap = checkSnapshot(await adapter.inspect(part));
        const issues = [...snap.issues];
        if (target !== undefined && !issues.length && adapter.validateTarget) {
          const changes=snap.rows.filter(row=>row.value!==target);
          if (changes.length) {
            try { issues.push(...await adapter.validateTarget(part,target,changes)); }
            catch { issues.push('已读取当前单据，但目标质量编号的字段校验未完成，请重试。'); }
          }
        }
        return { ...snap, name: adapter.name, issues };
      } catch (e) { return { name: adapter.name, rows: [], issues: [errorText(e)], unavailable: true,
        ...(adapter.name==='kfu' && {kfuCheck:{status:'unavailable',rows:[]}}) }; }
    }));
    const snapshot = {part, domains};
    if (includeSalesReference && adapters[0].readSalesReference) {
      const u8 = domains[0];
      if (u8.issues.length || u8.rows.length !== 1) {
        snapshot.salesReference = {status:'unavailable', reason:'未能唯一确认用友生产订单明细。'};
      } else {
        try { snapshot.salesReference = await adapters[0].readSalesReference(u8.rows[0]); }
        catch { snapshot.salesReference = {status:'unavailable', reason:'未能读取对应的销售订单来源。'}; }
      }
    }
    bindDomains(domains);
    return snapshot;
  };
}

const previewSources = new WeakMap();
export const sourceOfPreview = preview => previewSources.get(preview);

// This projection uses the same scoped inspection and target checks as the
// workflow, but has no journal, writable adapter, or operation identifier.
export function createReadOnlyPreview(adapters) {
  const lookup = createPartLookup(adapters);
  return async function preview(part, target) {
    validateTarget(target);
    const snapshot = await lookup(part,target);
    const domains = snapshot.domains.map((domain,index) => {
      const {name,issues,unavailable=false,preserved=[],findings=[],certificates=[]} = domain;
      if (!issues.length && !adapters[index].validateTarget && domain.rows.some(row=>row.value !== target))
        issues.push('此系统未提供目标质量编号的字段校验。');
      if (certificates.length && !hasPictureLocations(certificates,part))
        issues.push('在办合格证的表单实例和两个图片字段未能唯一定位。');
      const rows = domain.rows.map(({fingerprint, ...row}) => ({
        ...row,
        before: row.storedValue ?? row.value,
        after: (row.prefix ?? '') + target,
        action: issues.length ? 'review' : row.value === target ? 'unchanged' : 'change',
      }));
      return {name,unavailable,issues,rows,preserved,findings,certificates,
        ...(domain.kfuCheck && {kfuCheck:domain.kfuCheck})};
    });
    const result = {part,target,queriedAt:now(),status:domains.some(d=>d.issues.length) ? 'needs_review' : 'preview',domains};
    previewSources.set(result, snapshot);
    return result;
  };
}
export function journalEvent(op, operator, audit = {}) {
  op.updatedAt = now();
  return {at:op.updatedAt,operator,status:op.status,...audit,domains:op.domains.map(d=>({
    name:d.name,status:d.status,attempted:!!d.attempted,error:d.error
  }))};
}

function createSqliteJournal(directory, operator, dataset) {
  mkdirSync(directory, { recursive: true });
  // A process-wide SQLite lock is released by the OS on crash. It prevents two workers
  // from resuming the same journal at the same time, including across local processes.
  const owner = new DatabaseSync(join(directory, 'owner.sqlite'));
  try { owner.exec('BEGIN EXCLUSIVE'); } catch { owner.close(); throw new Error('该调整台账已由另一实例打开。'); }
  const db = new DatabaseSync(join(directory, 'operations.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY, scope TEXT NOT NULL, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, operation_id TEXT NOT NULL, body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS events_by_operation ON events(operation_id,id);
    CREATE TABLE IF NOT EXISTS export_images(sha256 TEXT PRIMARY KEY, png BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS operation_images(operation_id TEXT NOT NULL, sha256 TEXT NOT NULL,
      PRIMARY KEY(operation_id,sha256));`);
  const saveQuery = db.prepare('INSERT INTO operations (id,scope,body) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body');
  const appendEvent = db.prepare('INSERT INTO events(operation_id,body) VALUES (?,?)');
  const storeImage = db.prepare('INSERT OR IGNORE INTO export_images(sha256,png) VALUES (?,?)');
  const linkImage = db.prepare('INSERT OR IGNORE INTO operation_images(operation_id,sha256) VALUES (?,?)');
  const save = (op, audit = {}, imageBytes = []) => {
    const event = journalEvent(op,operator,audit);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const png of imageBytes) {
        const hash = createHash('sha256').update(png).digest('hex');
        storeImage.run(hash,png); linkImage.run(op.id,hash);
      }
      saveQuery.run(op.id, dataset, JSON.stringify(op));
      appendEvent.run(op.id,JSON.stringify(event));
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    return op;
  };
  const list = () => db.prepare('SELECT body FROM operations WHERE scope=? ORDER BY rowid DESC').all(dataset).map(x => JSON.parse(x.body));
  for (const op of list().filter(x => x.status === 'running')) {
    op.status = op.domains.some(d => d.status === 'complete') ? 'partial' : 'failed';
    op.message = '上次执行中断；再次执行会先逐域回读。'; save(op);
  }
  function get(id) {
    const row = db.prepare('SELECT body FROM operations WHERE id=? AND scope=?').get(id, dataset);
    if (!row) throw new RequestError(404, '未找到调整单。');
    return JSON.parse(row.body);
  }
  const detail = id => ({...get(id),events:db.prepare('SELECT body FROM events WHERE operation_id=? ORDER BY id')
    .all(id).map(row=>JSON.parse(row.body))});
  function imageForOperation(id, hash) {
    get(id);
    const row = db.prepare('SELECT png FROM export_images JOIN operation_images USING(sha256) WHERE operation_id=? AND sha256=?').get(id,hash);
    if (!row) throw new RequestError(404,'本单没有此项留存图片。');
    return Buffer.from(row.png);
  }
  return {save,get,detail,list,imageForOperation,close() { db.close(); owner.close(); }};
}

export function createWorkflow({directory,dataset,...options}) {
  return createJournalWorkflow({...options,journal:createSqliteJournal(directory,options.operator,dataset)});
}

export function createJournalWorkflow({adapters,journal,writeEnabled,operator,certificateReader=null}) {
  const lookup = createPartLookup(adapters);
  const {save,get,detail,list,imageForOperation,close} = journal;
  const active = new Set();
  function takePartLock(part) {
    if (active.has(part)) throw new RequestError(409,'这个零件正在办理，请稍后查看结果。');
    active.add(part);
  }
  const byName = new Map(adapters.map(adapter => [adapter.name, adapter]));
  async function preview(part, target) {
    validateTarget(target);
    return fromSnapshot(await lookup(part,target),target,randomUUID());
  }
  async function fromSnapshot({part,domains},target,id,queriedAt,{readbackOnly=false}={}) {
    const qinzhe = domains.find(d => d.name === 'qinzhe');
    const certs = qinzhe.certificates ?? [];
    const certificateChecks = await checkCertificates(certs,certificateReader,target);
    const located = hasPictureLocations(certs,part);
    const defer = certs.length > 0 && !certificateReader && located && domains.every(d=>!d.issues.length);
    if (defer) {
      for (const check of certificateChecks) check.deferred = true;
    } else {
      if (certs.length && !certificateReader && !located) qinzhe.issues.push('活动合格证的表单实例和两个图片字段未能唯一定位。');
      for (const check of certificateChecks.filter(c=>!c.read)) qinzhe.issues.push(check.rcId+'：'+check.message);
    }
    const status = domains.some(d => d.issues.length) ? 'blocked' : 'preview';
    return save({ id, part, target, operator, status, createdAt: now(), ...(queriedAt && {queriedAt}),
      ...(readbackOnly && {readbackOnly:true}), certificateChecks,
      ...(defer && {message:'已定位活动合格证。确认执行后将更新三库，再从在办原表重新导出合格证，逐证登记后按人工核验办结。'}),
      domains: domains.map(d => ({ ...d, status: 'pending' })) });
  }
  async function execute(id) {
    const op = await get(id);
    const verifyOnly = op.status === 'certificate_pending' || writesConfirmed(op);
    if (!writeEnabled && !verifyOnly) throw new RequestError(403, '当前连接仅开放查询和预览。');
    if (op.status === 'complete') return op;
    if (!verifyOnly && !['preview','partial','failed'].includes(op.status)) throw new RequestError(409, '本次预览已失效，请重新查询并预览。');
    takePartLock(op.part);
    const failed = (domain, status, message) => {
      const confirmed = op.domains.some(d => d.status === 'complete' || d.confirmedAt);
      domain.status = status; domain.error = message;
      op.status = confirmed ? 'partial' : status;
      delete op.message;
      return save(op);
    };
    const kfu = op.domains.find(d=>d.name==='kfu');
    function readFailure(snapshot) {
      const check = snapshot.domains.find(d=>d.name==='kfu')?.kfuCheck;
      if (check) kfu.kfuCheck=check;
      const unavailable = snapshot.domains.find(d => d.unavailable);
      if (unavailable) return failed(op.domains.find(d => d.name === unavailable.name), 'failed', unavailable.issues[0]);
    }
    function verifyDomains(snapshot) {
      const failure = readFailure(snapshot);
      if (failure) return failure;
      for (const domain of op.domains) {
        const result = snapshot.domains.find(d => d.name === domain.name);
        domain.after = result.rows;
        if (result.issues.length || !sameScope(domain.rows,result.rows) ||
            !sameCertificates(domain.certificates,result.certificates) || result.rows.some(r => r.value !== op.target)) {
          return failed(domain,'conflict',result.issues[0] || '三域最终回读发现范围或值有变化，请核对后重新预览。');
        }
        domain.status = 'complete';
        delete domain.error;
      }
    }
    try {
      if (!verifyOnly) {op.status = 'running'; await save(op);}
      const current = await lookup(op.part,op.target);
      const failure = readFailure(current);
      if (failure) return failure;
      for (const domain of op.domains) {
        const snap = current.domains.find(s => s.name === domain.name);
        const identityOk = !snap.issues.length && sameScope(domain.rows, snap.rows) && sameCertificates(domain.certificates,snap.certificates);
        const atTarget = snap.rows.every(r => r.value === op.target);
        // A retry may already have committed before the process lost its response.
        if (!identityOk || (!sameValues(domain.rows, snap.rows) && !(domain.attempted && atTarget)) ||
            (domain.confirmedAt && !atTarget)) {
          domain.after = snap.rows;
          return failed(domain,'conflict',snap.issues[0] || '预览后记录范围或原值发生变化，请重新预览。');
        }
      }
      const plannedQinzhe = op.domains.find(d=>d.name==='qinzhe');
      const certs = plannedQinzhe.certificates ?? [];
      if (!verifyOnly && certs.length && !plannedQinzhe.attempted) {
        const previous = new Map(op.certificateChecks.map(c=>[c.id,c]));
        const deferred = certs.every(c=>previous.get(c.id)?.deferred === true);
        const live = current.domains.find(d=>d.name==='qinzhe').certificates;
        const originals = new Map(certs.map(c=>[c.id,c]));
        if (deferred && (!hasPictureLocations(live,op.part) || live.some(c=>!samePictures(originals.get(c.id),c)))) {
          return failed(plannedQinzhe,'conflict','执行前合格证的图片定位已变化，请重新预览。');
        }
        if (certificateReader || !deferred) {
          const fresh = await checkCertificates(live,certificateReader,op.target);
          if (fresh.some(c=>{
            const old = previous.get(c.id);
            return !c.read || (old?.deferred ? c.quality!==originals.get(c.id).quality :
              !old?.read || c.quality!==old.quality || c.imageSha256!==old.imageSha256);
          })) {
            // A partially committed operation can be retried. Keep its preview
            // baseline so the same conflicting image cannot pass on a second try.
            if (!op.domains.some(d=>d.attempted)) op.certificateChecks = fresh;
            return failed(plannedQinzhe,'conflict','执行前合格证源图已变化或无法读取，请重新预览。');
          }
        }
      }
      for (const domain of verifyOnly ? [] : op.domains) {
        const adapter = byName.get(domain.name);
        domain.attempted = true; domain.status = 'pending'; delete domain.error; await save(op);
        try {
          const result = checkSnapshot(await adapter.apply(op.part, op.target, domain.rows, kfu.rows[0]));
          if (result.kfuCheck) kfu.kfuCheck=result.kfuCheck;
          domain.after = result.rows;
          if (result.issues.length || !sameScope(domain.rows, result.rows) || result.rows.some(r => r.value !== op.target))
            return failed(domain,'conflict','提交后的域内回读与预览范围或目标值不一致。');
          domain.status = 'complete'; domain.confirmedAt = now(); await save(op);
        } catch (e) {
          if (e instanceof RequestError && e.kfuCheck) {
            kfu.kfuCheck=e.kfuCheck;
            return failed(domain,'conflict',errorText(e));
          }
          return failed(domain,'failed',errorText(e));
        }
      }
      const final = verifyOnly ? current : await lookup(op.part);
      const domainFailure = verifyDomains(final);
      if (domainFailure) return domainFailure;
      if (certs.length) {
        op.sqlVerifiedAt ??= now();
        const currentCerts=final.domains.find(d=>d.name==='qinzhe').certificates;
        op.certificateChecks=await checkCertificates(currentCerts,certificateReader,op.target);
        if (op.certificateChecks.every(c=>c.verified)) {
          // Picture IDs do not version the external bytes. Take two bounded
          // samples of the entire set, then reread SQL. Neither pass locks the files.
          const firstHashes=new Map(op.certificateChecks.map(c=>[c.id,c.imageSha256]));
          op.certificateChecks=await checkCertificates(currentCerts,certificateReader,op.target);
          for (const check of op.certificateChecks) {
            if (check.verified && firstHashes.get(check.id)!==check.imageSha256) {
              check.verified=false;
              check.message='两次扫码之间组合码图片内容已变化，请重新读取。';
            }
          }
          const afterScan = await lookup(op.part);
          const changedDomain = verifyDomains(afterScan);
          if (changedDomain) return changedDomain;
          const latest = new Map(afterScan.domains.find(d=>d.name==='qinzhe').certificates.map(c=>[c.id,c]));
          const observed = new Map(currentCerts.map(c=>[c.id,c]));
          for (const check of op.certificateChecks) {
            const before = observed.get(check.id), after = latest.get(check.id);
            if (!samePictures(before,after)) {
              check.verified = false;
              check.message = '扫码期间勤哲更换了该表单的码图，请重新读取。';
            }
          }
        }
        if (!op.certificateChecks.every(c=>c.verified)) {
          op.status='certificate_pending';
          if (!certificateReader) {
            for (const check of op.certificateChecks) check.deferred = true;
            op.message='三库已提交并回读。请从勤哲在办原表重新导出合格证，逐张登记后人工核验办结。也可接入实时源图核验。';
          } else {
            op.message='请按每张在办合格证的核验结果办理。仍显示旧号的，在勤哲原表刷新并保存组合码后重读。';
          }
          return save(op);
        }
      }
      op.status = 'complete'; op.verifiedAt = now(); delete op.message;
      return save(op);
    } finally { active.delete(op.part); }
  }
  async function checkExport(id, data, readExport) {
    const op = await get(id), cert = selectedCertificate(op,data);
    const result = await scanExport(op,cert,data.directory,readExport);
    if ((await get(id)).status !== 'certificate_pending') throw new RequestError(409,'核对期间调整单状态已变化，请刷新单据。');
    return result;
  }
  function invalidateRegistration(op, instance) {
    op.manualExports = (op.manualExports ?? []).filter(e => e.instance !== instance);
  }
  async function recordExport(id, data, readExport) {
    const op = await get(id), cert = selectedCertificate(op,data);
    takePartLock(op.part);
    try {
      const {evidence,imageBytes} = await scanExport(op,cert,data.directory,readExport,true);
      const record = {...evidence,operator};
      const other = (op.manualExports ?? []).filter(e => e.instance !== cert.rcId);
      const imagePath = (entry,img) => {
        const file = join(entry.directory,img.fileName);
        return process.platform === 'win32' ? file.toLowerCase() : file;
      };
      const used = new Set(other.flatMap(e => e.images.map(img => imagePath(e,img))));
      if (record.images.some(img => used.has(imagePath(record,img))))
        throw new RequestError(409,'同一导出文件已用于本单另一张证，请分别从对应的在办原表导出。');
      op.manualExports = [...other,record];
      return save(op,{action:'manual_export_recorded',evidence:record},imageBytes);
    } catch (err) {
      const previous = op.manualExports?.find(e => e.instance === cert.rcId);
      if (err instanceof ChangedExport && previous?.directory === resolve(data.directory))
        invalidateRegistration(op,cert.rcId);
      if (err instanceof RequestError) await save(op,{action:'manual_export_rejected',instance:cert.rcId,reason:err.message});
      throw err;
    } finally { active.delete(op.part); }
  }
  async function readManualScope(op, planned) {
    const {domains} = await lookup(op.part);
    const unavailable = domains.find(d => d.unavailable);
    if (unavailable) throw new RequestError(503,'三库回读暂未完成：' + unavailable.name + '。请恢复连接后从原单重试。');
    for (const actual of domains) {
      const original = op.domains.find(d => d.name === actual.name);
      if (actual.issues.length || !sameScope(original.rows,actual.rows) || actual.rows.some(r => r.value !== op.target))
        throw new RequestError(409,actual.name + ' 回读的记录范围、归属或质量编号与本单不符，请核对当前记录。');
    }
    const certs = domains.find(d => d.name === 'qinzhe').certificates ?? [];
    if (!sameCertificates(planned,certs) || !hasPictureLocations(certs,op.part) || certs.some(c => c.quality !== op.target))
      throw new RequestError(409,'在办合格证的范围、归属或质量编号已变化，请重新查询核对。');
    return {domains,certs};
  }
  async function manualComplete(id, data, readExport) {
    const op = await get(id);
    if (data.confirmedFresh !== true) throw new RequestError(400,'请办理人确认全部合格证均于本次改号后从在办原表重新导出。');
    if (op.status === 'complete' && op.manualVerification?.method === 'client_export') return op;
    const planned = pendingCertificates(op);
    const registered = new Map((op.manualExports ?? []).map(e => [e.instance,e]));
    if (registered.size !== planned.length || planned.some(c => !registered.has(c.rcId)))
      throw new RequestError(409,'请先逐张登记本单全部在办合格证的导出文件。');
    takePartLock(op.part);
    try {
      const before = await readManualScope(op,planned);
      const certificates = [];
      for (const cert of before.certs) {
        const entry = registered.get(cert.rcId);
        try {
          const {evidence} = await scanExport(op,cert,entry.directory,readExport,true);
          if (!samePictures(cert,evidence) || !samePictures(entry,evidence) ||
              evidence.images.some((img,i) => img.sha256 !== entry.images[i]?.sha256))
            throw new ChangedExport(409,cert.rcId + ' 的导出图片或勤哲图片引用已变化，请重新导出并登记此证。');
          certificates.push({...evidence,operator,registeredBy:entry.operator,registeredAt:entry.checkedAt});
        } catch (err) {
          if (err instanceof ChangedExport) invalidateRegistration(op,cert.rcId);
          throw err;
        }
      }
      const after = await readManualScope(op,planned);
      const scanned = new Map(certificates.map(e => [e.instance,e]));
      const changed = after.certs.find(c => !samePictures(c,scanned.get(c.rcId)));
      if (changed) {
        const reason = changed.rcId + ' 在办结回读期间更换了图片，请重新导出并登记此证。';
        invalidateRegistration(op,changed.rcId);
        throw new RequestError(409,reason);
      }
      for (const domain of op.domains) domain.after = after.domains.find(d => d.name === domain.name).rows;
      const at = now();
      op.manualVerification = {method:'client_export',operator,at,confirmedFresh:true,certificates,
        domains:after.domains.map(d => ({name:d.name,rows:d.rows.length}))};
      op.certificateChecks = after.certs.map(c => ({id:c.id,rcId:c.rcId,component:c.component,quality:op.target,
        read:true,verified:true,imageSha256:scanned.get(c.rcId).images[0].sha256,message:'办理人重新导出，工作台已复扫留存的双码。'}));
      op.status = 'complete'; op.verifiedAt = at; delete op.message;
      return save(op,{action:'manual_completed',verification:op.manualVerification});
    } catch (err) {
      if (err instanceof RequestError) await save(op,{action:'manual_completion_rejected',reason:err.message});
      throw err;
    } finally { active.delete(op.part); }
  }
  return { lookup: createPartLookup(adapters, {includeSalesReference:true}),
    preview, fromSnapshot, execute, checkExport, recordExport, manualComplete, imageForOperation,
    get, detail, list, close };
}
