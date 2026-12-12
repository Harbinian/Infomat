import assert from 'node:assert/strict';
import { readTraceFields } from '../trace-fields.mjs';

const trace = 'dbo.[产品制造大纲流转卡临时追溯标识_主表]';
const card = 'dbo.[产品制造大纲流转卡_主表]';
const part = 'SC95000000012';
const sibling = 'SC95000000013';

export async function checkTraceFields(pool, sql) {
  assert.equal((await pool.request().query('SELECT DB_NAME() AS db')).recordset[0].db, 'QualitySyncTest_Qinzhe');
  const query = text => pool.request().input('part', sql.NVarChar(100), part)
    .input('sibling', sql.NVarChar(100), sibling).query(text);
  await query(`ALTER TABLE ${trace} ADD [现场]]备注] nvarchar(max), [测量值] decimal(30,10),
    [复核标记] bit, [记录时间] datetimeoffset(7), [空白栏] nvarchar(20), [附件] varbinary(max);`);
  await query(`
    INSERT ${card} (ExcelServerRTID, ExcelServerRCID, ExcelServerRN, [零件编号], [U8零件编号], [制造大纲编号], [类别质量编号], [归档], [归档日期])
    VALUES ('10.1','trace-current',1,NULL,@part,'trace-outline-1','QC',NULL,NULL),
      ('10.1','trace-archive',1,@part,NULL,'trace-outline-2','QA','archived','2026-01-01'),
      ('10.1','trace-sibling',1,@sibling,NULL,'trace-outline-3','QC',NULL,NULL);
    INSERT ${trace} (ExcelServerRTID, ExcelServerRCID, ExcelServerRN, [零件编号], [U8零件编号], [零件质量编号],
      [产品合格证数量],[现场]]备注],[测量值],[复核标记],[记录时间],[空白栏],[附件])
    VALUES ('10.1','trace-current',1,@part,NULL,'QC',0,N'  实测值  ',12345678901234567890.0123456789,0,
        '2026-12-11T13:14:15.1234567+08:00',N' '+NCHAR(9)+NCHAR(10)+N'　',0xFFD8FF),
      ('10.1','trace-current',2,NULL,@part,'QC',2,N'第二行',NULL,1,NULL,N'',0x),
      ('10.1','trace-archive',1,@part,NULL,'QA',NULL,NULL,NULL,NULL,NULL,NULL,NULL),
      ('10.1','trace-sibling',1,@sibling,NULL,'SIBLING-VALUE',1,NULL,NULL,NULL,NULL,NULL,NULL);`);
  const result = await readTraceFields(pool, sql, part);
  assert.equal(result.part, part);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.cards.map(row => [row.template, row.instance, row.row, row.archiveState]).sort(), [
    ['10.1','trace-archive','1','archived'], ['10.1','trace-current','1','active'], ['10.1','trace-current','2','active'],
  ]);
  const fieldValues = row => new Map(row.fields.map(field => [field.name, field.value]));
  const first = fieldValues(result.cards.find(row => row.instance === 'trace-current' && row.row === '1'));
  const second = fieldValues(result.cards.find(row => row.row === '2'));
  assert.equal(first.get('零件编号'), part);
  assert.equal(first.get('现场]备注'), '  实测值  ');
  assert.equal(first.get('测量值'), '12345678901234567890.0123456789');
  assert.equal(first.get('产品合格证数量'), '0');
  assert.equal(first.get('复核标记'), '0');
  assert.match(first.get('记录时间'), /^2026-12-11[T ]13:14:15\.1234567\s*\+08:00$/);
  assert.match(first.get('附件'), /3\s*字节/);
  assert.equal(second.get('现场]备注'), '第二行');
  assert.equal(second.get('复核标记'), '1');
  for (const key of ['附件','测量值','记录时间','空白栏']) assert.equal(second.has(key), false, key);
  assert.equal(first.has('空白栏'), false);
  for (const row of result.cards) {
    assert.ok(row.fields.every(field => typeof field.value === 'string' && !/^ExcelServer/i.test(field.name)));
  }
  assert.deepEqual(await readTraceFields(pool, sql, 'SC95000000014'), {part:'SC95000000014', cards:[], issues:[]});

  // Use one connection so SQL Server checks metadata and rows as the restricted reader.
  const tx = pool.transaction();
  await tx.begin();
  try {
    await tx.request().query(`CREATE USER trace_field_test_reader WITHOUT LOGIN;
      GRANT SELECT ON ${card} TO trace_field_test_reader;
      GRANT SELECT ON ${trace} TO trace_field_test_reader;
      DENY SELECT ON ${trace} ([现场]]备注]) TO trace_field_test_reader;`);
    await tx.request().batch("EXECUTE AS USER='trace_field_test_reader'");
    try {
      assert.equal((await tx.request().query('SELECT USER_NAME() AS actor')).recordset[0].actor, 'trace_field_test_reader');
      const limited = await readTraceFields(tx, sql, part);
      assert.equal(limited.cards.length, result.cards.length);
      assert.ok(limited.issues.length > 0);
      assert.ok(limited.cards.some(row => fieldValues(row).get('复核标记') === '0'));
      assert.ok(limited.cards.every(row => !fieldValues(row).has('现场]备注')));
      assert.doesNotMatch(JSON.stringify(limited), /实测值|第二行/);
    } finally { await tx.request().batch('REVERT'); }
  } finally { await tx.rollback(); }

  await query(`
    INSERT ${card} (ExcelServerRTID, ExcelServerRCID, ExcelServerRN, [零件编号], [制造大纲编号], [类别质量编号])
    VALUES ('10.1','trace-shared',1,@part,'trace-shared-A','QC'), ('10.1','trace-shared',2,@sibling,'trace-shared-B','QC');
    INSERT ${trace} (ExcelServerRTID,ExcelServerRCID,ExcelServerRN,[零件编号],[U8零件编号],[现场]]备注])
    VALUES ('10.1','trace-current',3,NULL,NULL,'WITHHELD-EMPTY-OWNER'),
      ('10.1','trace-current',4,@sibling,@part,'WITHHELD-CONFLICTING-OWNER'),
      ('10.1','trace-shared',1,@part,NULL,'WITHHELD-SHARED-HEADER'),
      ('99.1','trace-current',1,@part,NULL,'WITHHELD-OTHER-TEMPLATE'),
      ('10.1','trace-missing',1,@part,NULL,'WITHHELD-NO-HEADER'),
      ('10.1','trace-current',5,@part,NULL,'WITHHELD-DUPLICATE-A'),
      ('10.1','trace-current',5,@part,NULL,'WITHHELD-DUPLICATE-B');`);
  const checked = await readTraceFields(pool, sql, part);
  assert.deepEqual(checked.cards, result.cards);
  assert.ok(checked.issues.length > 0);
  assert.doesNotMatch(JSON.stringify(checked), /WITHHELD-|SIBLING-VALUE/);
}
