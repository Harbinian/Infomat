import { RequestError } from './workflow.mjs';

const account = '333';

function queryU8(lock, includeQuality) {
  const hint = lock ? 'WITH (UPDLOCK, HOLDLOCK)' : '';
  return `
    WITH Suffixes AS (
      SELECT LEFT(@part, CASE WHEN LEN(@part) > n.digits THEN LEN(@part) - n.digits ELSE 0 END) AS orderCode,
             RIGHT(@part, n.digits) AS lineCode
      FROM (VALUES (1),(2),(3),(4),(5),(6),(7),(8),(9),(10)) AS n(digits)
      WHERE LEN(@part) > n.digits
    ), Matches AS (
      SELECT d.MoDId FROM dbo.mom_orderdetail d ${hint} WHERE d.Define28 = @part
      UNION
      SELECT d.MoDId FROM Suffixes s
      JOIN dbo.mom_order h ${hint} ON h.MoCode = s.orderCode
      JOIN dbo.mom_orderdetail d ${hint} ON d.MoId = h.MoId
        AND d.SortSeq > 0 AND CONVERT(nvarchar(10), d.SortSeq) = s.lineCode
    )
    SELECT CONVERT(varchar(24), d.MoDId) AS detailId, CONVERT(varchar(24), d.MoId) AS headerId,
           h.MoCode AS orderCode, d.SortSeq AS sequence, d.Define28 AS storedPart, ${includeQuality ? 'd.Define29' : 'NULL'} AS value
    FROM Matches m
    JOIN dbo.mom_orderdetail d ${hint} ON d.MoDId = m.MoDId
    LEFT JOIN dbo.mom_order h ${hint} ON h.MoId = d.MoId
    ORDER BY d.MoDId`;
}

function queryKfu(lock, checkOnly = false) {
  const hint = lock ? 'WITH (UPDLOCK, HOLDLOCK)' : '';
  // For a validated, nonempty SC, equality matches Qinzhe's ISNULL comparison.
  // Let SQL Server apply its own collation, including trailing space semantics.
  return `
    SELECT CONVERT(varchar(40), k.ID) AS interfaceId,
           k.[账套号] AS account, k.U8ID AS rawHeaderId, k.U8AUTOID AS rawDetailId,
           CASE WHEN k.[零件编号] = @part THEN 1 ELSE 0 END AS matchesPart,
           CASE WHEN k.[账套号] = N'333' THEN 1 ELSE 0 END AS isTargetAccount,
           CONVERT(varchar(24), TRY_CONVERT(bigint, k.U8AUTOID)) AS detailId,
           CONVERT(varchar(24), TRY_CONVERT(bigint, k.U8ID)) AS headerId,
           k.[BOM编号] AS orderCode, k.[零件编号] AS storedPart, k.[质量编号] AS value
           ${checkOnly ? '' : ', k.[是否入库] AS receiptFlag, k.[批号] AS receiptLot'}
    FROM dbo.momorderdetail k ${hint}
    WHERE k.[零件编号] = @part
      ${checkOnly ? '' : "OR (k.[账套号] = N'333' AND TRY_CONVERT(bigint, k.U8AUTOID) = @detail)"}
    ORDER BY k.[账套号], k.ID`;
}

function kfuMatches(records) {
  const rows = records.filter(r=>r.matchesPart===1).map(r=>({
    account:r.account, interfaceId:r.interfaceId, storedPart:r.storedPart, orderCode:r.orderCode,
    headerId:r.rawHeaderId, detailId:r.rawDetailId, value:r.value,
  }));
  return {status:rows.length>1 ? 'multiple' : rows.length ? 'unique' : 'missing',rows};
}

export async function readKfuCheck(scope,sql,part) {
  const {recordset} = await partRequest(scope,sql,part).query(queryKfu(false,true));
  return kfuMatches(recordset);
}

export function kfuConflict(check) {
  if (!check || check.status==='unique') return;
  const message = check.status==='multiple'
    ? `KFU 跨账套查询同一零件编号命中 ${check.rows.length} 行。勤哲仅按零件编号取质量编号，请核对明细后重新预览。`
    : check.status==='missing' ? 'KFU 跨账套未找到本件的生产订单，无法核对勤哲取数来源。'
      : 'KFU 跨账套查询未完成，请重新查询。';
  return Object.assign(new RequestError(409,message),{kfuCheck:check});
}

function partRequest(scope, sql, part) {
  if (typeof part !== 'string' || !/^SC[0-9]+$/.test(part) || part.length > 128) {
    throw new Error('请输入完整的 SC 零件编号。');
  }
  return scope.request().input('part', sql.NVarChar(128), part);
}

