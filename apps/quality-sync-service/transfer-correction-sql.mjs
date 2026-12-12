import { inspectU8, inspectKfu, kfuConflict, transaction, validateColumn, applyLocked } from './upstream.mjs';
import { RequestError, validatePart, validateTarget } from './workflow.mjs';
import { headerArchiveState } from './trace-fields.mjs';

const middle = 'dbo.[生产订单中间表新_明细]';
const trace = 'dbo.[产品制造大纲流转卡临时追溯标识_主表]';
const header = 'dbo.[产品制造大纲流转卡_主表]';
const middleField = '生产订单中间表新_明细.质量编号';
const present = value => typeof value === 'string' && value.trim() !== '';
const columnValue = value => `CONVERT(varbinary(max),CONVERT(nvarchar(max),${value}))`;

// Match String.trim() for optional SC fields. The quality and drawing joins
// themselves use the source columns' native collation.
const whitespace = '\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
const hasText = field => `CONVERT(nvarchar(max),${field}) COLLATE Latin1_General_100_BIN2 LIKE @hasText`;
const optionalOwner = field => `CASE WHEN ${hasText(field)} THEN CONVERT(nvarchar(max),${field}) END`;
const pageSize = 25;
const invalidOwner = field => `${field} IS NULL OR DATALENGTH(${field})>256 OR DATALENGTH(${field})<>2*LEN(${field})
        OR ${field} COLLATE Latin1_General_100_BIN2 NOT LIKE N'SC[0-9]%'
        OR SUBSTRING(${field},3,128) COLLATE Latin1_General_100_BIN2 LIKE N'%[^0-9]%'`;
const invalidLocator = `c.locatorCount<>1 OR NOT (${hasText('c.template')} AND ${hasText('c.instance')} AND ${hasText('c.rowNo')})`;

// Both lists paginate distinct numbers. Kind 1 is included, kind 0 needs
// review, and kind 2 is excluded. Keep one counted row for out-of-range pages.
const numberedPage = `numbered AS (
    SELECT c.*,DENSE_RANK() OVER (PARTITION BY kind ORDER BY quality) AS qualityNo,
      ROW_NUMBER() OVER (PARTITION BY kind ORDER BY quality,template,instance,rowNo) AS sequenceNo
    FROM classified c WHERE kind<>2
  ), counted AS (
    SELECT n.*,MAX(CASE WHEN kind=1 THEN qualityNo ELSE 0 END) OVER () AS total,
      COUNT_BIG(CASE WHEN kind=0 THEN 1 END) OVER () AS uncertain FROM numbered n
  )
  SELECT template,instance,rowNo,quality,owner,archiveState,kind,qualityNo,total,uncertain,
    CASE WHEN quality=@current THEN 1 ELSE 0 END AS matchesCurrent FROM counted
  WHERE (kind=1 AND (qualityNo BETWEEN CONVERT(bigint,@offset)+1 AND CONVERT(bigint,@offset)+${pageSize} OR sequenceNo=1))
    OR (kind=0 AND sequenceNo<=5)
  ORDER BY kind,qualityNo,sequenceNo`;

const occupiedPageQuery = `
  WITH candidates AS (
    SELECT CONVERT(nvarchar(max),t.ExcelServerRTID) AS template,
      CONVERT(nvarchar(max),t.ExcelServerRCID) AS instance,CONVERT(nvarchar(40),t.ExcelServerRN) AS rowNo,
      t.[零件质量编号] AS quality,${optionalOwner('t.[零件编号]')} AS sc,${optionalOwner('t.[u8零件编号]')} AS u8sc,
      (SELECT COUNT_BIG(*) FROM ${trace} d WHERE d.ExcelServerRTID=t.ExcelServerRTID
        AND d.ExcelServerRCID=t.ExcelServerRCID AND d.ExcelServerRN=t.ExcelServerRN) AS locatorCount,
      card.hits AS headerCount,card.sc AS headerSc,card.u8sc AS headerU8,COALESCE(card.archiveState,'unknown') AS archiveState
    FROM ${trace} t
    CROSS APPLY (SELECT COUNT_BIG(*) AS hits,MAX(${optionalOwner('h.[零件编号]')}) AS sc,
        MAX(${optionalOwner('h.[U8零件编号]')}) AS u8sc,MAX(${headerArchiveState}) AS archiveState
      FROM ${header} h WHERE h.ExcelServerRTID=t.ExcelServerRTID AND h.ExcelServerRCID=t.ExcelServerRCID) card
    WHERE t.[零组件图号]=@drawing AND ${hasText('t.[零件质量编号]')}
  ), classified AS (
    SELECT c.*,o.owner,CASE
      WHEN ${invalidLocator} OR c.headerCount>1 OR ${invalidOwner('o.owner')}
        OR ${columnValue('c.sc')}<>${columnValue('c.u8sc')}
        OR ${columnValue('c.headerSc')}<>${columnValue('o.owner')}
        OR ${columnValue('c.headerU8')}<>${columnValue('o.owner')} THEN 0
      WHEN ${columnValue('o.owner')}=${columnValue('@part')} THEN 2 ELSE 1 END AS kind
    FROM candidates c CROSS APPLY (SELECT COALESCE(c.sc,c.u8sc) AS owner) o
  ), ${numberedPage}`;

