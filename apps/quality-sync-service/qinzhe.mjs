import { createHash } from 'node:crypto';

const local = '零件编号';
const u8 = 'U8零件编号';
const operation = '工序工时明细主键';
const quality = '质量编号';
const category = '类别质量编号';
const order = '生产订单中间表新_明细';
const processList = '工艺清单汇总_主表';
const operations = '生产工序信息_主表';
const traveler = '产品制造大纲流转卡_主表';
const trace = '产品制造大纲流转卡临时追溯标识_主表';
const reworkTraveler = '返修返工制造大纲流转卡_主表';
const reworkTrace = '返修返工制造大纲流转卡追溯页_主表';
const composite = '零部件号加质量编号';
const idFields = ['ExcelServerRTID', 'ExcelServerRCID', 'ExcelServerRN'];
const spec = (table, field, owners, other = {}) => ({ table, field, owners, ...other });
const both = [local, u8];
const lowerU8 = [local, 'u8零件编号'];
const extOp = { op: operation };

// Only maintained physical fields with part identity are writable. Views, workflow
// copies, query output, archive/print snapshots and correction history are not destinations.
const sources = [
  spec(order, quality, [local], { drawing: '零件图号', production: '生产编号', upstream: true }),
  spec(processList, quality, [...both, '任务零件编号'], { drawing: '零组件图号', production: '生产编号' }),
  spec(traveler, category, both, { outline: '制造大纲编号' }),
  spec('已做流程卡质量编号_主表', quality, [local], { outline: '制造大纲编号' }),
  spec(trace, '零件质量编号', lowerU8, { cardHeader: traveler }),
  spec(operations, category, both, { op: operation, related: ['返工返修零件编号'] }),
  spec('单工序检验_主表', category, both, extOp),
  spec('返工返修工序检验_主表', category, both, { op: operation, related: ['返工返修流转卡上级零件编号'] }),
  spec('返修返工制造大纲流转卡_主表', category, both, {
    related: ['返工返修零件编号'],
    parentOp: '返工返修工序工时明细主键',
    outline: '制造大纲编号',
  }),
  spec(reworkTrace, '零件质量编号', lowerU8, {
    cardHeader: reworkTraveler,
    related: ['返工返修零件编号'],
    parentOp: '返工返修工序工时明细主键',
  }),
  spec('工序主任分配_明细', category, both, extOp),
  spec('多人员多工序分配工序_明细', category, both, extOp),
  spec('修改工序班组长分配_主表', category, both, extOp),
  spec('修改工序分配人员_主表', category, both, extOp),
  spec('人员工时信息_主表', quality, both, extOp),
  spec('报废工序补工时_明细', quality, lowerU8),
  spec('工序委外申请定价单_明细', quality, lowerU8, extOp),
  spec('工序委外定价单修改_明细', quality, lowerU8, extOp),
  spec('外协信息基础表_主表', quality, lowerU8, extOp),
  spec('制造大纲流转卡临时更改单增补工序_主表', category, ['增补工序零件编号', '增补工序u8零件编号'], {
    op: '增补工序工时明细主键',
  }),
  spec('交付报表_明细', quality, [local]),
  spec('报废工序补工时_明细_wi', quality, lowerU8, { work: true }),
  spec('工序委外申请定价单_明细_wi', quality, lowerU8, { work: true, op: operation }),
  spec('制造大纲流转卡临时更改单增补工序_主表_wi', category, ['增补工序零件编号', '增补工序u8零件编号'], {
    work: true,
    op: '增补工序工时明细主键',
  }),
];

const measurements = ['CMM_Req_01', 'CMM_Req_03', '质量批量生成产品数字化测量申请_明细'].flatMap(table => [
  table,
  table + '_wi',
]);

