importScripts('/vendor/exceljs.min.js');

function cellValue(value, kind) {
  if (value == null) return null;
  if (kind === 'datetime' || (kind === 'count' && Number.isSafeInteger(value))) return value;
  const text = String(value);
  if (kind === 'source-datetime') {
    // SQL Server supplies a local clock value. Excel serials have no timezone.
    const date = new Date(text.replace(' ', 'T') + 'Z');
    return date.getTime() >= Date.UTC(1900, 2, 1) ? date : text;
  }
  // Preserve an exact decimal as text when Excel would discard significant digits.
  if (kind === 'quantity' && /^-?\d+(?:\.\d+)?$/.test(text) &&
      text.replace(/[.-]/g, '').replace(/^0+/, '').length <= 15) return Number(text);
  // ExcelJS writes a string as text. No untrusted value is passed as a formula object.
  return text;
}

self.addEventListener('message', async ({data: {columns, rows, sheetName = '物料明细'}}) => {
  try {
    const workbook = new self.ExcelJS.Workbook();
    const sheet = workbook.addWorksheet(sheetName, {
      views: [{state: 'frozen', xSplit: 2, ySplit: 1, showGridLines: false}]
    });
    const numberFormats = {quantity: '0.##########', count: '#,##0', datetime: 'yyyy-mm-dd hh:mm:ss'};
    const quantityColumns = columns.flatMap(([, , kind], index) => kind === 'quantity' ? [index + 1] : []);
    const sourceDateColumns = columns.flatMap(([, , kind], index) => kind === 'source-datetime' ? [index + 1] : []);
    sheet.columns = columns.map(([header, width, kind]) => ({
      header, width, style: {numFmt: numberFormats[kind] || '@'}
    }));
    const heading = sheet.getRow(1);
    heading.height = 24;
    heading.font = {bold: true, color: {argb: 'FFFFFFFF'}};
    heading.fill = {type: 'pattern', pattern: 'solid', fgColor: {argb: 'FF365C43'}};
    heading.alignment = {vertical: 'middle', horizontal: 'center'};
    sheet.autoFilter = {from: {row: 1, column: 1}, to: {row: rows.length + 1, column: columns.length}};
    for (const row of rows) {
      const dataRow = sheet.addRow(row.map((value, index) => cellValue(value, columns[index][2])));
      for (const index of quantityColumns) {
        const cell = dataRow.getCell(index);
        if (Number.isInteger(cell.value)) cell.numFmt = '0';
        else if (typeof cell.value === 'string') cell.numFmt = '@';
      }
      for (const index of sourceDateColumns) {
        const cell = dataRow.getCell(index);
        const value = cell.value;
        if (!(value instanceof Date)) continue;
        const milliseconds = value.getUTCMilliseconds();
        if (milliseconds) cell.numFmt = 'yyyy-mm-dd hh:mm:ss.000';
        else if (value.getTime() % 86400000) cell.numFmt = numberFormats.datetime;
        else cell.numFmt = 'yyyy-mm-dd';
      }
    }
    const bytes = await workbook.xlsx.writeBuffer({
      useSharedStrings: true, zip: {compression: 'DEFLATE', compressionOptions: {level: 1}}
    });
    const buffer = new Uint8Array(bytes).buffer;
    self.postMessage({buffer}, [buffer]);
  } catch {
    self.postMessage({error: 'XLSX_WRITE_FAILED'});
  }
}, {once: true});