// A trace for the SC counts even if its drawing or quality has changed.
// A header can flag uncertain attribution only when it has an actual trace.
const pendingPageQuery = `
  WITH candidates AS (
    SELECT CONVERT(nvarchar(max),m.ExcelServerRTID) AS template,
      CONVERT(nvarchar(max),m.ExcelServerRCID) AS instance,CONVERT(nvarchar(40),m.ExcelServerRN) AS rowNo,
      m.[质量编号] AS quality,CONVERT(nvarchar(max),m.[零件编号]) AS owner,
      (SELECT COUNT_BIG(*) FROM ${middle} d WHERE d.ExcelServerRTID=m.ExcelServerRTID
        AND d.ExcelServerRCID=m.ExcelServerRCID AND d.ExcelServerRN=m.ExcelServerRN) AS locatorCount
    FROM ${middle} m WHERE m.[零件图号]=@drawing AND ${hasText('m.[质量编号]')}
      AND (m.[零件编号] IS NULL OR ${columnValue('m.[零件编号]')}<>${columnValue('@part')})
  ), traceRefs AS (
    SELECT t.[零件编号] AS sc,t.[u8零件编号] AS alternate FROM ${trace} t
    UNION ALL SELECT t.[u8零件编号],t.[零件编号] FROM ${trace} t
  ), linked AS (
    SELECT c.owner,MAX(CASE WHEN ${columnValue('r.sc')}=${columnValue('c.owner')}
      AND (r.alternate IS NULL OR NOT (${hasText('r.alternate')}) OR ${columnValue('r.alternate')}=${columnValue('c.owner')})
      THEN 2 ELSE 0 END) AS kind
    FROM (SELECT DISTINCT owner FROM candidates) c JOIN traceRefs r ON r.sc=c.owner GROUP BY c.owner
  ), classified AS (
    SELECT c.*,NULL AS archiveState,CASE
      WHEN ${invalidLocator} OR ${invalidOwner('c.owner')} THEN 0
      WHEN l.kind IS NOT NULL THEN l.kind
      WHEN EXISTS (SELECT 1 FROM ${header} h JOIN ${trace} t
          ON h.ExcelServerRTID=t.ExcelServerRTID AND h.ExcelServerRCID=t.ExcelServerRCID
          WHERE h.[零件编号]=c.owner OR h.[U8零件编号]=c.owner) THEN 0
      ELSE 1 END AS kind
    FROM candidates c LEFT JOIN linked l ON l.owner=c.owner
  ), ${numberedPage}`;

// Read the middle-table drawing first. A duplicate middle row with the same
// drawing does not prevent a read-only lookup. Correction retains its own
// stricter single business-row and U8 identity checks.
async function occupiedSource(db,sql,part) {
  const {recordset}=await db.request().input('part',sql.NVarChar(128),part)
    .input('hasText',sql.NVarChar(64),'%[^'+whitespace+']%').query(`
      SELECT COUNT_BIG(*) AS hits,
        MAX(CASE WHEN ${columnValue('[零件编号]')}<>${columnValue('@part')} THEN 1 ELSE 0 END) AS ambiguousSc,
        COUNT(DISTINCT [零件图号]) AS drawings, MIN([零件图号]) AS drawing,
        MAX(CASE WHEN ${hasText('[零件图号]')} THEN 0 ELSE 1 END) AS missingDrawing,
        COUNT(DISTINCT [质量编号]) AS qualities, MIN([质量编号]) AS quality,
        COUNT_BIG([质量编号]) AS filledQualities
      FROM ${middle} WHERE [零件编号]=@part`);
  const source=recordset[0], issues=[];
  if (!Number(source.hits)) issues.push('勤哲生产订单中间表新未查到本件。');
  else if (source.ambiguousSc) issues.push('中间表的零件编号无法精确对应输入的 SC。');
  else if (source.drawings!==1 || source.missingDrawing) issues.push('勤哲中间表的本件零件图号为空或不唯一。');
  if (issues.length) return {drawing:null,current:null,issues};
  const multipleValues=source.qualities>1 || (source.qualities===1 && String(source.filledQualities)!==String(source.hits));
  if (multipleValues) issues.push('中间表同一 SC 有多个当前质量编号。');
  return {drawing:source.drawing,current:multipleValues?null:source.quality,issues};
}