// The platform catalog describes the same maintained fields as the read adapter.
export function listQinzheQualityFields() {
  const traceSource = sources.find(source => source.table === trace);
  return structuredClone([...sources, { ...traceSource, field: composite }]);
}
const materials = [
  '产品制造大纲材料页_明细_wi',
  '大纲打印模板材料页_明细',
  '产品制造大纲材料页_明细',
  '产品制造大纲流转卡材料页_明细',
  '返修返工制造大纲流转卡材料页_明细',
  '临时制造大纲材料页_明细',
];
const savedForms = [
  ['按零件编号查询信息_明细', ['零件编号']],
  ['按零件编号查询信息工序信息_明细', ['零件编号'], '工序工时明细主键'],
  ['查询应该发料和入库流程卡_出料明细', ['零件编号']],
  ['查询应该发料和入库流程卡入库_明细', ['零件编号']],
  ['车间工序工时统计_明细', ['零件编号'], '工序工时明细主键'],
  ['车间工序工时统计按零件统计_明细', ['零件编号'], '工序工时明细主键'],
  ['大纲打印模板_主表', ['零件编号', 'U8零件编号']],
  ['大纲打印模板临时追溯标识_主表', ['零件编号', 'u8零件编号']],
  ['固化工序工时查询_明细', ['零件编号']],
  ['人员工时信息_主表_2507041619', ['零件编号', 'U8零件编号'], '工序工时明细主键'],
  ['人员工时信息_主表_2507081645', ['零件编号', 'U8零件编号'], '工序工时明细主键'],
  ['人员工时信息_主表_copy1202508211427', ['零件编号', 'U8零件编号'], '工序工时明细主键'],
  ['人员工时信息_主表_copy1202510161436', ['零件编号', 'U8零件编号'], '工序工时明细主键'],
  ['生产工序信息_主表_copy1202508211412', ['零件编号', 'U8零件编号', '返工返修零件编号'], '工序工时明细主键'],
  ['生产工序信息_主表_copy1202510161434', ['零件编号', 'U8零件编号', '返工返修零件编号'], '工序工时明细主键'],
  ['所有工时统计查询_工时明细', ['零件编号', 'u8零件编号'], '工序工时明细主键'],
  ['所有工时统计查询零件编号_明细', ['U8零件编号']],
  ['修改流转卡质量编号_主表', ['零件编号', '原零件编号']],
  ['已分配工人工序查询_明细', ['零件编号']],
  ['制造大纲流转卡归档_主表', ['零件编号', 'u8零件编号']],
];
const quote = name => '[' + name.replaceAll(']', ']]') + ']';
const dbo = table => 'dbo.' + quote(table);
const digest = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const nonblank = value => value != null && String(value).trim() !== '';
const col = (name, alias = 'r') => alias + '.' + quote(name);
const hints = writing => (writing ? ' WITH (UPDLOCK,HOLDLOCK)' : '');

