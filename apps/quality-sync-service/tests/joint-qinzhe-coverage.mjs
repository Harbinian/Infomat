import assert from 'node:assert/strict';

const part = 'SC90000000012';
const sibling = 'SC90000000013';
const trace = '产品制造大纲流转卡临时追溯标识_主表';
const combined = '零部件号加质量编号';
const local = { 零件编号: 's.part' };
const both = { ...local, U8零件编号: 's.part' };
const operation = { ...both, 工序工时明细主键: 's.op' };
const lower = { ...local, u8零件编号: 's.part' };
const outsourced = { ...lower, 工序工时明细主键: 's.op' };
const addition = { 增补工序零件编号: 's.part', 增补工序u8零件编号: 's.part', 增补工序工时明细主键: 's.op' };
const rework = { 返工返修零件编号: 's.part', 返工返修工序工时明细主键: 's.op' };

// Explicit business fields and ownership columns, independent of the adapter's destination list.
// An absent seed means the standard joint fixture already provides both order lines.
const examples = [
  {table:'生产订单中间表新_明细', field:'质量编号'},
  {table:'工艺清单汇总_主表', field:'质量编号'},
  {table:'产品制造大纲流转卡_主表', field:'类别质量编号', rt:'10.1', form:'card', seed:{...both, 制造大纲编号:'s.outline'}},
  {table:'已做流程卡质量编号_主表', field:'质量编号', seed:{...local, 制造大纲编号:'s.outline'}},
  {table:trace, field:'零件质量编号', rt:'10.1', form:'card', seed:{...lower, 零部件号:'s.outline', 零部件号加质量编号:"s.outline+N'-OLD'"}},
  {table:'生产工序信息_主表', field:'类别质量编号', rt:'7.1', seed:{...operation, 流水工序号:'15'}},
  {table:'单工序检验_主表', field:'类别质量编号', rt:'20.1', seed:{...operation, 检验日期:"N'2026-01-02'"}},
  {table:'返工返修工序检验_主表', field:'类别质量编号', seed:{...operation, 返工返修流转卡上级零件编号:'s.part'}},
  {table:'返修返工制造大纲流转卡_主表', field:'类别质量编号', rt:'31.1', form:'rework', seed:{...both, ...rework, 制造大纲编号:"s.outline+N'-R'"}},
  {table:'返修返工制造大纲流转卡追溯页_主表', field:'零件质量编号', rt:'31.1', form:'rework', seed:{...lower, ...rework, 零部件号:"s.outline+N'-R'"}},
  {table:'工序主任分配_明细', field:'类别质量编号', seed:operation},
  {table:'多人员多工序分配工序_明细', field:'类别质量编号', rt:'18.1', seed:operation},
  {table:'修改工序班组长分配_主表', field:'类别质量编号', seed:operation},
  {table:'修改工序分配人员_主表', field:'类别质量编号', seed:operation},
  {table:'人员工时信息_主表', field:'质量编号', rt:'23.1', seed:{...operation, 操作工:"N'fixture-worker'", 登录账户:"N'fixture-user'"}},
  {table:'报废工序补工时_明细', field:'质量编号', seed:lower},
  {table:'工序委外申请定价单_明细', field:'质量编号', seed:outsourced},
  {table:'工序委外定价单修改_明细', field:'质量编号', seed:outsourced},
  {table:'外协信息基础表_主表', field:'质量编号', seed:outsourced},
  {table:'制造大纲流转卡临时更改单增补工序_主表', field:'类别质量编号', owner:'增补工序零件编号', seed:addition},
  {table:'交付报表_明细', field:'质量编号', seed:local},
  {table:'报废工序补工时_明细_wi', field:'质量编号', state:0, seed:lower},
  {table:'工序委外申请定价单_明细_wi', field:'质量编号', state:1, seed:outsourced},
  {table:'制造大纲流转卡临时更改单增补工序_主表_wi', field:'类别质量编号', owner:'增补工序零件编号', state:0, seed:addition},
];
const fields = [...examples, {table:trace, field:combined}];
const expectedLabels = fields.map(({table,field}) => table+'.'+field).sort();