async function readNumberPage(db,sql,source,page,query,label) {
  const {recordset}=await db.request().input('part',sql.NVarChar(128),source.part)
    .input('drawing',sql.NVarChar(sql.MAX),source.drawing).input('current',sql.NVarChar(sql.MAX),source.current)
    .input('offset',sql.Int,page.offset).input('hasText',sql.NVarChar(64),'%[^'+whitespace+']%').query(query);
  const groups=new Map();
  for (const r of recordset) {
    page.total=Number(r.total);
    if (r.kind===0) {
      page.issues.push('质量编号 '+r.quality+' 的'+label+'归属或定位待核实（模板 '+(r.template??'未填写')+'、实例 '+
        (r.instance??'未填写')+'、行 '+(r.rowNo??'未填写')+'）。');
    } else if (Number(r.qualityNo)>page.offset) {
      const key=String(r.qualityNo);
      if (!groups.has(key)) groups.set(key,{quality:r.quality,matchesCurrent:r.matchesCurrent===1,owners:[]});
      const owner={part:r.owner,template:r.template,instance:r.instance,row:r.rowNo};
      if (r.archiveState) owner.archiveState=r.archiveState;
      groups.get(key).owners.push(owner);
    }
  }
  const uncertain=Number(recordset[0]?.uncertain ?? 0);
  if (uncertain>5) page.issues.push('共有 '+uncertain+' 条'+label+'归属或定位待核实，已列出前 5 条。');
  page.items=[...groups.values()];
  if (page.total>page.offset+pageSize) page.nextOffset=page.offset+pageSize;
}

export async function readTransferOccupied(pool,sql,part,offset=0,pendingOffset=0) {
  validatePart(part);
  if ([offset,pendingOffset].some(value=>!Number.isSafeInteger(value) || value<0 || value>2147483647))
    throw new RequestError(400,'质量编号列表的起始位置无效。');
  return transaction(pool,sql,async db=>{
    const {drawing,current,issues}=await occupiedSource(db,sql,part);
    const pending={items:[],offset:pendingOffset,nextOffset:null,total:0,issues:[]};
    const result={part,drawing,current,items:[],offset,nextOffset:null,total:0,issues,pending};
    Object.assign(result,await inspectOwnIssue(db,sql,part));
    if (!drawing) return result;
    await readNumberPage(db,sql,result,result,occupiedPageQuery,'追溯行');
    await readNumberPage(db,sql,result,pending,pendingPageQuery,'中间表行或对应追溯行');
    return result;
  });
}