function scanSql(writing) {
  const lock = hints(writing);
  // Repeated references use local table variables so checking an operation-only
  // detail does not require rescanning the full production-operation table.
  const workflowJoin =
    ' LEFT JOIN dbo.ES_WorkItem w' +
    lock +
    ' ON w.WiId=r.ExcelServerWIID LEFT JOIN dbo.ES_WfTask task' +
    lock +
    ' ON task.TId=w.TId ';
  const workflowState = 'CASE WHEN w.RcId=r.ExcelServerRCID AND task.RtId=r.ExcelServerRTID THEN w.State END';
  const setup = `
    SET NOCOUNT ON;
    DECLARE @ops TABLE (op nvarchar(450) PRIMARY KEY);
    INSERT @ops SELECT DISTINCT [工序工时明细主键] FROM ${dbo(operations)}${lock}
      WHERE ([零件编号]=@part OR [U8零件编号]=@part) AND NULLIF([工序工时明细主键],N'') IS NOT NULL;
    DECLARE @forms TABLE (templateId nvarchar(255),recordId nvarchar(255));
    DECLARE @drawings TABLE (drawing nvarchar(255),production nvarchar(255));
    INSERT @drawings SELECT [零件图号],[生产编号] FROM ${dbo(order)}${lock} WHERE [零件编号]=@part
      UNION SELECT [零组件图号],[生产编号] FROM ${dbo(processList)}${lock}
      WHERE [零件编号]=@part OR [U8零件编号]=@part OR [任务零件编号]=@part;
  `;
  const archiveFlag =
    "CASE WHEN NULLIF(LTRIM(RTRIM(r.[归档])),N'') IS NULL AND r.[归档日期] IS NULL THEN 0 WHEN NULLIF(LTRIM(RTRIM(r.[归档])),N'') IS NOT NULL AND r.[归档日期] IS NOT NULL THEN 1 ELSE -1 END";
  const physical = sources.map((s, index) => {
    const criteria = s.owners.map(name => col(name) + '=@part');
    for (const field of s.related ?? []) criteria.push(col(field) + '=@part');
    if (s.op || s.parentOp) criteria.push(col(s.op ?? s.parentOp) + ' IN (SELECT op FROM @ops)');
    if (s.cardHeader) {
      // Read unassigned quality-bearing pages for review only within this card type and instance.
      const missingParts = s.owners.map(name => `NULLIF(${col(name)},N'') IS NULL`);
      const evidence = [`NULLIF(${col(s.field)},N'') IS NOT NULL`];
      if (s.table === trace) evidence.push(`NULLIF(${col(composite)},N'') IS NOT NULL`,
        "NULLIF(r.[零部件号加质量编号二维码],N'') IS NOT NULL", 'r.[产品合格证数量]>0');
      criteria.push(`(${missingParts.join(' AND ')} AND (${evidence.join(' OR ')}) AND EXISTS (
        SELECT 1 FROM ${dbo(s.cardHeader)} h${lock}
        WHERE h.ExcelServerRTID=r.ExcelServerRTID AND h.ExcelServerRCID=r.ExcelServerRCID
          AND (h.[零件编号]=@part OR h.[U8零件编号]=@part)))`);
    }
    const attributes = {
      rt: idFields[0],
      rc: idFields[1],
      rn: idFields[2],
      value: s.field,
      owner0: s.owners[0],
      owner1: s.owners[1],
      owner2: s.owners[2],
      wi: s.work && 'ExcelServerWIID',
      op: s.op,
      parentOp: s.parentOp,
      related: s.related?.[0],
      outline: s.outline,
      header: s.upstream && 'u8id',
      detail: s.upstream && 'u8autoid',
      component: [trace, reworkTrace].includes(s.table) && '零部件号',
      combined: s.table === trace && composite,
    };
    const projection = Object.entries(attributes).map(
      ([alias, name]) =>
        (name ? 'CONVERT(nvarchar(max),' + col(name) + ')' : 'CAST(NULL AS nvarchar(max))') +
        ' AS ' +
        quote(alias)
    );
    const isCard = s.table === traveler || s.table === reworkTraveler;
    const archiveState = isCard ? archiveFlag : 'NULL';
    const pictureCount = (field, id) =>
      s.table === trace
        ? '(SELECT COUNT_BIG(*) FROM dbo.ES_CasePic p' +
          lock +
          ' WHERE p.RcId=r.ExcelServerRCID AND p.RtfId=' +
          id +
          ' AND p.PicNo=' +
          col(field) +
          ')'
        : '0';
    const certificatePictures =
      s.table === trace
        ? "CASE WHEN NULLIF(r.[零部件号加质量编号二维码],N'') IS NOT NULL THEN r.[二维码] END AS ordinaryRef,r.[零部件号加质量编号二维码] AS certificateRef,r.[产品合格证数量] AS certificateQuantity"
        : 'NULL AS ordinaryRef,NULL AS certificateRef,NULL AS certificateQuantity';
    const hasCertificate =
      s.table === trace ? "CASE WHEN NULLIF(r.[零部件号加质量编号二维码],N'') IS NULL THEN 0 ELSE 1 END" : '0';
    return (
      'SELECT ' +
      index +
      ' AS source, ' +
      projection.join(', ') +
      ', ' +
      certificatePictures +
      ', ' +
      pictureCount('二维码', 2066) +
      ' AS ordinaryCount, ' +
      pictureCount('零部件号加质量编号二维码', 4066) +
      ' AS certCount, ' +
      hasCertificate +
      ' AS hasCertificate, ' +
      archiveState +
      ' AS archiveState, ' +
      (s.work ? workflowState : 'CAST(NULL AS int)') +
      ' AS workState FROM ' +
      dbo(s.table) +
      ' r' +
      lock +
      (s.work ? workflowJoin : '') +
      ' WHERE ' +
      criteria.join(' OR ')
    );
  });
  const forms = sources
    .filter(s =>
      [
        order,
        processList,
        traveler,
        operations,
        '返修返工制造大纲流转卡_主表',
        '工序委外申请定价单_明细',
      ].includes(s.table)
    )
    .map(
      s =>
        'SELECT [ExcelServerRTID],[ExcelServerRCID] FROM ' +
        dbo(s.table) +
        lock +
        ' WHERE ' +
        s.owners.map(n => quote(n) + '=@part').join(' OR ')
    );
  // The form instance can contain siblings. A shared instance or drawing is
  // evidence for review only and can never become an UPDATE predicate.
  const sameForm =
    'EXISTS (SELECT 1 FROM @forms f WHERE f.templateId=r.ExcelServerRTID AND f.recordId=r.ExcelServerRCID)';
  const candidates = [
    ...savedForms.map(([table, owners, op]) => {
      const predicates = owners.map(name => col(name) + '=@part');
      if (op) predicates.push(col(op) + ' IN (SELECT op FROM @ops)');
      return {
        table,
        where: predicates.join(' OR '),
        keep: true,
        reason: table.includes('打印')
          ? '已保存的打印快照'
          : table.includes('归档')
            ? '流转卡归档记录'
            : /_(?:copy)?[0-9]{10,}$/.test(table)
              ? '历史备份表'
              : table === '修改流转卡质量编号_主表'
                ? '历史更正单据，保留当时原值与新值'
                : '已保存的查询或统计快照',
      };
    }),
    ...materials.map(table => ({
      table,
      where: sameForm + " AND NULLIF(r.[质量编号材料牌号],N'') IS NOT NULL",
      keep: true,
      reason: table.includes('打印') ? '材料页打印快照' : '材料牌号来自大纲材料明细，独立保留原值',
    })),
    ...measurements.map(table => ({
      table,
      where: "EXISTS (SELECT 1 FROM @drawings d WHERE d.drawing=r.[图号] AND d.drawing<>N'')",
      finding: true,
      reason: '仅同图号，未证实属于本件',
    })),
    {
      table: '工序委外定价单打印_明细',
      where:
        "EXISTS (SELECT 1 FROM @drawings d WHERE d.drawing=r.[零件图号] AND d.production=r.[生产编号] AND d.drawing<>N'')",
      keep: true,
      reason: '委外打印快照按生产编号和图号候选命中，保留当时值',
    },
    {
      table: '需要修改质量编号的零件编号',
      where: 'r.[零件编号]=@part',
      reason: '已有待修改清单记录，需核实其状态',
    },
  ];
  const notes = candidates.map(
    ({ table, where, reason, keep, finding }) =>
      "SELECT N'" +
      table +
      "' AS label, N'" +
      reason +
      "' AS reason, " +
      (keep ? '1' : '0') +
      ' AS keepRow, ' +
      (finding ? '1' : '0') +
      ' AS finding, COUNT_BIG(*) AS hits FROM ' +
      dbo(table) +
      ' r' +
      lock +
      ' WHERE (' +
      where +
      ') HAVING COUNT_BIG(*)>0'
  );
  const model = `SELECT ib.StdId AS standard, ib.RtfId AS fieldId, ib.BindRtfId AS boundId,
      p.[No] AS sequence, b.SplitChars AS separator, b.PartNum AS partCount, b.CodeType AS codeType,
      qr.RtId AS template,br.RtId AS boundTemplate,qt.RealName AS fieldTable,qf.RealName AS fieldName,
      bt.RealName AS boundTable,bf.RealName AS boundField
    FROM dbo.ES_RTF_IDBIND ib${lock}
    LEFT JOIN dbo.ES_2dBarcode b${lock} ON b.StdId=ib.StdId
    LEFT JOIN dbo.ES_2dBarcodePart p${lock} ON p.StdId=ib.StdId AND p.PartId=ib.PartId
    LEFT JOIN dbo.ES_Rtfs qr${lock} ON qr.RtfId=ib.RtfId
    LEFT JOIN dbo.ES_DataField qf${lock} ON qf.FldId=qr.FldId LEFT JOIN dbo.ES_DataTable qt${lock} ON qt.DtId=qf.DtId
    LEFT JOIN dbo.ES_Rtfs br${lock} ON br.RtfId=ib.BindRtfId
    LEFT JOIN dbo.ES_DataField bf${lock} ON bf.FldId=br.FldId LEFT JOIN dbo.ES_DataTable bt${lock} ON bt.DtId=bf.DtId
    WHERE ib.RtfId IN (2066,4066)`;
  return (
    setup +
    'INSERT @forms ' +
    forms.join('\nUNION\n') +
    ';\n' +
    physical.join('\nUNION ALL\n') +
    ';\n' +
    notes.join('\nUNION ALL\n') +
    ';\n' +
    model +
    ';'
  );
}