function sourceKey(r) {
  return `${account}/${r.headerId}/${r.detailId}`;
}

async function readSalesReference(pool, sql, row) {
  if (!row || !/^[1-9][0-9]*$/.test(row.headerId) || !/^[1-9][0-9]*$/.test(row.detailId) ||
      row.sourceKey !== sourceKey(row) || row.id !== 'u8/'+row.sourceKey) {
    return {status:'unavailable', reason:'缺少已核对的用友生产明细。'};
  }
  let records;
  try {
    const result = await pool.request().input('header',sql.BigInt,row.headerId).input('detail',sql.BigInt,row.detailId).query(`
      SELECT h.MoCode AS orderCode, d.SortSeq AS sequence, d.Define28 AS storedPart,
             d.OrderType AS orderType, CONVERT(varchar(24),d.OrderDId) AS referenceId, d.OrderCode AS recordedOrder,
             CONVERT(varchar(24),s.iSOsID) AS salesDetailId, s.cSOCode AS salesOrder, s.iRowNo AS salesLineNo,
             s.cInvCode AS inventoryCode, s.cDefine29 AS quality
      FROM dbo.mom_orderdetail d JOIN dbo.mom_order h ON h.MoId=d.MoId
      LEFT JOIN dbo.SO_SODetails s ON d.OrderType=1 AND d.OrderDId>0 AND s.iSOsID=d.OrderDId
      WHERE d.MoId=@header AND d.MoDId=@detail`);
    records = result.recordset;
  } catch {
    return {status:'unavailable', reason:'当前无法读取用友销售来源明细。'};
  }
  if (!records.length) return {status:'unavailable', reason:'原生产订单明细已无法定位。'};
  if (records.length!==1) return {status:'ambiguous', reason:'该生产来源内码未唯一对应一条销售明细。'};
  const r=records[0];
  if (JSON.stringify([r.orderCode,r.sequence,r.storedPart])!==row.fingerprint) {
    return {status:'ambiguous', reason:'读取销售来源时，生产订单号、行号或零件编号已变化。'};
  }
  if (Number(r.orderType)!==1 || !/^[1-9][0-9]*$/.test(r.referenceId)) {
    return {status:'unlinked', reason:'生产明细没有销售订单类型的有效来源行引用。'};
  }
  if (!r.salesDetailId) return {status:'unlinked', reason:'生产明细引用的销售行内码未命中。'};
  if (r.salesDetailId!==r.referenceId || !r.salesOrder?.trim() || (r.recordedOrder?.trim() && r.recordedOrder!==r.salesOrder)) {
    return {status:'ambiguous', reason:'生产明细的来源引用或销售订单号与销售明细不一致。'};
  }
  return {status:'linked',salesOrder:r.salesOrder,salesDetailId:r.salesDetailId,salesLineNo:r.salesLineNo,
    inventoryCode:r.inventoryCode,quality:r.quality};
}

export async function inspectU8(scope, sql, part, lock = false, includeQuality = true) {
  const { recordset } = await partRequest(scope, sql, part).query(queryU8(lock,includeQuality));
  const issues = [];
  if (recordset.length !== 1) issues.push(`用友生产明细命中 ${recordset.length} 行，需要唯一明细。`);
  const rows = recordset.map(r => {
    const generated = r.orderCode?.startsWith('SC') && Number(r.sequence) > 0 ? r.orderCode + r.sequence : null;
    if (!r.orderCode || (r.storedPart && r.storedPart !== part) || (generated && generated !== part) ||
        (r.storedPart !== part && generated !== part)) {
      issues.push('用友单号、行号或零件编号不一致。');
    }
    return { id: `u8/${sourceKey(r)}`, sourceKey: sourceKey(r), fingerprint: JSON.stringify([r.orderCode, r.sequence, r.storedPart]),
      label: `用友生产订单 ${r.orderCode} 第 ${r.sequence} 行`,
      headerId: r.headerId, detailId: r.detailId, orderCode: r.orderCode, value: r.value };
  });
  return { rows, issues };
}

