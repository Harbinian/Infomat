const ExcelJS = require('exceljs');
const { createHash } = require('node:crypto');
const { parseSpreadsheet, spreadsheetOriginalName } = require('./publicationSpreadsheet');

const sheetName = '对象盘点';
const fields = [
  ['localId','表内对象编号'],['name','对象名称'],['meaning','业务含义'],['source','数据来源'],
  ['owner','维护部门'],['fields','主要字段'],['usage','业务用途'],['consumer','使用方']
];
async function emptyWorkbook() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName,{views:[{state:'frozen',ySplit:1}]});
  sheet.columns = fields.map(([key,header]) => ({key,header,width:['meaning','fields','usage'].includes(key) ? 36 : 20,style:{numFmt:'@'}}));
  sheet.getRow(1).height = 27;
  sheet.getRow(1).eachCell(cell => {
    cell.font = {bold:true,color:{argb:'FFFFFFFF'}};
    cell.fill = {type:'pattern',pattern:'solid',fgColor:{argb:'FF284D5A'}};
    cell.alignment = {vertical:'middle'};
  });
  sheet.getCell('A1').note = '每行登记一个候选对象。请填写本表内唯一的对象编号、对象名称和业务含义。';
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
async function readInventoryWorkbook(file,session) {
  // The rich-template parser already checked ZIP expansion and workbook limits
  // before reporting its missing worksheet. Only this alternate layout is accepted.
  const name = spreadsheetOriginalName(file.originalname);
  const parsed = await parseSpreadsheet(file.buffer,name,sheetName);
  const indexes = fields.map(([,label]) => parsed.headers.indexOf(label));
  if (parsed.sheets.length !== 1 || parsed.headers.length !== fields.length || indexes.includes(-1)) {
    throw Object.assign(new Error('请使用当前对象盘点空表，保留工作表与列名。'),{code:'REGISTRY_TEMPLATE_HEADERS',statusCode:422});
  }
  const issues = [], seen = new Set();
  const fileDigest = createHash('sha256').update(file.buffer).digest('hex');
  const digest = createHash('sha256').update(JSON.stringify([fileDigest,session.accountId,'object-inventory-v1'])).digest('hex');
  const objects = parsed.rows.map((row,i) => {
    const value = Object.fromEntries(fields.map(([key],j) => [key,row[indexes[j]]]));
    const sourceRow = parsed.sourceRows[i];
    if (!value.localId || seen.has(value.localId) || !value.name || !value.meaning) {
      issues.push({severity:'error',row:sourceRow,message:'表内对象编号必须唯一，对象名称和业务含义均须填写。'});
    }
    seen.add(value.localId);
    const {localId,...object} = value;
    return {...object,sourceRecord:{fileDigest,name,sheetName,sourceRow,localId}};
  });
  return {objects,issues,digest,fileDigest,canImport:issues.length===0 && objects.length>0};
}
module.exports = { emptyWorkbook,readInventoryWorkbook };