function certificateBindings(rows) {
  // PartId is an internal identifier. The encoded text follows ES_2dBarcodePart.No.
  const specifications = [
    [2066, 89, 1, 1933, trace, local, '二维码', 1],
    [4066, 180, 1, 343, traveler, '制造大纲编号', '零部件号加质量编号二维码', 2],
    [4066, 180, 2, 370, traveler, category, '零部件号加质量编号二维码', 2],
  ];
  return (
    rows.length === specifications.length &&
    specifications.every(([field, standard, seq, bound, table, name, qr, count]) =>
      rows.some(
        m =>
          Number(m.fieldId) === field &&
          Number(m.standard) === standard &&
          Number(m.sequence) === seq &&
          Number(m.partCount) === count &&
          Number(m.codeType) === 1 &&
          Number(m.boundId) === bound &&
          m.template === '10.1' &&
          m.boundTemplate === '10.1' &&
          m.fieldTable === trace &&
          m.fieldName === qr &&
          m.boundTable === table &&
          m.boundField === name &&
          (field === 2066 || m.separator === '    ')
      )
    )
  );
}

function collect(part, result) {
  const issues = new Set();
  const preserved = new Map(),
    findings = [],
    certificates = [];
  const keep = (label, count, reason) => {
    const key = JSON.stringify([label, reason]);
    const entry = preserved.get(key) ?? { label, count: 0, reason };
    entry.count += Number(count);
    preserved.set(key, entry);
  };
  for (const note of result.recordsets[1]) {
    if (note.keepRow) keep(note.label, note.hits, note.reason);
    else if (note.finding) findings.push({ label: note.label, count: Number(note.hits), reason: note.reason });
    else issues.add(note.label + '：' + note.reason);
  }
  const items = [],
    ids = new Set(),
    ops = new Map(),
    cards = new Map();
  const formKey = (name, raw) => JSON.stringify([name, raw.rt, raw.rc]);
  const attachCard = (name, raw) => {
    const key = formKey(name, raw);
    const group = cards.get(key) ?? [];
    group.push(raw);
    cards.set(key, group);
  };
  for (const raw of result.recordsets[0]) {
    const table = sources[raw.source].table;
    if (table === traveler || table === reworkTraveler) attachCard(table, raw);
    if (table === operations && nonblank(raw.op)) {
      ops.set(raw.op, (ops.get(raw.op) ?? 0) + 1);
    }
  }
  for (const raw of result.recordsets[0]) {
    const s = sources[raw.source];
    const issue = msg => issues.add(s.table + '：' + msg);
    let archived = raw.archiveState;
    let header;
    if (s.cardHeader) {
      const group = cards.get(formKey(s.cardHeader, raw)) ?? [];
      const headerOwners = group.length === 1 ? [group[0].owner0, group[0].owner1].filter(nonblank) : [];
      if (!headerOwners.length || headerOwners.some(owner => owner !== part)) {
        issue('追溯页 ' + raw.rc + ' 未唯一对应同一模板、实例及本件的流转卡首页');
        continue;
      }
      header = group[0];
      archived = header.archiveState;
    }
    if (archived === 1) {
      keep(s.table, 1, '流转卡归档及归档日期均已填写，保留本表单原值');
      continue;
    }
    if (archived === -1) {
      issue('流转卡归档及归档日期仅一项有值，无法确认归档状态');
      continue;
    }
    if (s.work && [2, 3].includes(raw.workState)) {
      keep(s.table, 1, '历史工作项已完结，保留当时值');
      continue;
    }
    if (s.work && (!nonblank(raw.wi) || ![0, 1].includes(raw.workState))) {
      issue('无法确认工作项状态或表单实例、模板对应关系');
      continue;
    }
    const owners = s.owners.map((_, index) => raw['owner' + index]).filter(nonblank);
    if (s.cardHeader && !owners.length) {
      issue('在办追溯页 ' + raw.rc + ' 第 ' + raw.rn + ' 行的零件编号和 U8 零件编号均为空，不能确认该行属于本件');
      continue;
    }
    if (owners.some(owner => owner !== part)) {
      issue('零件字段、返工关系或工序键指向其他零件');
      continue;
    }
    if (!owners.includes(part) && !(s.op && ops.get(raw.op) === 1)) {
      issue('仅有上级或间接关联，无法确认该记录属于此件');
      continue;
    }
    if (s.op && (!nonblank(raw.op) || ops.get(raw.op) !== 1)) {
      issue('工序工时明细主键缺失或未能唯一对应本件工序');
      continue;
    }
    if (![raw.rt, raw.rc, raw.rn].every(nonblank)) {
      issue('缺少稳定的模板、实例或行号');
      continue;
    }
    if (s.table === trace && raw.rt === '10.1' && raw.certificateQuantity > 0 && !nonblank(raw.certificateRef)) {
      issue('在办流转卡 ' + raw.rc + ' 的产品合格证数量大于零，但缺少右侧组合码图片引用');
    } else if (raw.hasCertificate) {
      if (raw.rt !== '10.1' || !certificateBindings(result.recordsets[2] ?? [])) {
        issue('活动产品合格证的二维码模板、来源、编码顺序或分隔符不符合已核实模型');
      } else if (
        !nonblank(raw.ordinaryRef) ||
        !nonblank(raw.certificateRef) ||
        raw.ordinaryRef === raw.certificateRef ||
        Number(raw.ordinaryCount) !== 1 ||
        Number(raw.certCount) !== 1 ||
        !nonblank(header?.outline)
      ) {
        issue('活动产品合格证的大纲编号、普通码及组合码未唯一定位到同一实例');
      } else {
        certificates.push({
          id: digest(['certificate', raw.rt, raw.rc, raw.rn]),
          templateId: raw.rt,
          rcId: raw.rc,
          rowNo: String(raw.rn),
          part,
          component: header.outline,
          quality: header.value,
          label: '产品合格证',
          ordinaryFieldId: 2066,
          qualityFieldId: 4066,
          ordinaryPictureId: raw.ordinaryRef,
          qualityPictureId: raw.certificateRef,
        });
      }
    }
    const locator = [raw.rt, raw.rc, String(raw.rn)];
    const id = digest([s.table, s.field, ...locator, raw.wi ?? null]);
    if (ids.has(id)) {
      issue('模板、实例和行号重复');
      continue;
    }
    ids.add(id);
    const fields = s.owners.map((field, index) => [field, raw['owner' + index]]);
    if (s.op) fields.push([s.op, raw.op]);
    if (s.work) fields.push(['ExcelServerWIID', raw.wi]);
    const sourceLocation = {
      instance: raw.rc,
      row: String(raw.rn),
      partFields: s.owners.filter((_, index) => raw['owner' + index] === part),
      ...(s.op && nonblank(raw.op) && { operation: raw.op }),
      ...(s.work && nonblank(raw.wi) && { workItem: raw.wi }),
    };
    const row = { id, label: s.table + '.' + s.field, value: raw.value, sourceLocation };
    if (s.upstream) {
      if (
        !/^\d+$/.test(raw.header ?? '') ||
        !/^\d+$/.test(raw.detail ?? '') ||
        BigInt(raw.header) === 0n ||
        BigInt(raw.detail) === 0n
      ) {
        issue('缺少有效的 U8 订单主键或明细主键');
      } else row.sourceKey = '333/' + BigInt(raw.header) + '/' + BigInt(raw.detail);
    }
    row.fingerprint = digest([
      fields,
      raw.parentOp,
      raw.related,
      raw.outline,
      row.sourceKey ?? null,
      raw.workState,
      raw.component,
      Boolean(raw.hasCertificate),
    ]);
    items.push({ s, row, locator, fields, outline: raw.outline });
    if (nonblank(raw.combined)) {
      const prefix = raw.component + '-';
      if (!nonblank(raw.component) || !nonblank(raw.value) || raw.combined !== prefix + raw.value) {
        issue('组合质量编号与本行零部件号及质量编号不符，不能确定重建方式');
        continue;
      }
      const joinedSpec = { ...s, field: composite };
      const joined = {
        id: digest([s.table, composite, ...locator]),
        label: s.table + '.' + composite,
        value: raw.value,
        storedValue: raw.combined,
        prefix,
        fingerprint: row.fingerprint,
        sourceLocation,
      };
      items.push({ s: joinedSpec, row: joined, locator, fields });
    }
  }
  const anchors = items.filter(item => item.s.upstream);
  if (anchors.length !== 1) issues.add('生产订单中间表新_明细：零件必须唯一对应一条订单明细');
  items.sort((a, b) => a.row.id.localeCompare(b.row.id));
  return {
    items,
    rows: items.map(item => item.row),
    issues: [...issues].sort(),
    findings,
    certificates: certificates.sort((a, b) => a.id.localeCompare(b.id)),
    preserved: [...preserved.values()].sort((a, b) => a.label.localeCompare(b.label)),
  };
}

