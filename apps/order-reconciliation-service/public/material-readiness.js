import {csvCell} from './csv.js';

const $ = id => document.getElementById(id);
const form = $('check-form');
const text = $('codes');
const number = new Intl.NumberFormat('zh-CN');
const time = new Intl.DateTimeFormat('zh-CN', {dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Shanghai'});
const fileTime = new Intl.DateTimeFormat('sv-SE', {dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Shanghai'});
const pageSize = 50;
const summaryLabels = {ready: '齐套（已审核）', open: '齐套（含开立）', short: '未齐套', review: '待核查', missing: '未找到'};
const detailLabels = {short: '出库不足', ready: '已审核足额', open: '足额（含开立）', review: '待核查', missing: '未找到', zero: '应领为零'};
let result = null;
let activeRequest = null;
let activeExport = null;
let view = 'summary';
let target = null;
let visibleRows = [];
let page = 1;

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content != null) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function cell(value, note, className) {
  const td = element('td', value ?? '—', className);
  if (note) td.append(element('span', note, 'subline'));
  return td;
}

function statusCell(status, labels, note) {
  const td = element('td');
  td.append(element('span', labels[status], 'badge ' + status));
  if (note) td.append(element('span', note, 'subline'));
  return td;
}

function orderLabel(order, line) {
  if (!order) return '—';
  return line == null ? order : `${order} / ${line}`;
}

function summaryRow(item) {
  const tr = element('tr');
  const inspect = element('button', '查看明细', 'detail-link');
  inspect.type = 'button';
  inspect.setAttribute('aria-label', `查看 ${item.code} 的物料明细`);
  inspect.addEventListener('click', () => setView('material', item.code));
  const action = element('td');
  action.append(inspect);
  const notes = [];
  if (item.shortCount) notes.push(`${number.format(item.shortCount)} 项出库不足`);
  if (item.openCount) notes.push(`${number.format(item.openCount)} 项含开立单`);
  if (item.reviewCount) notes.push(`${number.format(item.reviewCount)} 项待核查`);
  if (item.status === 'review' && !notes.length) notes.push('订单用料无正应领量');
  const order = item.detailCount && !item.productionOrder ? '关联多个生产订单' : orderLabel(item.productionOrder, item.lineNumber);
  tr.append(cell(item.code, null, 'code'), cell(order, item.detailCount ? `${number.format(item.detailCount)} 条生产明细` : ''),
    cell(number.format(item.materialCount)), statusCell(item.status, summaryLabels, notes.join(' · ')), action);
  return tr;
}

function materialRow(item) {
  const tr = element('tr');
  const {code} = result.summaries[item.inputIndex];
  const material = [item.materialName, item.unit].filter(Boolean).join(' · ');
  const notes = [];
  if (item.status === 'review' || item.status === 'missing' || (item.status === 'short' && !item.issueCount)) {
    notes.push(item.reason);
  }
  if (item.shortage) notes.push(`差额 ${item.shortage}`);
  if (item.openCount) notes.push(`${number.format(item.openCount)} 条开立单据明细`);
  tr.append(cell(code, item.partCode && item.partCode !== code ? item.partCode : null, 'code'),
    cell(orderLabel(item.productionOrder, item.lineNumber), item.productCode, 'code'),
    cell(item.materialCode, material), cell(item.required, null, 'quantity'),
    cell(item.issued, null, 'quantity'), cell(item.audited, null, 'quantity'),
    statusCell(item.status, detailLabels, notes.join(' · ')));
  return tr;
}

function renderPage() {
  const rows = visibleRows.slice((page - 1) * pageSize, page * pageSize);
  const pageCount = Math.max(1, Math.ceil(visibleRows.length / pageSize));
  const renderRow = view === 'summary' ? summaryRow : materialRow;
  const body = $('table-body');
  body.replaceChildren(...rows.map(renderRow));
  if (!rows.length) {
    const empty = element('td', '当前筛选没有匹配结果。', 'empty-row');
    empty.colSpan = $('table-head').children.length;
    body.append(element('tr'));
    body.firstChild.append(empty);
  }
  $('table-scroll').scrollTop = 0;
  $('page-info').textContent = `共 ${number.format(visibleRows.length)} ${view === 'summary' ? '个编号' : '行明细'} · 第 ${page} / ${pageCount} 页`;
  $('previous').disabled = page === 1;
  $('next').disabled = page >= pageCount;
}

function prioritizeMaterialRows(rows) {
  const shortages = [];
  const remaining = [];
  for (const row of rows) {
    (row.status === 'short' ? shortages : remaining).push(row);
  }
  return shortages.concat(remaining);
}

function applyFilter() {
  const status = $('status-filter').value;
  const source = view === 'summary' ? result.summaries : result.rows;
  visibleRows = source.filter(row => (!status || row.status === status) &&
    (target === null || result.summaries[row.inputIndex].code === target));
  page = 1;
  renderPage();
}

function setView(next, code = null) {
  view = next;
  target = code;
  const isSummary = view === 'summary';
  $('summary-view').setAttribute('aria-pressed', String(isSummary));
  $('material-view').setAttribute('aria-pressed', String(!isSummary));
  $('clear-scope').hidden = code === null;
  $('clear-scope').textContent = code === null ? '' : `${code} ×`;
  $('clear-scope').title = '查看本次全部物料明细';
  $('clear-scope').setAttribute('aria-label', '查看本次全部物料明细');
  $('status-filter').replaceChildren(new Option('全部状态', ''), ...Object.entries(isSummary ? summaryLabels : detailLabels)
    .map(([value, label]) => new Option(label, value)));
  $('result-table').className = isSummary ? 'summary-table' : 'detail-table';
  const headings = isSummary
    ? ['查询编号', '生产订单 / BOM 行', '用料项', '检查结论', '明细']
    : ['查询编号 / 零件编号', '生产订单 / BOM 行', '物料 / 单位', '应领量', '净出库量', '已审核净量', '出库状态'];
  $('table-head').replaceChildren(...headings.map(label => {
    const header = element('th', label);
    header.scope = 'col';
    return header;
  }));
  applyFilter();
  if (code !== null) $('clear-scope').focus();
}

function message(id, content = '') {
  $(id).hidden = !content;
  $(id).textContent = content;
}

function updateExportButtons() {
  const disabled = !result || activeExport !== null;
  $('export').disabled = disabled;
  $('export-xlsx').disabled = disabled;
}

function clearResult() {
  activeExport?.abort();
  result = null;
  target = null;
  visibleRows = [];
  $('result-content').hidden = true;
  $('table-body').replaceChildren();
  $('empty').hidden = false;
  updateExportButtons();
  message('read-time');
  message('export-error');
}

function setBusy(busy) {
  $('check').disabled = busy;
  $('cancel').hidden = !busy;
  $('results').setAttribute('aria-busy', String(busy));
}

function cancelCheck() {
  activeRequest?.abort();
  activeRequest = null;
  setBusy(false);
}

function inputChanged() {
  cancelCheck();
  clearResult();
  message('error');
  message('feedback');
  message('input-hint', form.elements.mode.value === 'part'
    ? '使用勤哲 SC 零件编号或用友已记录的零件编号。'
    : '使用用友生产订单号，检查该单的所有生产明细。');
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (activeRequest) return;
  clearResult();
  message('error');
  message('feedback', '正在读取用友订单用料和出库单据…');
  const controller = new AbortController();
  activeRequest = controller;
  setBusy(true);
  try {
    const response = await fetch('/api/material-readiness/check', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Requested-With': 'order-reconciliation'},
      body: JSON.stringify({mode: form.elements.mode.value, codes: text.value}),
      signal: controller.signal
    });
    const data = await response.json();
    if (activeRequest !== controller) return;
    if (!response.ok) {
      message('feedback');
      message('error', data.error || '检查未完成，请重试。');
      return;
    }
    result = {...data, rows: prioritizeMaterialRows(data.rows)};
    $('metrics').replaceChildren(...Object.entries(summaryLabels).map(([key, label]) => {
      const metric = element('div');
      metric.append(element('strong', number.format(result.counts[key])), element('span', label));
      return metric;
    }));
    const uniqueCount = result.summaries.length;
    const duplicates = result.inputCount - uniqueCount;
    message('feedback', `已检查 ${number.format(uniqueCount)} 个编号${duplicates ? `，已合并 ${number.format(duplicates)} 行重复编号` : ''}。`);
    message('read-time', `读取完成于 ${time.format(new Date(result.checkedAt))}（北京时间）`);
    $('empty').hidden = true;
    $('result-content').hidden = false;
    updateExportButtons();
    setView('summary');
  } catch {
    if (activeRequest !== controller) return;
    clearResult();
    message('feedback');
    message('error', '检查服务暂时无法响应，请稍后重试。');
  } finally {
    if (activeRequest === controller) {
      activeRequest = null;
      setBusy(false);
    }
  }
});

const exportColumns = [
  ['查询类型', 14], ['查询编号', 26], ['编号检查结论', 21], ['零件编号', 26], ['生产订单号', 24],
  ['BOM行号', 13], ['产成品编码', 21], ['物料编码', 19], ['物料名称', 32], ['主计量单位', 14],
  ['应领量', 24, 'quantity'], ['净出库量', 24, 'quantity'], ['已审核净出库量', 24, 'quantity'],
  ['出库差额', 24, 'quantity'], ['出库单据明细数', 19, 'count'], ['开立单据明细数', 19, 'count'],
  ['物料出库状态', 19], ['说明', 47], ['读取完成时间（北京时间）', 33, 'datetime']
];

function exportValues(snapshot, row, mode, checkedAt) {
  const summary = snapshot.summaries[row.inputIndex];
  return [
    mode, summary.code, summaryLabels[summary.status], row.partCode, row.productionOrder, row.lineNumber,
    row.productCode, row.materialCode, row.materialName, row.unit, row.required, row.issued,
    row.audited, row.shortage, row.issueCount, row.openCount, detailLabels[row.status], row.reason, checkedAt
  ];
}

async function csvBlob(snapshot, mode, checkedAt, signal) {
  const chunks = ['\uFEFF', exportColumns.map(([heading]) => csvCell(heading)).join(',') + '\r\n'];
  for (let offset = 0; offset < snapshot.rows.length; offset += 1000) {
    signal.throwIfAborted();
    const lines = snapshot.rows.slice(offset, offset + 1000).map(row => exportValues(snapshot, row, mode, checkedAt)
      .map((value, index) => csvCell(value, exportColumns[index][2] === 'quantity')).join(','));
    chunks.push(lines.join('\r\n') + '\r\n');
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  return new Blob(chunks, {type: 'text/csv; charset=utf-8'});
}

async function xlsxBlob(snapshot, mode, checkedAt, signal) {
  const worker = new Worker('/material-readiness-xlsx-worker.js');
  let abort;
  try {
    const buffer = await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, {once: true});
      worker.addEventListener('error', () => reject(new Error('XLSX_WORKER_FAILED')), {once: true});
      worker.addEventListener('message', ({data}) => {
        if (data.buffer instanceof ArrayBuffer) resolve(data.buffer);
        else reject(new Error('XLSX_WRITE_FAILED'));
      }, {once: true});
      worker.postMessage({columns: exportColumns, rows: snapshot.rows.map(row => exportValues(snapshot, row, mode, checkedAt))});
    });
    return new Blob([buffer], {type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
  } finally {
    signal.removeEventListener('abort', abort);
    worker.terminate();
  }
}

async function download(format) {
  if (!result || activeExport) return;
  const snapshot = result;
  const timestamp = new Date(snapshot.checkedAt);
  const fileStamp = fileTime.format(timestamp);
  const mode = snapshot.mode === 'part' ? '零件编号' : '生产订单号';
  const isXlsx = format === 'xlsx';
  const button = $(isXlsx ? 'export-xlsx' : 'export');
  const label = button.textContent;
  const controller = new AbortController();
  activeExport = controller;
  updateExportButtons();
  message('export-error');
  button.textContent = isXlsx ? '正在生成 Excel…' : '正在生成 CSV…';
  try {
    // Excel's date serial has no timezone. Use the Beijing wall clock shown in the heading.
    const blob = isXlsx
      ? await xlsxBlob(snapshot, mode, new Date(fileStamp.replace(/\s+/, 'T') + 'Z'), controller.signal)
      : await csvBlob(snapshot, mode, time.format(timestamp), controller.signal);
    controller.signal.throwIfAborted();
    const url = URL.createObjectURL(blob);
    const link = element('a');
    link.href = url;
    link.download = '齐套性检查-' + fileStamp.replace(/[\s:]/g, '-') + '.' + format;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  } catch {
    if (!controller.signal.aborted) message('export-error', '未能生成导出文件，请重试。');
  } finally {
    activeExport = null;
    button.textContent = label;
    updateExportButtons();
  }
}

text.addEventListener('input', inputChanged);
for (const radio of form.querySelectorAll('input[type="radio"]')) radio.addEventListener('change', inputChanged);
$('clear').addEventListener('click', () => { text.value = ''; inputChanged(); text.focus(); });
$('cancel').addEventListener('click', () => { cancelCheck(); message('feedback', '检查已取消。'); $('check').focus(); });
$('summary-view').addEventListener('click', () => setView('summary'));
$('material-view').addEventListener('click', () => setView('material'));
$('clear-scope').addEventListener('click', () => { setView('material'); $('material-view').focus(); });
$('status-filter').addEventListener('change', applyFilter);
$('previous').addEventListener('click', () => { page--; renderPage(); });
$('next').addEventListener('click', () => { page++; renderPage(); });
$('export').addEventListener('click', () => download('csv'));
$('export-xlsx').addEventListener('click', () => download('xlsx'));
inputChanged();