async function seedRows(db) {
  const inserts = [];
  for (const [index, entry] of examples.entries()) {
    if (!entry.seed) continue;
    const rt = entry.rt ?? 'test-'+index;
    const rc = `N'coverage-${entry.form ?? index}-'+s.side`;
    const attrs = {ExcelServerRTID:`N'${rt}'`, ExcelServerRCID:rc, ExcelServerRN:'1', [entry.field]:"N'OLD'", ...entry.seed};
    if (entry.state !== undefined) {
      const task = 700+index;
      const wi = `N'wi-${index}-'+s.side`;
      attrs.ExcelServerWIID = wi;
      inserts.push(`INSERT dbo.ES_WfTask(TId,RtId) VALUES (${task},N'${rt}');
        INSERT dbo.ES_WorkItem(WiId,RcId,TId,State) SELECT ${wi},${rc},${task},${entry.state} FROM @s s;`);
    }
    inserts.push(`INSERT dbo.[${entry.table}](${Object.keys(attrs).map(k=>'['+k+']').join(',')})
      SELECT ${Object.values(attrs).join(',')} FROM @s s;`);
  }
  await db.request().query(`
    IF DB_NAME() <> N'QualitySyncTest_JointQinzhe' THROW 51000,'Wrong test database',1;
    DECLARE @s TABLE(part nvarchar(100),side nvarchar(1),op nvarchar(50),outline nvarchar(50));
    INSERT @s VALUES (N'SC90000000012','T','coverage-op-T','DRAW-T'),(N'SC90000000013','S','coverage-op-S','DRAW-S');
    ${inserts.join('\n')}`);
}

async function checkStoredFields(db, sql, targetValue) {
  const selects = fields.map(({table, field, owner = '零件编号'}) => `
    SELECT N'${table}.${field}' AS label,[${owner}] AS part,[${field}] AS stored
    FROM dbo.[${table}] WHERE [${owner}] IN (@part,@sibling)`);
  const {recordset} = await db.request().input('part',sql.NVarChar(100),part).input('sibling',sql.NVarChar(100),sibling)
    .query(selects.join(' UNION ALL '));
  for (const [owner, quality, outline] of [[part,targetValue,'DRAW-T'],[sibling,'OLD','DRAW-S']]) {
    const owned = recordset.filter(row=>row.part===owner);
    assert.deepEqual(owned.map(row=>row.label).sort(),expectedLabels,owner+' 数据库字段');
    for (const row of owned) {
      const value = row.label===trace+'.'+combined ? outline+'-'+quality : quality;
      assert.equal(row.stored,value,owner+' '+row.label);
    }
  }
}

function checkReportedFields(rows, quality) {
  assert.deepEqual(rows.map(row=>row.label).sort(),expectedLabels);
  for (const row of rows) {
    assert.equal(row.value,quality,row.label);
    if (row.label===trace+'.'+combined) assert.equal(row.storedValue,'DRAW-T-'+quality);
  }
}

export async function checkQinzheCoverage({qinzhe,sql,post,preview,execute}) {
  const target = 'WIDE-NEW';
  await seedRows(qinzhe);
  await checkStoredFields(qinzhe,sql,'OLD');
  const lookup = await post('/api/lookup',{part});
  assert.ok(lookup.domains.every(d=>d.issues.length===0),JSON.stringify(lookup.domains.map(d=>d.issues)));
  checkReportedFields(lookup.domains.find(d=>d.name==='qinzhe').rows,'OLD');
  const plan = await preview(target);
  checkReportedFields(plan.domains.find(d=>d.name==='qinzhe').rows,'OLD');
  await checkStoredFields(qinzhe,sql,'OLD');
  const done = await execute(plan.id);
  assert.equal(done.status,'complete',JSON.stringify(done.domains.map(d=>d.error)));
  assert.ok(done.domains.every(d=>d.status==='complete' && d.after.length && d.after.every(row=>row.value===target)));
  checkReportedFields(done.domains.find(d=>d.name==='qinzhe').after,target);
  await checkStoredFields(qinzhe,sql,target);
}