async function scan(ctx, sql, part, writing) {
  const result = await ctx.request().input('part', sql.NVarChar(sql.MAX), part).query(scanSql(writing));
  return collect(part, result);
}

function verifyPreview(state, expected, target) {
  const rows = Array.isArray(expected) ? expected : expected?.rows;
  if (!Array.isArray(rows) || expected?.issues?.length || state.issues.length) {
    throw new Error(state.issues.join('；') || '勤哲预览存在未处理的问题');
  }
  const before = new Map(rows.map(row => [row.id, row]));
  if (
    before.size !== rows.length ||
    rows.length !== state.rows.length ||
    state.rows.some(row => before.get(row.id)?.fingerprint !== row.fingerprint)
  ) {
    throw new Error('勤哲关联记录或归属已变化，请重新预览');
  }
  if (state.rows.every(row => row.value === target)) return true;
  if (state.rows.some(row => row.value !== before.get(row.id)?.value))
    throw new Error('勤哲质量编号已变化，请重新预览');
  return false;
}

async function writeRow(tx, sql, item, target) {
  const { s, locator, row, fields } = item;
  const request = tx.request();
  const match = [
    ...idFields.map((field, index) => [field, locator[index]]),
    ...fields,
    [s.field, row.storedValue ?? row.value],
  ];
  const terms = match.map(([field, value], index) => {
    const param = 'k' + index;
    request.input(param, sql.NVarChar(sql.MAX), value);
    return '(' + quote(field) + '=@' + param + ' OR (' + quote(field) + ' IS NULL AND @' + param + ' IS NULL))';
  });
  request.input('target', sql.NVarChar(sql.MAX), (row.prefix ?? '') + target);
  // Read @@ROWCOUNT inside the batch; triggers may otherwise add their own affected counts.
  const result = await request.query(
    'UPDATE ' +
      dbo(s.table) +
      ' SET ' +
      quote(s.field) +
      '=@target WHERE ' +
      terms.join(' AND ') +
      '; SELECT @@ROWCOUNT AS changed;'
  );
  if (Number(result.recordset?.[0]?.changed) !== 1) throw new Error(s.table + '：更新行数不唯一');
}