async function middleRows(db, sql, part, anchor, issues) {
  const {recordset} = await db.request().input('part',sql.NVarChar(128),part)
    .input('detail',sql.BigInt,anchor?.detailId ?? null).query(`
    SELECT CONVERT(nvarchar(max),m.ExcelServerRTID) AS template, CONVERT(nvarchar(max),m.ExcelServerRCID) AS instance,
      CONVERT(nvarchar(40),m.ExcelServerRN) AS rowNo, m.[零件编号] AS part, m.[零件图号] AS drawing,
      CONVERT(varchar(24),TRY_CONVERT(bigint,m.u8id)) AS headerId,
      CONVERT(varchar(24),TRY_CONVERT(bigint,m.u8autoid)) AS detailId, m.[质量编号] AS value,
      (SELECT COUNT_BIG(*) FROM ${middle} d WHERE d.ExcelServerRTID=m.ExcelServerRTID AND
        d.ExcelServerRCID=m.ExcelServerRCID AND d.ExcelServerRN=m.ExcelServerRN) AS locatorCount
    FROM ${middle} m WHERE m.[零件编号]=@part OR TRY_CONVERT(bigint,m.u8autoid)=@detail
    ORDER BY m.ExcelServerRTID,m.ExcelServerRCID,m.ExcelServerRN`);
  if (recordset.length!==1) issues.push('勤哲生产订单中间表新未唯一对应一条本件生产明细。');
  const rows=[];
  for (const m of recordset) {
    if (!anchor || m.part!==part || m.headerId!==anchor.headerId || m.detailId!==anchor.detailId ||
        ![m.template,m.instance,m.rowNo].every(present) || Number(m.locatorCount)!==1) {
      issues.push('勤哲中间表的零件、用友来源内码或表单行定位未通过核对。');
      continue;
    }
    if (!present(m.drawing)) issues.push('勤哲中间表的零件图号为空。');
    const locator=[m.template,m.instance,m.rowNo];
    rows.push({id:'qinzhe/'+JSON.stringify(locator),sourceKey:anchor.sourceKey,
      fingerprint:JSON.stringify([part,anchor.fingerprint,m.headerId,m.detailId,m.drawing,...locator]),
      label:middleField,drawing:m.drawing,template:m.template,instance:m.instance,row:m.rowNo,
      headerId:m.headerId,detailId:m.detailId,value:m.value});
  }
  return rows;
}

// Issuance belongs to the SC, regardless of which drawing or quality the card
// still carries. A header alone can only identify an existing trace row.
async function traceRows(db,sql,part,match) {
  const filter=match
    ? 't.[零组件图号]=@drawing AND (t.[零件质量编号]=@original OR t.[零件质量编号]=@target)'
    : `t.[零件编号]=@part OR t.[u8零件编号]=@part OR EXISTS (
        SELECT 1 FROM ${header} h WHERE h.ExcelServerRTID=t.ExcelServerRTID AND h.ExcelServerRCID=t.ExcelServerRCID
          AND (h.[零件编号]=@part OR h.[U8零件编号]=@part))`;
  const {recordset}=await db.request().input('part',sql.NVarChar(128),part)
    .input('drawing',sql.NVarChar(sql.MAX),match?.drawing ?? null)
    .input('original',sql.NVarChar(sql.MAX),present(match?.original)?match.original:null)
    .input('target',sql.NVarChar(sql.MAX),match?.target ?? null).query(`
      SELECT CONVERT(nvarchar(max),t.ExcelServerRTID) AS template,CONVERT(nvarchar(max),t.ExcelServerRCID) AS instance,
        CONVERT(nvarchar(40),t.ExcelServerRN) AS rowNo,
        t.[零件编号] AS sc,t.[u8零件编号] AS u8sc,t.[零组件图号] AS drawing,t.[零件质量编号] AS quality,
        CASE WHEN t.[零件质量编号]=@original THEN 1 ELSE 0 END AS oldHit,
        CASE WHEN t.[零件质量编号]=@target THEN 1 ELSE 0 END AS newHit,
        (SELECT COUNT_BIG(*) FROM ${trace} d WHERE d.ExcelServerRTID=t.ExcelServerRTID AND
          d.ExcelServerRCID=t.ExcelServerRCID AND d.ExcelServerRN=t.ExcelServerRN) AS locatorCount,
        h.hits AS headerCount,h.sc AS headerSc,h.u8sc AS headerU8,COALESCE(h.archiveState,'unknown') AS archiveState
      FROM ${trace} t
      CROSS APPLY (SELECT COUNT_BIG(*) AS hits,MAX(h.[零件编号]) AS sc,MAX(h.[U8零件编号]) AS u8sc,
        MAX(${headerArchiveState}) AS archiveState
        FROM ${header} h WHERE h.ExcelServerRTID=t.ExcelServerRTID AND h.ExcelServerRCID=t.ExcelServerRCID) h
      WHERE ${filter}
      ORDER BY t.ExcelServerRTID,t.ExcelServerRCID,t.ExcelServerRN`);
  return recordset;
}

function traceOwner(m) {
  const owners=[...new Set([m.sc,m.u8sc].filter(present))];
  const [owner]=owners;
  const headers=[m.headerSc,m.headerU8].filter(present);
  if (![m.template,m.instance,m.rowNo].every(present) || Number(m.locatorCount)!==1 ||
      owners.length!==1 || !/^SC[0-9]+$/.test(owner) || owner.length>128 ||
      Number(m.headerCount)>1 || headers.some(sc=>sc!==owner)) return null;
  return owner;
}