export async function inspectKfu(scope, sql, part, u8, lock = false) {
  const anchor = u8.issues.length ? undefined : u8.rows[0];
  const { recordset:records } = await partRequest(scope, sql, part).input('detail', sql.BigInt, anchor?.detailId ?? null).query(queryKfu(lock));
  const kfuCheck = kfuMatches(records);
  const conflict = kfuConflict(kfuCheck);
  const issues = conflict ? [conflict.message] : [];
  if (!anchor) return { rows: [], kfuCheck, issues: [...issues,'KFU 缺少可唯一核对的用友生产明细。', ...u8.issues] };
  // A 333 row with the right U8 key but a different SC remains an ownership
  // conflict. Other accounts are evidence only and can never become targets.
  const recordset = records.filter(r=>r.isTargetAccount===1);
  if (recordset.length !== 1) issues.push(`KFU 账套 333 的候选生产明细为 ${recordset.length} 行，需要唯一接口记录。`);
  const rows = recordset.map(r => {
    const sameOrderLine = r.detailId === anchor.detailId && r.headerId === anchor.headerId && r.orderCode === anchor.orderCode && r.storedPart === part;
    if (!sameOrderLine) {
      issues.push('KFU 零件编号、生产单号、父单内码或明细内码与用友不一致。');
    }
    const row = { id: `kfu/${r.interfaceId}/${sourceKey(r)}`, sourceKey: sourceKey(r),
      fingerprint: JSON.stringify([r.orderCode, r.storedPart, anchor.fingerprint, r.receiptFlag, r.receiptLot]),
      label: `KFU 生产订单 ${r.orderCode} 接口行 ${r.interfaceId}`,
      interfaceId: r.interfaceId, headerId: r.headerId, detailId: r.detailId, orderCode: r.orderCode, value: r.value };
    if (recordset.length === 1 && sameOrderLine && r.receiptFlag === '是' && typeof r.receiptLot === 'string' &&
        r.receiptLot.trim() && r.receiptLot === r.value) {
      row.note = 'KFU 此行标记已入库，接口批号与当前质量编号相同。本次调整只写质量编号，交付时请核对入库批号。';
    }
    return row;
  });
  return { rows, issues, kfuCheck };
}

export async function transaction(pool, sql, run) {
  const tx = new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const result = await run(tx);
    await tx.commit();
    return result;
  } catch (error) {
    try { await tx.rollback(); } catch { /* SQL Server may already have rolled back. */ }
    throw error;
  }
}

// The other two local commits must not use a check made before a user
// confirmation or a certificate scan. Hold the SC range through one commit.
export function guardKfuSource(kfuPool, sql, apply) {
  return (part,target,expected,source) => transaction(kfuPool,sql,async tx=>{
    const {recordset} = await partRequest(tx,sql,part).query(queryKfu(false,true));
    const check = kfuMatches(recordset);
    const conflict = kfuConflict(check);
    if (conflict) throw conflict;
    const [match] = recordset;
    if (match.isTargetAccount!==1 || match.storedPart!==part ||
        (source && (match.interfaceId!==source.interfaceId || sourceKey(match)!==source.sourceKey ||
          match.orderCode!==source.orderCode))) {
      throw new RequestError(409,'KFU 取数来源已变化，请重新查询和预览。');
    }
    return apply(part,target,expected);
  });
}

const updates = {
  u8: `UPDATE dbo.mom_orderdetail SET Define29 = @target
       WHERE MoDId = @detail AND MoId = @header
         AND ((Define29 IS NULL AND @old IS NULL) OR CONVERT(varbinary(max), CONVERT(nvarchar(max), Define29)) = CONVERT(varbinary(max), @old))`,
  kfu: `UPDATE dbo.momorderdetail SET [质量编号] = @target
        WHERE ID = @interfaceId AND [账套号] = N'333' AND [零件编号] = @part
          AND TRY_CONVERT(bigint, U8AUTOID) = @detail AND TRY_CONVERT(bigint, U8ID) = @header
          AND (([质量编号] IS NULL AND @old IS NULL) OR CONVERT(varbinary(max), CONVERT(nvarchar(max), [质量编号])) = CONVERT(varbinary(max), @old))`,
};

const qualityColumns = {
  u8: ['dbo.mom_orderdetail', 'Define29', '用友生产订单'],
  kfu: ['dbo.momorderdetail', '质量编号', 'KFU 生产订单'],
  middle: ['dbo.生产订单中间表新_明细', '质量编号', '勤哲生产订单中间表新'],
};