async function targetIssues(ctx, sql, part, target, rows, writing) {
  if (typeof target !== 'string' || !target.trim()) return ['目标质量编号不能为空'];
  const changes = rows.filter(row => row.value !== target);
  if (!changes.length) return [];
  const labels = new Set(changes.map(row => row.label));
  const checks = [];
  const managed = [...sources, { table: trace, field: composite }];
  const req = ctx
    .request()
    .input('part', sql.NVarChar(sql.MAX), part)
    .input('target', sql.NVarChar(sql.MAX), target);
  for (const s of managed.filter(source => labels.has(source.table + '.' + source.field))) {
    let size = 'DATALENGTH(@target)';
    if (s.field === composite) {
      const longest = changes
        .filter(row => row.label === trace + '.' + composite)
        .reduce((len, row) => Math.max(len, row.prefix.length), 0);
      req.input('prefixBytes', sql.Int, longest * 2);
      size += ' + @prefixBytes';
    }
    // Every maintained destination was nvarchar in the audited schema. Refuse
    // unexpected type changes instead of silently relying on codepage conversion.
    checks.push(
      "SELECT N'" +
        s.table +
        "：目标编号超长或字段类型已变化' AS issue WHERE NOT EXISTS (" +
        "SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID(N'" +
        dbo(s.table) +
        "') AND name=N'" +
        s.field +
        "' AND system_type_id=231 AND (max_length=-1 OR max_length>=" +
        size +
        '))'
    );
    if (!s.outline) continue;
    const owns = alias => s.owners.map(name => col(name, alias) + '=@part').join(' OR ');
    const table = dbo(s.table),
      lock = hints(writing);
    const isCard = s.table === traveler || s.table === reworkTraveler;
    const current = alias =>
      isCard
        ? ' AND NULLIF(LTRIM(RTRIM(' + alias + ".[归档])),N'') IS NULL AND " + alias + '.[归档日期] IS NULL'
        : '';
    const locator = alias => idFields.map(name => col(name, alias)).join(',');
    // SQL uniqueness follows the column's collation. A write is needed whenever
    // the stored string differs in exact UTF-16 content, including case and length.
    const old = 'CONVERT(nvarchar(max),' + col(s.field, 'a') + ')';
    const changesValue = '(' + old + ' IS NULL OR DATALENGTH(' + old + ')<>DATALENGTH(@target)' +
      ' OR CONVERT(varbinary(max),' + old + ')<>CONVERT(varbinary(max),@target))';
    checks.push(
      "SELECT N'" +
        s.table +
        "：同一制造大纲已有目标质量编号或有多行将改成同一编号' AS issue WHERE EXISTS (" +
        'SELECT 1 FROM ' +
        table +
        ' a' +
        lock +
        ' JOIN ' +
        table +
        ' b' +
        lock +
        ' ON ' +
        col(s.outline, 'b') +
        '=' +
        col(s.outline, 'a') +
        ' WHERE (' +
        owns('a') +
        ')' +
        current('a') +
        ' AND ' + changesValue +
        ' AND (' +
        col(s.field, 'b') +
        '=@target OR ((' +
        owns('b') +
        ')' +
        current('b') +
        ')) AND NOT EXISTS (SELECT ' +
        locator('a') +
        ' INTERSECT SELECT ' +
        locator('b') +
        '))'
    );
  }
  if (!checks.length) return [];
  const result = await req.query(checks.join('\nUNION ALL\n'));
  return result.recordset.map(r => r.issue);
}