async function inspectOwnIssue(db,sql,part) {
  const ownCards=[], ownCardIssues=[];
  for (const m of await traceRows(db,sql,part)) {
    if (traceOwner(m)!==part) {
      const location=[m.template,m.instance,m.rowNo].map(v=>v??'未填写').join('/');
      ownCardIssues.push('本件关联的流转卡 '+location+' 追溯行归属或定位待核实。核实前不能只改两处订单。');
      continue;
    }
    ownCards.push({template:m.template,instance:m.instance,row:m.rowNo,archiveState:m.archiveState,
      drawing:m.drawing,quality:m.quality});
  }
  if (ownCards.length) ownCardIssues.unshift('本件已下发流转卡，不能只改 KFU 和勤哲中间表。请返回质量编号工作台，重新查询并预览三库调整。');
  const ownCardStatus=ownCards.length?'issued':ownCardIssues.length?'uncertain':'not_issued';
  return {ownCardStatus,ownCards,ownCardIssues};
}

async function issuedMatches(db,sql,part,drawing,original,target,issues) {
  const evidence=[], targetEvidence=[];
  if (!present(drawing)) return {evidence,targetEvidence};
  for (const m of await traceRows(db,sql,part,{drawing,original,target})) {
    const owner=traceOwner(m);
    if (!owner) {
      issues.push('命中图号与质量编号的追溯行无法确认归属或定位，请核实流转卡 '+
        [m.template,m.instance,m.rowNo].map(v=>v??'未填写').join('/')+'。');
      continue;
    }
    if (owner===part) continue;
    const row={part:owner,template:m.template,instance:m.instance,row:m.rowNo,drawing:m.drawing,quality:m.quality};
    if (m.oldHit) evidence.push(row);
    if (m.newHit) targetEvidence.push(row);
  }
  return {evidence,targetEvidence};
}

async function updateMiddle(db,sql,part,target,row) {
  const request=db.request().input('part',sql.NVarChar(128),part)
    .input('template',sql.NVarChar(sql.MAX),row.template).input('instance',sql.NVarChar(sql.MAX),row.instance)
    .input('row',sql.NVarChar(40),row.row).input('header',sql.BigInt,row.headerId).input('detail',sql.BigInt,row.detailId)
    .input('drawing',sql.NVarChar(sql.MAX),row.drawing).input('old',sql.NVarChar(sql.MAX),row.before)
    .input('target',sql.NVarChar(sql.MAX),target);
  const {recordset}=await request.query(`UPDATE ${middle} SET [质量编号]=@target
    WHERE ExcelServerRTID=@template AND ExcelServerRCID=@instance AND ExcelServerRN=@row AND [零件编号]=@part
      AND TRY_CONVERT(bigint,u8id)=@header AND TRY_CONVERT(bigint,u8autoid)=@detail
      AND ${columnValue('[零件图号]')}=${columnValue('@drawing')}
      AND (([质量编号] IS NULL AND @old IS NULL) OR ${columnValue('[质量编号]')}=${columnValue('@old')});
    SELECT @@ROWCOUNT AS changed`);
  if (Number(recordset[0]?.changed)!==1) throw new RequestError(409,'中间表行或质量编号已变化，请重新核对。');
}

function verifyOriginal(current,baseline,target,system) {
  if (current.ownCardStatus!=='not_issued') throw new RequestError(409,current.ownCardIssues.join(' '));
  const conflict=kfuConflict(current.kfuCheck);
  if (conflict) throw conflict;
  if (!current.writeAllowed) throw new RequestError(403,current.permissionIssues.join(' '));
  if (current.issues.length) throw new RequestError(409,current.issues.join(' '));
  // Stored MySQL JSON may reorder object keys. Compare business values directly.
  const evidenceKey = rows => JSON.stringify(rows.map(r=>[r.part,r.template,r.instance,r.row,r.drawing,r.quality]));
  if (current.drawing!==baseline.drawing || evidenceKey(current.evidence)!==evidenceKey(baseline.evidence) ||
      current.rows.length!==baseline.rows.length) throw new RequestError(409,'预览后的图号、冲突证据或目标行范围已变化。');
  for (const row of current.rows) {
    const before=baseline.rows.find(saved=>saved.system===row.system && saved.id===row.id);
    if (!before || row.fingerprint!==before.fingerprint || row.sourceKey!==before.sourceKey ||
        (row.before!==before.before && row.before!==target) ||
        (system==='qinzhe' && row.system==='kfu' && row.before!==target))
      throw new RequestError(409,'预览后的生产订单行、归属或原值已变化。');
  }
}

