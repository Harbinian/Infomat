import { RequestError, validatePart } from './workflow.mjs';

const traceName = '产品制造大纲流转卡临时追溯标识_主表';
const trace = 'dbo.[' + traceName + ']';
const header = 'dbo.[产品制造大纲流转卡_主表]';
const imageReferences = new Set(['二维码','零部件号加质量编号二维码']);
const quote = name => '[' + name.replaceAll(']', ']]') + ']';

export const headerArchiveState = `CASE WHEN NULLIF(LTRIM(RTRIM(h.[归档])),N'') IS NULL AND h.[归档日期] IS NULL THEN 'active'
  WHEN NULLIF(LTRIM(RTRIM(h.[归档])),N'') IS NOT NULL AND h.[归档日期] IS NOT NULL THEN 'archived'
  ELSE 'unknown' END`;

// Use SQL metadata for this one table only. The SELECT list contains readable
// columns; a column-level DENY must not suppress values in the other fields.
const columnQuery = `SELECT c.name AS name, TYPE_NAME(c.system_type_id) AS typeName,
    HAS_PERMS_BY_NAME(@tableName,'OBJECT','SELECT',QUOTENAME(c.name),'COLUMN') AS canRead
  FROM sys.columns c WHERE c.object_id=OBJECT_ID(@tableName,N'U') ORDER BY c.column_id`;

function displayExpression(column) {
  const value = 't.' + quote(column.name);
  switch (column.typeName) {
    case 'binary': case 'varbinary': case 'image':
      return `CASE WHEN DATALENGTH(${value})>0 THEN N'二进制数据（'+CONVERT(nvarchar(30),DATALENGTH(${value}))+N' 字节）' END`;
    case 'date': case 'datetime': case 'datetime2': case 'smalldatetime': case 'time': case 'datetimeoffset':
      return `CONVERT(nvarchar(max),${value},126)`;
    case 'money': case 'smallmoney':
      return `CONVERT(nvarchar(max),${value},2)`;
    case 'real': case 'float':
      // The native JS number retains the binary SQL float. Format it only
      // after transport, independently of the server's text conversion modes.
      return value;
    case 'char': case 'nchar': case 'varchar': case 'nvarchar': case 'text': case 'ntext':
    case 'bigint': case 'int': case 'smallint': case 'tinyint': case 'bit': case 'numeric': case 'decimal':
    case 'uniqueidentifier': case 'xml':
      return `CONVERT(nvarchar(max),${value})`;
    default:
      return `CASE WHEN ${value} IS NOT NULL THEN N'已填写（专用数据类型）' END`;
  }
}

function owners(alias) {
  const keys = [alias + '.[零件编号]',alias + (alias === 't' ? '.[u8零件编号]' : '.[U8零件编号]')];
  const blank = key => `NULLIF(LTRIM(RTRIM(${key})),N'') IS NULL`;
  // The normal predicate allows the DB to use its native indexes. For
  // attribution also reject case, width and trailing-space collisions.
  const exact = key => `CONVERT(varbinary(max),CONVERT(nvarchar(max),${key}))=CONVERT(varbinary(max),@part)`;
  return {
    candidate:'(' + keys.map(key => key + '=@part').join(' OR ') + ')',
    blank:'(' + keys.map(blank).join(' AND ') + ')',
    owned:'((' + keys.map(exact).join(' OR ') + ') AND ' +
      keys.map(key => '(' + blank(key) + ' OR ' + exact(key) + ')').join(' AND ') + ')',
  };
}