export async function validateColumn(name, scope, sql, target) {
  if (typeof target !== 'string' || !target.trim()) return ['请填写新质量编号。'];
  const [table, column, label] = qualityColumns[name];
  const metadata = await scope.request()
    .input('table', sql.NVarChar(128), table).input('column', sql.NVarChar(128), column).query(`
      SELECT TYPE_NAME(c.system_type_id) AS typeName, c.max_length AS capacity, c.collation_name AS collation
      FROM sys.columns c WHERE c.object_id = OBJECT_ID(@table, N'U') AND c.name = @column`);
  const field = metadata.recordset[0];
  if (!field || !['varchar', 'nvarchar', 'char', 'nchar'].includes(field.typeName) ||
      !/^[A-Za-z0-9_]+$/.test(field.collation ?? '')) {
    return [label + '质量字段的字符类型或排序规则无法核实。'];
  }
  // Test the target using SQL Server's column code page, including UTF-8 varchar collations.
  const family = field.typeName.startsWith('n') ? 'nvarchar' : 'varchar';
  const encoded = `CONVERT(${family}(max), @target COLLATE ${field.collation}) COLLATE ${field.collation}`;
  const representation = await scope.request().input('target', sql.NVarChar(sql.MAX), target).query(`
    SELECT DATALENGTH(encoded.value) AS bytes, CONVERT(nvarchar(max), encoded.value) AS roundTrip
    FROM (VALUES (${encoded})) AS encoded(value)`);
  const { bytes, roundTrip } = representation.recordset[0];
  if (field.capacity >= 0 && Number(bytes) > field.capacity) return [label + '质量字段长度不足。'];
  if (roundTrip !== target) return [label + '质量字段的字符集不能原样保存该编号。'];
  if (['char', 'nchar'].includes(field.typeName) && Number(bytes) !== field.capacity) {
    return [label + '质量字段为定长，保存后的原值将增加空格。'];
  }
  return [];
}

function onlyRow(snapshot) {
  const conflict = kfuConflict(snapshot.kfuCheck);
  if (conflict) throw conflict;
  if (snapshot.issues?.length) throw new Error(snapshot.issues.join(' '));
  const rows = Array.isArray(snapshot) ? snapshot : snapshot.rows;
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error('调整需要唯一预览行，请重新查询。');
  return rows[0];
}

export async function applyLocked(name, tx, sql, part, target, expected, inspect) {
  if (typeof target !== 'string' || !target.trim()) throw new Error('请填写新质量编号。');
  const baseline = onlyRow(expected);
  const before = await inspect();
  const row = onlyRow(before);
  if (row.id !== baseline.id || row.fingerprint !== baseline.fingerprint) throw new Error('预览后的生产明细范围已改变，请重新核对。');
  if (row.value === target) return before;
  if (row.value !== baseline.value) throw new Error('预览后的质量编号已改变，请重新核对。');
  const issues = await validateColumn(name, tx, sql, target);
  if (issues.length) throw new Error(issues.join(' '));
  const request = partRequest(tx, sql, part)
    .input('target', sql.NVarChar(sql.MAX), target)
    .input('old', sql.NVarChar(sql.MAX), row.value)
    .input('detail', sql.BigInt, row.detailId)
    .input('header', sql.BigInt, row.headerId);
  if (name === 'kfu') request.input('interfaceId', sql.BigInt, row.interfaceId);
  const changed = await request.query(updates[name] + '; SELECT @@ROWCOUNT AS changed;');
  if (Number(changed.recordset[0]?.changed) !== 1) throw new Error('生产行原值核对失败，请重新查询。');
  const result = await inspect();
  const confirmed = onlyRow(result);
  if (confirmed.id !== row.id || confirmed.fingerprint !== row.fingerprint || confirmed.value !== target) {
    throw new Error('回读结果与本次目标不一致。');
  }
  return result;
}

export function createUpstreamAdapters({ u8Pool, kfuPool, sql }) {
  return [
    { name: 'u8',
      inspect: part => inspectU8(u8Pool, sql, part),
      readSalesReference: row => readSalesReference(u8Pool,sql,row),
      validateTarget: (_part, target) => validateColumn('u8', u8Pool, sql, target),
      apply: guardKfuSource(kfuPool,sql,(part, target, expected) => transaction(u8Pool, sql, tx =>
        applyLocked('u8', tx, sql, part, target, expected, () => inspectU8(tx, sql, part, true)))) },
    { name: 'kfu',
      inspect: async part => inspectKfu(kfuPool, sql, part, await inspectU8(u8Pool, sql, part)),
      validateTarget: (_part, target) => validateColumn('kfu', kfuPool, sql, target),
      apply: (part, target, expected) => transaction(u8Pool, sql, async referenceTx => {
        // Keep the U8 identity stable while the KFU transaction holds and verifies its own row.
        const anchor = await inspectU8(referenceTx, sql, part);
        return transaction(kfuPool, sql, tx =>
          applyLocked('kfu', tx, sql, part, target, expected, () => inspectKfu(tx, sql, part, anchor, true)));
      }) },
  ];
}