export function transferCorrectionReader({part,sql,pools,permissions,writeEnabled}) {
  async function inspectIn([u8,kfu,qinzhe],target,originalQuality) {
    if (target!==undefined) validateTarget(target);
    const ref=await inspectU8(u8,sql,part,false,false);
    const anchor=ref.issues.length ? undefined : ref.rows[0];
    const own=await inspectOwnIssue(qinzhe,sql,part);
    const issues=[...own.ownCardIssues,...ref.issues];
    const upstream=await inspectKfu(kfu,sql,part,ref);
    issues.push(...upstream.issues);
    const local=await middleRows(qinzhe,sql,part,anchor,issues);
    const drawing=local.length===1 ? local[0].drawing : null;
    const original=originalQuality===undefined ? local[0]?.value : originalQuality;
    const {evidence,targetEvidence}=await issuedMatches(qinzhe,sql,part,drawing,original,target,issues);
    if (!evidence.length) issues.push('未确认其他 SC 的已下发追溯页占用本图号和原质量编号。');
    if (targetEvidence.length) issues.push('新质量编号已由同图号的其他 SC 追溯页使用。');
    const permissionIssues=[], rows=[];
    for (const [system,db,data,column] of [['kfu',kfu,upstream.rows,'kfu'],['qinzhe',qinzhe,local,'middle']]) {
      const report=await permissions({name:system,rows:data,issues:[]},db,sql);
      if (!report.fields.length || report.fields.some(f=>!f.read || !f.update || !f.writableDatabase))
        permissionIssues.push((system==='kfu'?'KFU 生产订单':'勤哲生产订单中间表新')+'未确认质量编号字段的读写权限。');
      if (target!==undefined && data.some(r=>r.value!==target)) issues.push(...await validateColumn(column,db,sql,target));
      for (const {value,...row} of data) rows.push({...row,system,before:value,after:target ?? null});
    }
    return {part,drawing,rows,evidence,targetEvidence,...own,kfuCheck:upstream.kfuCheck,issues:[...new Set(issues)],
      writeAllowed:own.ownCardStatus==='not_issued' && !upstream.issues.length && permissionIssues.length===0,permissionIssues};
  }
  const inspect=(target,original)=>inspectIn(pools,target,original);
  if (!writeEnabled) return {inspect};
  return {inspect,async apply(system,target,baseline) {
    validateTarget(target);
    if (!['kfu','qinzhe'].includes(system) || baseline?.part!==part || !baseline.evidence?.length ||
        baseline.issues?.length || baseline.targetEvidence?.length || baseline.rows?.length!==2 ||
        !baseline.rows.every(row=>row.after===target)) throw new RequestError(409,'本次提交与原预览不符。');
    const original=baseline.rows.find(row=>row.system==='qinzhe')?.before;
    const [u8Pool,kfuPool,mesPool]=pools;
    // Keep the serializable Qinzhe trace check locked through the KFU commit.
    // Each step writes one domain only, and both use the same transaction order.
    return transaction(u8Pool,sql,u8=>transaction(mesPool,sql,mes=>transaction(kfuPool,sql,async kfu=>{
      const dbs=[u8,kfu,mes], before=await inspectIn(dbs,target,original);
      verifyOriginal(before,baseline,target,system);
      const row=before.rows.find(r=>r.system===system);
      if (row.before===target) return row;
      if (system==='qinzhe') await updateMiddle(mes,sql,part,target,row);
      else {
        const inspect=async()=>inspectKfu(kfu,sql,part,await inspectU8(u8,sql,part,false,false),true);
        await applyLocked('kfu',kfu,sql,part,target,[{...row,value:row.before}],inspect);
      }
      const after=await inspectIn(dbs,target,original);
      verifyOriginal(after,baseline,target,system);
      const saved=after.rows.find(r=>r.system===system);
      if (saved.before!==target) throw new RequestError(409,'本库回读与指定质量编号不一致。');
      return saved;
    })));
  }};
}