function pageQuery(columns) {
  const pageOwner = owners('t'), cardOwner = owners('h');
  const values = columns.map((column,i) => `${displayExpression(column)} AS f${i}`);
  const projection = columns.map((_,i) => `CASE WHEN attribution.problem IS NULL THEN t.f${i} END AS f${i}`);
  return `WITH pages AS (
      SELECT t.ExcelServerRTID,t.ExcelServerRCID,t.ExcelServerRN,t.[零件编号],t.[u8零件编号],${values.join(',')}
      FROM ${trace} t
    ), selectedForms AS (
      SELECT DISTINCT h.ExcelServerRTID,h.ExcelServerRCID FROM ${header} h WHERE ${cardOwner.candidate}
    ), candidates AS (
      SELECT t.* FROM pages t WHERE ${pageOwner.candidate}
      UNION ALL
      SELECT t.* FROM selectedForms f JOIN pages t ON t.ExcelServerRTID=f.ExcelServerRTID AND t.ExcelServerRCID=f.ExcelServerRCID
      WHERE ${pageOwner.blank}
    )
    SELECT CONVERT(nvarchar(max),t.ExcelServerRTID) AS template,
      CONVERT(nvarchar(max),t.ExcelServerRCID) AS instance, CONVERT(nvarchar(max),t.ExcelServerRN) AS rowNo,
      attribution.problem, card.archiveState, ${projection.join(',\n      ')}
    FROM candidates t
    CROSS APPLY (
      SELECT COUNT_BIG(*) AS hits,
        MAX(CASE WHEN ${cardOwner.owned} THEN 1 ELSE 0 END) AS owned,
        MAX(CONVERT(nvarchar(max),h.ExcelServerRTID)) AS template,MAX(CONVERT(nvarchar(max),h.ExcelServerRCID)) AS instance,
        MAX(${headerArchiveState}) AS archiveState
      FROM ${header} h WHERE h.ExcelServerRTID=t.ExcelServerRTID AND h.ExcelServerRCID=t.ExcelServerRCID
    ) card
    CROSS APPLY (SELECT COUNT_BIG(*) AS hits FROM ${trace} d
      WHERE d.ExcelServerRTID=t.ExcelServerRTID AND d.ExcelServerRCID=t.ExcelServerRCID AND d.ExcelServerRN=t.ExcelServerRN
    ) locator
    CROSS APPLY (SELECT CASE
      WHEN NULLIF(LTRIM(RTRIM(t.ExcelServerRTID)),N'') IS NULL OR NULLIF(LTRIM(RTRIM(t.ExcelServerRCID)),N'') IS NULL
        OR NULLIF(LTRIM(RTRIM(CONVERT(nvarchar(max),t.ExcelServerRN))),N'') IS NULL
        THEN N'模板、实例或行号缺失'
      WHEN card.hits<>1 OR card.owned<>1
        OR CONVERT(varbinary(max),card.template)<>CONVERT(varbinary(max),CONVERT(nvarchar(max),t.ExcelServerRTID))
        OR CONVERT(varbinary(max),card.instance)<>CONVERT(varbinary(max),CONVERT(nvarchar(max),t.ExcelServerRCID))
        THEN N'未唯一对应本件的流转卡首页'
      WHEN ${pageOwner.blank} THEN N'追溯页未填写零件编号，行归属待核实'
      WHEN NOT ${pageOwner.owned} THEN N'追溯页的零件编号与本件不一致'
      WHEN locator.hits<>1 THEN N'追溯页的行定位重复'
      END AS problem) attribution
    ORDER BY t.ExcelServerRTID,t.ExcelServerRCID,t.ExcelServerRN`;
}

export async function readTraceFields(pool, sql, part) {
  validatePart(part);
  const metadata = await pool.request().input('tableName',sql.NVarChar(260),'dbo.' + traceName).query(columnQuery);
  const columns = metadata.recordset.filter(c => !/^ExcelServer/i.test(c.name) && !['timestamp','rowversion'].includes(c.typeName));
  const readable = columns.filter(c => c.canRead === 1);
  if (!readable.length) throw new RequestError(403,'未取得追溯标识页可读取的业务字段，请核对勤哲账号权限。');
  const {recordset} = await pool.request().input('part',sql.NVarChar(128),part).query(pageQuery(readable));
  const issues = new Set(), cards = [];
  if (columns.length !== readable.length) issues.add('部分追溯标识页字段缺少读取权限，本次仅列出可读取的字段。');
  for (const record of recordset) {
    const {template,instance,rowNo,archiveState,problem} = record;
    if (problem) {
      issues.add(`模板 ${template || '未填写'}、实例 ${instance || '未填写'}、第 ${rowNo ?? '未知'} 行：${problem}。`);
      continue;
    }
    const fields = [];
    readable.forEach(({name},i) => {
      const raw = record['f' + i];
      if (raw == null) return;
      const value = String(raw);
      if (value.trim()) fields.push({name,value,...(imageReferences.has(name) && {kind:'imageReference'})});
    });
    cards.push({template,instance,row:rowNo,archiveState,fields});
  }
  return {part,cards,issues:[...issues]};
}
