const byId = id => document.getElementById(id);
const rows = byId('work-in-progress-rows');
const summary = byId('summary');
const message = byId('message');
const previous = byId('previous');
const next = byId('next');
const refresh = byId('refresh');
const exportButton = byId('export-excel');
const exportStatus = byId('export-status');
const pageLabel = byId('page-label');
const viewport = byId('table-viewport');
const columns = [...viewport.querySelectorAll('thead th')];
const numberFormat = new Intl.NumberFormat('zh-CN');
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Shanghai'
});
const fileTime = new Intl.DateTimeFormat('sv-SE', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Shanghai'
});
let page = 1;

function renderRows(records) {
  const fragment = document.createDocumentFragment();
  for (const record of records) {
    const row = document.createElement('tr');
    for (const column of columns) {
      const cell = row.insertCell();
      cell.className = column.className;
      let value = record[column.dataset.field];
      if (value && column.classList.contains('source-date')) value = value.replace(/(?: 00:00:00)?\.000$/, '');
      const isMissing = value == null || value === '';
      cell.textContent = isMissing ? '—' : value;
      if (isMissing) cell.classList.add('missing');
    }
    fragment.append(row);
  }
  rows.replaceChildren(fragment);
}

async function loadPage(requestedPage) {
  refresh.disabled = previous.disabled = next.disabled = true;
  viewport.setAttribute('aria-busy', 'true');
  message.hidden = true;
  rows.replaceChildren();
  pageLabel.textContent = '—';
  summary.textContent = '正在读取勤哲生产工序信息…';
  try {
    const response = await fetch(`/api/work-in-progress?page=${requestedPage}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);

    page = data.page;
    const pageCount = Math.ceil(data.total / data.pageSize);
    renderRows(data.rows);
    viewport.scrollTop = 0;
    const readTime = dateFormat.format(new Date(data.readAt));
    summary.textContent = data.total
      ? `共 ${numberFormat.format(data.total)} 条工序记录 · 查询时间 ${readTime}`
      : `没有进行中的工序 · 查询时间 ${readTime}`;
    pageLabel.textContent = pageCount ? `第 ${page} / ${pageCount} 页` : '—';
    previous.disabled = page <= 1;
    next.disabled = page >= pageCount;
  } catch (error) {
    const unavailable = '当前运行方式未接入勤哲在制品查询';
    message.textContent = error.message === unavailable ? unavailable : '暂时无法读取勤哲在制品，请点击「刷新数据」重试。';
    message.hidden = false;
    summary.textContent = '查询失败';
  } finally {
    viewport.setAttribute('aria-busy', 'false');
    refresh.disabled = false;
  }
}

async function createWorkbook(records) {
  const workbookColumns = columns.map(column => {
    if (column.classList.contains('quantity')) return [column.textContent, 14, 'count'];
    if (column.classList.contains('source-date')) return [column.textContent, 28, 'source-datetime'];
    return [column.textContent, 24];
  });
  const workbookRows = records.map(record => columns.map(column => {
    const value = record[column.dataset.field];
    return value === '' ? null : value;
  }));
  const worker = new Worker('/xlsx-worker.js');
  try {
    return await new Promise((resolve, reject) => {
      worker.addEventListener('error', reject, {once: true});
      worker.addEventListener('messageerror', reject, {once: true});
      worker.addEventListener('message', ({data}) => {
        if (data.buffer instanceof ArrayBuffer) resolve(data.buffer);
        else reject(new Error('XLSX_WRITE_FAILED'));
      }, {once: true});
      worker.postMessage({sheetName: '在制品列表', columns: workbookColumns, rows: workbookRows});
    });
  } finally {
    worker.terminate();
  }
}

async function exportExcel() {
  exportButton.disabled = true;
  exportStatus.removeAttribute('data-error');
  exportStatus.textContent = '正在读取全部进行中的工序…';
  let failure = '暂时无法读取勤哲在制品，请重试。';
  try {
    const response = await fetch('/api/work-in-progress/export');
    const data = await response.json();
    if (!response.ok) {
      failure = data.error || failure;
      throw new Error('WIP_EXPORT_READ_FAILED');
    }
    if (!data.ok || !Array.isArray(data.rows) || data.rows.length !== data.total) {
      failure = '未能完整读取全部工序，请重新导出。';
      throw new Error('WIP_EXPORT_INCOMPLETE');
    }
    failure = '生成 Excel 失败，请重试。';
    exportStatus.textContent = '正在生成 Excel…';
    const buffer = await createWorkbook(data.rows);
    const stamp = fileTime.format(new Date(data.readAt)).replaceAll('-', '').replaceAll(':', '').replace(' ', '-');
    const blob = new Blob([buffer], {type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
    const url = URL.createObjectURL(blob);
    const download = document.createElement('a');
    download.href = url;
    download.download = '在制品列表-' + stamp + '.xlsx';
    document.body.append(download);
    download.click();
    download.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    exportStatus.textContent = '已生成 Excel，共 ' + numberFormat.format(data.total) + ' 条工序记录。';
  } catch {
    exportStatus.setAttribute('data-error', '');
    exportStatus.textContent = failure;
  } finally {
    exportButton.disabled = false;
  }
}

exportButton.addEventListener('click', exportExcel);
refresh.addEventListener('click', () => loadPage(1));
previous.addEventListener('click', () => loadPage(page - 1));
next.addEventListener('click', () => loadPage(page + 1));
loadPage(1);