const publicState = ({ rows, issues, preserved, findings, certificates }) => ({
  rows,
  issues,
  preserved,
  findings,
  certificates,
});

export function createQinzheAdapter(pool, sql) {
  return {
    name: 'qinzhe',
    async inspect(part) {
      return publicState(await scan(pool, sql, part, false));
    },
    async validateTarget(part, target, rows) {
      return targetIssues(pool, sql, part, target, rows, false);
    },
    async apply(part, target, expected) {
      if (typeof target !== 'string' || !target.trim()) throw new Error('目标质量编号不能为空');
      const tx = pool.transaction();
      await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try {
        const before = await scan(tx, sql, part, true);
        if (!verifyPreview(before, expected, target)) {
          const issues = await targetIssues(tx, sql, part, target, before.rows, true);
          if (issues.length) throw new Error(issues.join('；'));
          for (const item of before.items) if (item.row.value !== target) await writeRow(tx, sql, item, target);
        }
        const after = await scan(tx, sql, part, true);
        if (!verifyPreview(after, before, target)) throw new Error('勤哲逐行回读未全部达到目标值');
        await tx.commit();
        return publicState(after);
      } catch (error) {
        try {
          await tx.rollback();
        } catch {
          /* SQL Server may already have rolled back. */
        }
        throw error;
      }
    },
  };
}
