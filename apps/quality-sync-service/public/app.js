'use strict';

const $ = id => document.getElementById(id);
const systemNames = { u8: '用友 U8', kfu: 'KFU', qinzhe: '勤哲' };
const statusNames = {
  preview: '待确认', running: '执行中', partial: '部分完成', conflict: '数据有变化',
  complete: '已完成', failed: '失败', blocked: '已阻止', pending: '待执行', certificate_pending: '待核验合格证'
};
const statusColors = {
  partial: 'warn', running: 'warn', certificate_pending: 'warn', failed: 'bad', blocked: 'bad', conflict: 'bad', complete: 'good'
};
let environment = null;
let lookup = null;
let readonlyPreview = null;
let operation = null;
let partWriteAccess = null;
let kfuConflict = null;
let history = [];
let busy = false;
let confirmation = null;
let traceRequest = 0;
let traceLoading = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function badge(text, color = '') {
  return element('span', text, 'badge ' + color);
}

function tell(text = '', error = false) {
  const node = $('feedback');
  node.textContent = text;
  node.classList.toggle('error', error);
  node.hidden = !text;
}

function managedDesk() {
  return environment?.platform === true && (environment.writeScope === 'selected-part' || !!environment.writePart);
}
function scopedDesk() {
  return environment?.lookupOnly === true || managedDesk();
}
function selectableLookup() {
  return scopedDesk() && environment.allowPartSelection === true;
}

function validPart(part) {
  return typeof part === 'string' && part.length <= 128 && /^SC[0-9]+$/.test(part);
}

function canReadTrace(part) {
  return environment?.traceFields === true && validPart(part) &&
    (selectableLookup() || environment.part === part);
}

function writeScopeIncludes(part) {
  return managedDesk() && validPart(part) && (environment.writeScope === 'selected-part' || environment.writePart === part);
}

function canWritePart(part) {
  if (!managedDesk()) return environment?.writeEnabled === true;
  return environment.writeEnabled === true && writeScopeIncludes(part) &&
    (environment.writeScope !== 'selected-part' || (partWriteAccess?.part === part && partWriteAccess.allowed === true));
}

function canPreviewPart() {
  return scopedDesk() && !!lookup && (environment.previewScope === 'selected-part' || environment.previewPart === lookup.part) &&
    lookup.part === $('part').value.trim() && lookup.domains.some(domain => domain.rows?.length);
}

function canSavePreview() {
  return environment?.platform === true && canPreviewPart() && !!readonlyPreview?.draftId &&
    readonlyPreview.part === lookup.part && readonlyPreview.target === $('target').value && !readonlyPreview.savedId;
}
function displayedKfuCheck(source = readonlyPreview || operation || lookup) {
  return kfuConflict ?? source?.domains.find(domain=>domain.name==='kfu')?.kfuCheck;
}
function writablePreview() {
  return managedDesk() && canPreviewPart() && readonlyPreview?.part === lookup.part && canWritePart(lookup.part) &&
    !kfuCheckUI.blocks(displayedKfuCheck()) &&
    readonlyPreview.target === $('target').value && readonlyPreview.status === 'preview' && !!readonlyPreview.draftId &&
    (readonlyPreview.recovery === true || readonlyPreview.domains.some(d => d.rows.some(row=>row.action === 'change')));
}

async function api(path, body) {
  if (scopedDesk()) {
    const allowedLookup = path === 'lookup' && (selectableLookup() || body?.part === environment.part);
    const allowedTrace = path === 'platform/trace-fields' && canReadTrace(body?.part) && body.part === $('part').value.trim();
    const allowedPreview = path === 'readonly-preview' && canPreviewPart() && body?.part === lookup.part;
    const allowedSave = path === 'platform/save' && canSavePreview() && body?.part === readonlyPreview.part && body?.id === readonlyPreview.draftId;
    const allowedOperation = writeScopeIncludes(body?.part) && body.part === $('part').value.trim() &&
      ['platform/write-access','platform/operations','platform/operation','platform/execute','platform/recheck','platform/check-export','platform/record-export','platform/manual-complete'].includes(path);
    if (!allowedLookup && !allowedTrace && !allowedPreview && !allowedSave && !allowedOperation) throw new Error('当前工作台未开放此操作。');
  }
  const options = body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'quality-sync' },
    body: JSON.stringify(body)
  };
  let response;
  try {
    response = await fetch('/api/' + path, { ...options, cache: 'no-store' });
  } catch {
    throw new Error('连接中断。请检查服务并刷新单据状态。');
  }
  let data;
  deskSession.check(response);
  try { data = await response.json(); }
  catch { throw new Error('服务未返回有效数据（HTTP ' + response.status + '）。'); }
  if (!response.ok) {
    const error = new Error(typeof data.error === 'string' ? data.error : '请求失败（HTTP ' + response.status + '）。');
    if (response.status === 409 && data.kfuCheck && body?.part === $('part').value.trim()) error.kfuCheck = data.kfuCheck;
    throw error;
  }
  return data;
}

function operationAction() {
  if (!operation) return null;
  if (operation.supersededBy) return null;
  if (operation.status === 'conflict' || operation.domains.some(domain => domain.status === 'conflict')) return 'requery';
  if (operation.status === 'certificate_pending') return 'verify';
  if (kfuCheckUI.blocks(displayedKfuCheck(operation))) return 'requery';
  if (!['preview', 'partial', 'failed'].includes(operation.status)) return null;
  return operation.sqlVerifiedAt || (managedDesk() && operation.domains.length === 3 && operation.domains.every(d=>d.confirmedAt)) ? 'verify' : 'execute';
}

function syncControls() {
  const selectedPart = $('part').value.trim();
  $('transfer-link').href = '/transfer.html' + (validPart(selectedPart) ? '#' + selectedPart : '');
  $('part').disabled = busy;
  $('target').disabled = busy;
  $('lookup-button').disabled = busy || !environment;
  $('trace-button').disabled = busy || traceLoading || !canReadTrace($('part').value.trim());
  $('preview-button').disabled = busy || !lookup || lookup.part !== $('part').value.trim() ||
    (scopedDesk() && (!canPreviewPart() || !$('target').value.trim()));
  $('show-current').disabled = busy;
  $('save-preview').disabled = busy || !canSavePreview();
  $('stage-write').disabled = busy || !writablePreview();
  $('toggle-operations').disabled = busy || !writeScopeIncludes($('part').value.trim());
  $('confirm-write').disabled = busy || !confirmation;
  const action = operationAction();
  const canExecute = action === 'verify' || (action === 'execute' && canWritePart(operation?.part));
  const matchesOperation = operation?.part === $('part').value.trim();
  $('execute-button').disabled = busy || !canExecute || !matchesOperation;
  $('refresh-operation').disabled = busy || !matchesOperation;
  $('requery').disabled = busy || !matchesOperation;
  const exportDisabled = busy || !matchesOperation || $('export-form').hidden;
  $('export-instance').disabled = exportDisabled;
  $('export-directory').disabled = exportDisabled;
  $('check-export').disabled = exportDisabled || !$('export-instance').value || !$('export-directory').value.trim();
  $('record-export').disabled = $('check-export').disabled;
  $('confirm-fresh').disabled = exportDisabled || $('manual-progress').dataset.covered !== 'true';
  $('manual-complete').disabled = $('confirm-fresh').disabled || !$('confirm-fresh').checked;
  $('refresh-history').disabled = busy;
  document.querySelectorAll('.history-item').forEach(button => { button.disabled = busy; });
}

function clearTrace() {
  traceRequest++;
  traceLoading = false;
  $('trace-section').hidden = true;
  $('trace-summary').textContent = '';
  $('trace-cards').replaceChildren();
}

function traceRow(card, expanded) {
  const details = element('details',undefined,'trace-row');
  details.open = expanded;
  const summary = element('summary');
  summary.append(element('strong','流转卡 ' + card.instance + ' · 第 ' + card.row + ' 行'),
    element('span','模板 ' + card.template + '　' + card.fields.length + ' 个有值字段','trace-meta'),
    badge({active:'未归档',archived:'已归档',unknown:'归档待核实'}[card.archiveState],card.archiveState === 'unknown' ? 'warn' : ''));
  details.append(summary);
  if (!card.fields.length) {
    details.append(element('p','该行没有已填值的业务字段。','empty'));
    return details;
  }
  const table = element('table');
  table.setAttribute('aria-label','流转卡 ' + card.instance + ' 第 ' + card.row + ' 行的有值字段');
  const head = table.createTHead().insertRow();
  for (const label of ['字段名称','追溯页当前值']) {
    const th = element('th',label);
    th.scope = 'col';
    head.append(th);
  }
  const body = table.createTBody();
  for (const field of card.fields) {
    const row = body.insertRow();
    const name = row.insertCell();
    name.textContent = field.name;
    if (field.kind === 'imageReference') name.append(element('span','图片编号','trace-field-type'));
    row.insertCell().textContent = field.value;
  }
  details.append(table);
  return details;
}

async function loadTrace() {
  const part = $('part').value.trim();
  if (!canReadTrace(part) || busy || traceLoading) return;
  const request = ++traceRequest;
  traceLoading = true;
  syncControls();
  $('trace-section').hidden = false;
  const container = $('trace-cards'), summary = $('trace-summary');
  container.replaceChildren();
  summary.classList.remove('trace-error');
  summary.textContent = '正在读取 ' + part + ' 的追溯标识页…';
  try {
    const result = await api('platform/trace-fields',{part});
    if (request !== traceRequest) return;
    if (result.part !== part || !Array.isArray(result.cards) || !Array.isArray(result.issues) ||
        result.issues.some(issue => typeof issue !== 'string') ||
        result.cards.some(card => !card || [card.template,card.instance,card.row].some(v => typeof v !== 'string' || !v) ||
          !['active','archived','unknown'].includes(card.archiveState) || !Array.isArray(card.fields) ||
          card.fields.some(field => !field || typeof field.name !== 'string' || typeof field.value !== 'string'))) {
      throw new Error('返回的追溯记录与本件不符或数据不完整，请重新提取。');
    }
    const {cards,issues} = result;
    summary.textContent = part + ' · ' + (cards.length ? '已提取 ' + cards.length + ' 条追溯记录' :
      issues.length ? '暂无可确认归属的追溯记录' : '未查到本件的追溯记录');
    if (issues.length) {
      const note = element('div',undefined,'findings'), list = element('ul');
      for (const issue of issues) list.append(element('li',issue));
      note.append(element('h3','待核实事项'),list);
      container.append(note);
    }
    cards.forEach((card,index) => container.append(traceRow(card,index === 0)));
  } catch (error) {
    if (request !== traceRequest) return;
    container.replaceChildren();
    summary.classList.add('trace-error');
    summary.textContent = part + ' · ' + error.message;
  } finally {
    if (request === traceRequest) { traceLoading = false; syncControls(); }
  }
}

async function run(action) {
  if (busy) return;
  busy = true;
  syncControls();
  tell();
  try { await action(); }
  catch (error) {
    if (error.kfuCheck) {
      kfuConflict = error.kfuCheck;
      readonlyPreview = null;
      renderRecords();
    }
    tell(error.message, true);
  }
  finally { busy = false; syncControls(); }
}

function dateLabel(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN', { hour12: false });
}

function displayValue(value) {
  if (value === null || value === undefined) return '未填写';
  if (value === '') return '空字符串';
  return String(value);
}

function storedValue(row) {
  return displayValue(Object.hasOwn(row, 'storedValue') ? row.storedValue : row.value);
}

function issueLabel(issue) {
  return typeof issue === 'string' ? issue : issue?.message || issue?.label || JSON.stringify(issue);
}

function appendGroups(section, groups, title, className) {
  if (!groups?.length) return;
  const box = element('div', undefined, className);
  box.append(element('h4', title));
  const list = element('ul');
  for (const group of groups) {
    const item = element('li');
    item.append(element('strong', group.label + '（' + group.count + ' 条）'), document.createTextNode('　' + group.reason));
    list.append(item);
  }
  box.append(list);
  section.append(box);
}

function certificateTable(records, checked = false, title = '待核验的产品合格证') {
  const box = element('section', undefined, checked ? 'certificate-checks' : 'certificate-plan');
  box.append(element('h4', checked ? '合格证核验结果' : title));
  const table = element('table');
  const header = table.createTHead().insertRow();
  const fields = ['合格证表单标识', '零部件号', ...(checked ? ['右码实读质量编号', '核验状态', '核验说明'] : ['当前质量编号'])];
  for (const field of fields) {
    const th = element('th', field);
    th.scope = 'col';
    header.append(th);
  }
  const body = table.createTBody();
  for (const record of records) {
    const row = body.insertRow();
    const idCell = row.insertCell();
    idCell.append(element('div', record.rcId || record.id || '未提供'));
    if (record.rcId && record.id && record.rcId !== record.id) idCell.append(element('div', record.id, 'record-id'));
    row.insertCell().textContent = displayValue(record.component);
    if (checked) {
      row.insertCell().textContent = record.read === false || record.quality == null ? '未读到' : displayValue(record.quality);
      const checkStatus = record.verified === true ? '已核验' : record.deferred ? '延后核验' : '待核验';
      row.insertCell().append(badge(checkStatus, record.verified === true ? 'good' : 'warn'));
      row.insertCell().textContent = record.message || '暂无核验说明。';
    } else {
      row.insertCell().textContent = displayValue(record.quality);
    }
  }
  box.append(table);
  return box;
}

function appendRelatedEvidence(section, domain, op, preview) {
  appendGroups(section, domain.preserved, (op || preview) ? '保留原值' : '留存记录', 'preserved');
  appendGroups(section, domain.findings, preview ? '待核实线索（不计入拟改字段）' : op ? '未确证线索（不计入调整范围）' : '未确证线索', 'findings');
  if (!domain.certificates?.length) return;
  if (op?.certificateChecks?.length) {
    const plan = element('details', undefined, 'certificate-archive');
    plan.append(element('summary', '查看预览时的合格证清单（' + domain.certificates.length + ' 张）'), certificateTable(domain.certificates));
    section.append(plan);
  } else {
    const box = certificateTable(domain.certificates, false, op || preview ? '待核验的产品合格证' : '关联的产品合格证');
    if (preview) {
      box.append(element('p', '表中列出在办原表的质量编号。实际改号后，由办理人从在办原表逐张重新导出合格证，扫描组合码核对目标质量编号。', 'domain-note'));
    }
    section.append(box);
  }
}

function domainTable(domain, op, preview) {
  const section = element('div', undefined, 'domain');
  const heading = element('div', undefined, 'domain-heading');
  const rows = domain.rows || [];
  heading.append(element('h3', systemNames[domain.name] || domain.name));
  const counts = element('div', undefined, 'domain-counts');
  if (preview) {
    const countsByAction = {change:0, unchanged:0, review:0};
    for (const row of rows) countsByAction[row.action]++;
    counts.append(domain.unavailable ? badge('本次读取失败', 'bad') : element('span',
      '拟改 ' + countsByAction.change + ' 项　·　已是目标值 ' + countsByAction.unchanged + ' 项　·　待核实 ' + countsByAction.review + ' 项'));
  } else if (op) {
    const alreadyAtTarget = rows.filter(row => row.value === op.target).length;
    const estimate = '预览时预计改写 ' + (rows.length - alreadyAtTarget) + ' 条，已有 ' + alreadyAtTarget + ' 条达到目标（仅核对）';
    counts.append(element('span', estimate), badge(statusNames[domain.status] || domain.status, statusColors[domain.status]));
  } else {
    counts.append(element('span', '字段明细 ' + rows.length + ' 条'));
  }
  heading.append(counts);
  section.append(heading);
  for (const issue of domain.issues || []) section.append(element('p', issueLabel(issue), 'domain-note issue'));
  if (domain.error) section.append(element('p', domain.error, 'domain-note issue'));
  const after = new Map((domain.after || []).map(row => [row.id, row]));
  const originals = new Set(rows.map(row => row.id));
  const extras = (domain.after || []).filter(row => !originals.has(row.id));
  if (!rows.length && !extras.length) {
    section.append(element('p', domain.unavailable ? '本次未取得此系统的明细。' : op || preview ? '本次未列出可调整的记录。' : '未查到关联字段明细。', 'domain-note'));
    appendRelatedEvidence(section, domain, op, preview);
    return section;
  }
  const table = element('table', undefined, preview ? 'adjustments preview-fields' : 'adjustments');
  const headRow = table.createTHead().insertRow();
  const viewer = scopedDesk() && !op;
  const headers = preview ? ['来源表 / 字段', '单据 / 记录标识', '当前字段值', '拟调整为', '预览结果'] : viewer ? ['来源表 / 字段', '单据 / 记录标识', '当前字段值'] :
    op ? ['单据 / 记录标识', '预览原值', '拟写入值', '最近回读值'] : ['单据 / 记录标识', '当前字段值'];
  headers.forEach((title, i) => {
    const th = element('th', title);
    th.scope = 'col';
    if (!preview && i === 0) th.style.width = viewer ? '38%' : op ? '40%' : '60%';
    if (!preview && viewer && i === 1) th.style.width = '40%';
    headRow.append(th);
  });
  const tbody = table.createTBody();
  for (const row of [...rows, ...extras]) {
    const tr = tbody.insertRow();
    if (viewer) {
      const fields = {u8:'dbo.mom_orderdetail.Define29', kfu:'dbo.momorderdetail.质量编号'};
      tr.insertCell().textContent = fields[domain.name] || row.label || '未提供';
    }
    const idCell = tr.insertCell();
    const origin = row.sourceLocation;
    if (!viewer || domain.name !== 'qinzhe') idCell.append(element('div', row.label || row.id));
    if (origin?.instance && origin.row != null) {
      const details = element('details', undefined, 'record-origin');
      details.append(element('summary', '表单 ' + origin.instance + ' · 第 ' + origin.row + ' 行'));
      if (origin.partFields?.length) details.append(element('div', '匹配零件的字段　' + origin.partFields.join('、')));
      if (origin.operation) details.append(element('div', '关联工序工时明细主键　' + origin.operation));
      if (origin.workItem) details.append(element('div', '在办工作项　' + origin.workItem));
      details.append(element('div', row.id, 'record-id'));
      idCell.append(details);
    } else if (viewer && row.headerId && row.detailId) {
      idCell.append(element('div', '生产单内码 ' + row.headerId + '　明细内码 ' + row.detailId, 'record-id'));
    } else if (row.label && row.id !== row.label) idCell.append(element('div', row.id, 'record-id'));
    const composite = typeof row.prefix === 'string' && Object.hasOwn(row, 'storedValue');
    if (composite) idCell.append(element('div', '组合字段，保留前缀「' + row.prefix + '」。', 'record-note'));
    if (row.note) {
      const note = viewer && domain.name === 'kfu' ? row.note.replace('本次调整只写质量编号，', '') : row.note;
      idCell.append(element('div', note, 'record-note'));
    }
    const included = originals.has(row.id);
    const cells = preview ? [displayValue(row.before), displayValue(row.after)] : op
      ? [included ? storedValue(row) : '预览中无此行', included ? (composite ? row.prefix : '') + op.target : '无预览目标值',
        after.has(row.id) ? storedValue(after.get(row.id)) : '暂无回读值']
      : [storedValue(row)];
    cells.forEach(value => { const td = tr.insertCell(); td.textContent = value; td.className = 'quality-value'; });
    if (preview) {
      const label = row.action === 'change' ? '拟改' : row.action === 'unchanged' ? '已是目标值' : '待核实';
      tr.insertCell().append(badge(label, row.action === 'review' ? 'warn' : row.action === 'change' ? 'good' : ''));
    }
  }
  section.append(table);
  appendRelatedEvidence(section, domain, op, preview);
  return section;
}

function salesSource(reference) {
  const section = element('section', undefined, 'sales-source');
  section.append(element('h3', '销售订单来源（只读）'));
  if (reference.status === 'linked') {
    const fields = element('dl');
    const salesLine = reference.salesLineNo == null ? reference.salesOrder : reference.salesOrder + '（第 ' + reference.salesLineNo + ' 行）';
    for (const [label, value] of [['销售订单号', salesLine], ['销售行标识', reference.salesDetailId],
      ['存货编码', reference.inventoryCode], ['销售质量编号', reference.quality]]) {
      const field = element('div');
      field.append(element('dt', label), element('dd', displayValue(value)));
      fields.append(field);
    }
    section.append(fields, element('p', '销售质量编号供核对来源，子件可按实际批次使用不同编号。', 'domain-note'));
  } else {
    const statuses = { unlinked: '未关联销售明细。', unavailable: '暂未取得销售来源。', ambiguous: '销售来源未能唯一确定。' };
    section.append(element('p', statuses[reference.status] || '暂无销售来源信息。', 'domain-note'));
  }
  return section;
}

function currentQualities(domains) {
  const section = element('section', undefined, 'lookup-qualities');
  section.append(element('h3', '生产质量编号现值'));
  const columns = element('dl');
  for (const [name, label] of Object.entries(systemNames)) {
    const domain = domains.find(item => item.name === name);
    const group = element('div');
    group.append(element('dt', label));
    const values = element('dd');
    const distinct = new Set((domain?.rows || []).map(row => row.value));
    if (distinct.size) {
      for (const value of distinct) values.append(element('span', value === undefined ? '未提供字段值' : displayValue(value)));
    } else {
      const empty = !domain || domain.unavailable ? '本次未能读取' : domain.issues?.length ? '本次未取得字段值' : '未查到关联字段';
      values.append(element('span', empty));
    }
    group.append(values);
    columns.append(group);
  }
  section.append(columns);
  return section;
}

function clearExportResult() {
  $('export-result').replaceChildren();
  $('export-result').hidden = true;
}

function manualFeedback(message = '', failed = false) {
  const box = $('manual-feedback');
  box.textContent = message;
  box.classList.toggle('error', failed);
  box.hidden = !message;
}

function manualEvidence(entry, operationId, label) {
  const details = element('details', undefined, 'manual-entry');
  details.append(element('summary', entry.instance + '　' + label + '　' + (entry.operator || '') + '　' + dateLabel(entry.checkedAt)));
  if (entry.registeredBy || entry.registeredAt) details.append(element('p', '登记人　' + displayValue(entry.registeredBy) + '　·　登记时间　' + dateLabel(entry.registeredAt)));
  details.append(element('p', '普通零件码　' + displayValue(entry.ordinaryPart ?? entry.part) + '　·　合格证组合码　零部件号 ' +
    displayValue(entry.component) + '　质量编号 ' + displayValue(entry.quality)));
  details.append(element('p', '普通码图片标识　' + displayValue(entry.ordinaryPictureId) + '　·　组合码图片标识　' + displayValue(entry.qualityPictureId)));
  details.append(element('p', '导出目录　' + displayValue(entry.directory)));
  const table = element('table');
  const head = table.createTHead().insertRow();
  for (const title of ['码图', '查看留存图片', 'SHA-256']) {
    const th = element('th', title);
    th.scope = 'col';
    head.append(th);
  }
  const body = table.createTBody();
  for (const image of entry.images || []) {
    const row = body.insertRow();
    row.insertCell().textContent = displayValue(image.role);
    const cell = row.insertCell();
    if (typeof image.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(image.sha256)) {
      const link = element('a', image.fileName || '查看图片');
      const evidencePart = environment?.writeScope === 'selected-part' ? encodeURIComponent(operation.part) + '/' : '';
      link.href = (managedDesk() ? '/api/platform/evidence/' + evidencePart + encodeURIComponent(operationId) + '/' :
        '/api/operations/' + encodeURIComponent(operationId) + '/evidence/') + image.sha256.toLowerCase();
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      cell.append(link);
    } else cell.textContent = displayValue(image.fileName);
    row.insertCell().append(element('code', displayValue(image.sha256)));
  }
  details.append(table);
  return details;
}

function manualAudit(op) {
  const record = op.manualVerification;
  const section = element('section', undefined, 'manual-audit');
  section.append(element('h3', '人工核验办结记录'),
    element('p', '办理人　' + displayValue(record.operator) + '　·　办结时间　' + dateLabel(record.at), 'domain-note'));
  if (record.confirmedFresh === true) section.append(element('p', '办理人已确认改号后从在办原表重新导出全部合格证。', 'domain-note'));
  const counts = (record.domains || []).map(domain => {
    const n = Array.isArray(domain.rows) ? domain.rows.length : domain.rows;
    return (systemNames[domain.name] || domain.name) + ' ' + (Number.isInteger(n) ? n + ' 条' : '未记录条数');
  });
  section.append(element('p', '办结时回读　' + (counts.join('　·　') || '未记录'), 'domain-note'));
  for (const evidence of record.certificates || []) section.append(manualEvidence(evidence, op.id, '办结证据'));
  return section;
}

function exportEligible() {
  return operation?.status === 'certificate_pending' && operation.sqlVerifiedAt && operationAction() === 'verify';
}

function updateExportForm() {
  const form = $('export-form');
  const select = $('export-instance');
  const id = operation?.id || '';
  if (form.dataset.operationId !== id) {
    form.dataset.operationId = id;
    select.replaceChildren();
    $('export-directory').value = '';
    clearExportResult();
    manualFeedback();
  }
  $('confirm-fresh').checked = false;
  form.hidden = !exportEligible();
  if (form.hidden) {
    clearExportResult();
    return;
  }
  const certs = operation.domains.find(domain => domain.name === 'qinzhe')?.certificates || [];
  const previous = select.value;
  const options = certs.filter(cert => cert.rcId && cert.part === operation.part).map(cert => new Option(
    cert.component ? cert.rcId + '　' + cert.component : cert.rcId, cert.rcId
  ));
  select.replaceChildren(new Option(options.length ? '选择合格证' : '未列出合格证', ''), ...options);
  if (previous && options.some(option => option.value === previous)) select.value = previous;
  else {
    if (options.length === 1) select.value = options[0].value;
    clearExportResult();
  }

  const progress = $('manual-progress');
  const registered = operation.manualExports || [];
  const list = [];
  let covered = 0;
  for (const cert of certs) {
    const evidence = registered.find(entry => entry.instance === cert.rcId && entry.part === operation.part &&
      cert.part === operation.part && entry.component === cert.component && entry.quality === operation.target);
    if (evidence) {
      covered++;
      list.push(manualEvidence(evidence, id, '已登记'));
    } else list.push(element('p', (cert.rcId || '缺少表单标识') + '　待登记', 'manual-entry'));
  }
  progress.dataset.covered = String(covered > 0 && covered === certs.length && new Set(certs.map(c => c.rcId)).size === covered);
  progress.replaceChildren(element('h4', '合格证登记进度　' + covered + ' / ' + certs.length + ' 张'), ...list);
}

function showExportResult(instance, result) {
  const box = $('export-result');
  const table = element('table');
  const header = table.createTHead().insertRow();
  for (const title of ['导出右码质量编号', '数据库质量编号', '调整目标', '与目标比较']) {
    const th = element('th', title);
    th.scope = 'col';
    header.append(th);
  }
  const row = table.createTBody().insertRow();
  const comparison = result.matchesTarget === true ? '已确认一致' : result.matchesTarget === false ? '未确认一致' : '未能比较';
  for (const value of [result.exportQuality ?? '未读到', result.databaseQuality, result.target, comparison]) {
    row.insertCell().textContent = displayValue(value);
  }
  box.replaceChildren(element('h4', '本次导出 · ' + instance), table);
  if (result.message) box.append(element('p', result.message, 'domain-note'));
  box.append(element('p', '调整单状态未变，仍为“待核验合格证”。', 'domain-note'));
  box.hidden = false;
}

function renderHistory() {
  const list = $('history');
  list.replaceChildren();
  if (!history.length) list.append(element('div', '本工作台暂无调整记录。', 'empty'));
  for (const item of history) {
    const button = element('button', undefined, 'history-item');
    button.type = 'button';
    button.setAttribute('aria-current', String(item.id === operation?.id));
    const title = element('div', undefined, 'history-title');
    title.append(element('strong', item.part), badge(statusNames[item.status] || item.status, statusColors[item.status]));
    const timestamp = element('time', dateLabel(item.createdAt));
    if (item.createdAt) timestamp.dateTime = item.createdAt;
    button.append(title, element('p', '目标质量编号　' + item.target), timestamp);
    button.addEventListener('click', () => run(async () => {
      showOperation(await readOperation(item));
    }));
    list.append(button);
  }
  syncControls();
}

async function refreshHistory() {
  if (!environment || (environment.lookupOnly && !managedDesk())) return;
  const part = $('part').value.trim();
  if (managedDesk() && !writeScopeIncludes(part)) return;
  try {
    const result = managedDesk() ? await api('platform/operations',{part}) : await api('operations');
    if (managedDesk() && part !== $('part').value.trim()) return;
    if (!Array.isArray(result.operations) || (managedDesk() && result.operations.some(item=>item.part !== part || !item.id)))
      throw new Error('返回的调整记录与当前零件不一致。');
    history = result.operations;
    renderHistory();
  } catch (error) {
    $('history').replaceChildren(element('div', '调整记录加载失败。' + error.message, 'empty'));
  }
}

function renderRecords() {
  const source = readonlyPreview || operation || lookup;
  if (environment?.previewScope === 'selected-part') {
    $('platform-link').href = source?.part ? '/platform.html#catalog/' + encodeURIComponent(source.part) : '/platform.html';
  }
  if (managedDesk()) {
    const part = $('part').value.trim();
    $('history-heading').textContent = writeScopeIncludes(part) ? part + ' 的调整记录' : '调整记录';
    showWriteAccess();
  }
  const results = $('domains');
  const action = $('execute-button');
  const state = operation?.status;
  $('results-heading').textContent = readonlyPreview ? '改号预览 · ' + readonlyPreview.part :
    operation ? (managedDesk() ? '调整记录 · ' + operation.part : '调整单据') : selectableLookup() && lookup ? '关联记录 · ' + lookup.part : '关联记录';
  $('results-context').textContent = source ? '零件编号　' + source.part + (operation ? '　·　单据 ' + operation.id : '') : '';
  $('results-context').hidden = !source || (scopedDesk() && !operation);
  $('result-badge').hidden = !operation;
  $('result-badge').textContent = statusNames[state] || '';
  $('result-badge').className = 'badge ' + (statusColors[state] || '');
  $('show-current').hidden = !readonlyPreview;
  $('save-preview').hidden = !canSavePreview();
  $('stage-write').hidden = !writablePreview();
  $('stage-write').textContent = readonlyPreview?.recovery ? '按新范围继续原目标' : '办理改号';
  if (scopedDesk()) {
    const time = $('query-time');
    time.hidden = !source?.queriedAt;
    if (source?.queriedAt) {
      time.dateTime = source.queriedAt;
      time.textContent = (readonlyPreview ? '预览读取时间　' : '本次查询完成时间　') + dateLabel(source.queriedAt);
    }
  }
  results.replaceChildren();
  if (source) {
    if (readonlyPreview) {
      const summary = element('section', undefined, 'preview-summary');
      summary.append(element('h3', '目标质量编号　' + readonlyPreview.target),
        element('p', '本次仅读取正式数据。下表按单据列出关联字段；销售订单仅供追溯来源。', 'domain-note'));
      if (readonlyPreview.status === 'needs_review') {
        summary.append(element('p', '预览范围待核实，请查看各系统的读取情况和记录说明。', 'domain-note issue'));
      }
      if (readonlyPreview.savedId) summary.append(element('p', '已存入中台预览记录　' + readonlyPreview.savedId, 'domain-note'));
      results.append(summary);
    } else if (scopedDesk() && !operation) {
      const summary = element('div', undefined, 'lookup-overview');
      if (lookup?.salesReference) summary.append(salesSource(lookup.salesReference));
      summary.append(currentQualities(source.domains));
      results.append(summary);
    } else if (!operation && lookup?.salesReference) results.append(salesSource(lookup.salesReference));
    results.append(kfuCheckUI.render(displayedKfuCheck(source)));
    for (const domain of source.domains) results.append(domainTable(domain, operation, readonlyPreview));
    if (state === 'complete' && operation.manualVerification?.method === 'client_export') results.append(manualAudit(operation));
    else if (operation?.certificateChecks?.length) results.append(certificateTable(operation.certificateChecks, true));
    if (!source.domains.length) results.append(element('div', '查询未返回系统记录。', 'empty'));
  } else {
    results.append(element('div', selectableLookup() ? '请输入完整的 SC 零件编号并查询。' : '查询批次后，可在这里核对各系统的原值。', 'empty'));
  }
  $('preview-form').hidden = scopedDesk() ? !canPreviewPart() : !lookup || !!operation || !lookup.domains.some(domain => domain.rows?.length);
  $('operation-actions').hidden = !operation;
  updateExportForm();
  if (operation) {
    const deferred = operation.certificateChecks?.filter(check => check.deferred).length || 0;
    const descriptions = {
      preview: deferred
        ? '本次有 ' + deferred + ' 张在办合格证的源图未实读。确认执行后，预览中的业务字段及在办合格证的质量编号将一并调整。若仍未读回右码并核对新编号，整单将保持“待核验合格证”。'
        : '确认后将按此预览执行。',
      running: '请刷新单据查看执行结果。',
      partial: '已有部分系统完成，请核对各系统状态后重试。',
      failed: '请核对失败原因后重试。', conflict: '数据已变化，请重新查询此批次并生成预览。',
      blocked: '请核对各系统提示，处理后重新查询并预览。', complete: '各系统已完成，请核对回读结果。',
      certificate_pending: '各系统调整已提交。可重新读取合格证，或逐张登记改号后的客户端导出文件并人工核验办结。'
    };
    const nextAction = operationAction();
    const checkOnly = nextAction === 'verify';
    const executable = checkOnly || nextAction === 'execute';
    action.hidden = !executable;
    action.textContent = checkOnly ? (managedDesk() ? '重新回读三库' : '重新读取合格证') : state === 'preview' ? '确认执行' : '重试未完成的系统';
    $('requery').hidden = checkOnly;
    const writeHint = executable && !checkOnly && !canWritePart(operation.part) ? '当前无法写入此零件，请核对写入权限。' : '';
    let instruction = nextAction === 'requery' ? descriptions.conflict : checkOnly ? descriptions.certificate_pending : descriptions[state];
    if (managedDesk() && checkOnly) instruction = operation.status === 'certificate_pending' ?
      '三库已回读。请逐张登记从勤哲在办原表重新导出的双码图片，再按人工核验办结。' :
      '三个系统已分别确认提交。请重新回读三库，核对本件的字段范围和目标值。';
    if (operation.supersededBy) instruction = '后续调整单　' + operation.supersededBy;
    $('operation-summary').textContent = ['目标质量编号　' + operation.target + '。', operation.message, writeHint, instruction].filter(Boolean).join(' ');
  }
  syncControls();
}

function showOperation(item) {
  clearTrace();
  clearConfirmation();
  kfuConflict = null;
  readonlyPreview = null;
  operation = item;
  lookup = null;
  $('target').value = '';
  $('part').value = item.part;
  $('sample-hint').hidden = true;
  renderRecords();
  renderHistory();
}
async function readOperation(item) {
  if (!managedDesk()) return api('operations/' + encodeURIComponent(item.id));
  const result = await api('platform/operation',{part:item.part,id:item.id});
  if (result.part !== item.part || result.id !== item.id || result.target !== item.target)
    throw new Error('返回的调整记录与所选单据不一致。');
  if (environment.writeScope === 'selected-part' && partWriteAccess?.part !== item.part) {
    partWriteAccess = await api('platform/write-access',{part:item.part}).catch(()=>null);
  }
  return result;
}

async function loadPart(part) {
  if (!part) throw new Error('请填写完整的勤哲零件编号。');
  const viewer = scopedDesk();
  if (viewer && !validPart(part)) throw new Error('请输入一个完整的 SC 零件编号，SC 后仅可填写数字。');
  if (viewer && !selectableLookup() && part !== environment.part) throw new Error('此页面仅可查询当前授权零件。');
  lookup = null;
  operation = null;
  readonlyPreview = null;
  partWriteAccess = null;
  kfuConflict = null;
  clearConfirmation();
  $('target').value = '';
  renderRecords();
  if (!viewer) renderHistory();
  if (viewer) $('domains').replaceChildren(element('div', '正在读取 ' + part + ' 的销售来源和三库明细…', 'empty'));
  try {
    const result = await api('lookup', { part });
    if (selectableLookup() && $('part').value.trim() !== part) { renderRecords(); return; }
    if (viewer && result.part !== part) throw new Error('返回结果的零件编号与本次查询不一致。');
    lookup = result;
    if (result.writeAccess?.part === part) partWriteAccess = result.writeAccess;
    if (viewer && !lookup.queriedAt) lookup.queriedAt = new Date().toISOString();
  } catch (error) {
    if (selectableLookup() && $('part').value.trim() !== part) { renderRecords(); return; }
    if (viewer) $('domains').replaceChildren(element('div', '本次查询未取得结果，可重新查询。', 'empty'));
    throw error;
  }
  $('part').value = lookup.part;
  $('sample-hint').hidden = true;
  renderRecords();
  if (managedDesk() && !$('operation-history').hidden) await refreshHistory();
}

$('lookup-form').addEventListener('submit', event => {
  event.preventDefault();
  run(() => loadPart(scopedDesk() && !selectableLookup() ? environment.part : $('part').value.trim()));
});
$('trace-button').addEventListener('click',loadTrace);
$('close-trace').addEventListener('click',() => { clearTrace(); syncControls(); $('trace-button').focus(); });
$('part').addEventListener('input', () => {
  clearTrace();
  $('sample-hint').hidden = true;
  if (selectableLookup()) {
    lookup = null;
    operation = null;
    readonlyPreview = null;
    partWriteAccess = null;
    kfuConflict = null;
    clearConfirmation();
    $('target').value = '';
    if (managedDesk()) {
      history = [];
      renderHistory();
      $('operation-history').hidden = true;
      $('toggle-operations').setAttribute('aria-expanded','false');
    }
    tell();
    renderRecords();
    return;
  }
  const displayedPart = (operation || lookup)?.part;
  if (displayedPart !== $('part').value.trim()) $('confirm-fresh').checked = false;
  tell(displayedPart && displayedPart !== $('part').value.trim() ? '编号已编辑。请查询新批次，或恢复原编号后继续当前单据。' : '');
  syncControls();
});
$('target').addEventListener('input', () => {
  if (!scopedDesk()) return;
  clearConfirmation();
  tell();
  if (readonlyPreview) {
    readonlyPreview = null;
    renderRecords();
  } else syncControls();
});
$('show-current').addEventListener('click', () => {
  clearConfirmation();
  readonlyPreview = null;
  tell();
  renderRecords();
});
function clearConfirmation() {
  confirmation = null;
  if ($('write-dialog').open) $('write-dialog').close();
}
function showWriteDialog() {
  if (busy || !managedDesk()) return;
  const source = writablePreview() ? readonlyPreview : operation;
  if (!source || !canWritePart(source.part) || source.part !== $('part').value.trim()) return;
  if (source === operation && operationAction() !== 'execute') return;
  confirmation = {part:source.part,id:source.draftId || source.id,target:source.target};
  $('write-description').textContent = '零件 ' + source.part + ' 的目标质量编号为 ' + source.target + '。' +
    (source.recovery ? '新范围内的字段均为目标值。确认后将按本次范围接续原目标，重新核对三库及在办合格证。' :
    '确认后将按预览更新用友 U8、KFU 和勤哲，并逐系统回读。');
  $('confirm-write').textContent = source.recovery ? '确认接续核对' : '确认写入三套系统';
  $('write-counts').textContent = source.domains.map(d => systemNames[d.name] + '　' +
    (source === readonlyPreview ? d.rows.filter(r=>r.action === 'change').length : d.rows.filter(r=>r.value !== source.target).length) +
    ' 项').join('　·　') + '（预览时拟改）';
  syncControls();
  $('write-dialog').showModal();
  $('cancel-write').focus();
}
$('stage-write').addEventListener('click',showWriteDialog);
$('cancel-write').addEventListener('click',()=>$('write-dialog').close());
$('write-dialog').addEventListener('close',()=>{ confirmation=null; syncControls(); });
$('confirm-write-form').addEventListener('submit',event=>{
  event.preventDefault();
  const intent = confirmation;
  const source = writablePreview() ? readonlyPreview : operation;
  if (busy || !intent || !source || !canWritePart(intent.part) || intent.part !== $('part').value.trim() || source.part !== intent.part ||
      (source === operation && operationAction() !== 'execute') ||
      intent.id !== (source.draftId || source.id) || intent.target !== source.target) return;
  $('write-dialog').close();
  run(async()=>{
    tell('正在核对预览并执行调整。');
    try {
      const result = await api('platform/execute',{...intent,confirmedTarget:intent.target});
      if (result.id !== intent.id || result.part !== intent.part || result.target !== intent.target)
        throw new Error('执行回执与确认内容不一致，请刷新调整记录。');
      showOperation(result);
      tell();
    } catch (error) {
      try { showOperation(await readOperation(intent)); } catch { /* Refresh history after an uncertain response. */ }
      throw error;
    } finally { await refreshHistory(); }
  });
});
$('toggle-operations').addEventListener('click',()=>run(async()=>{
  const panel=$('operation-history');
  panel.hidden=!panel.hidden;
  $('toggle-operations').setAttribute('aria-expanded',String(!panel.hidden));
  if (!panel.hidden) await refreshHistory();
}));
$('save-preview').addEventListener('click', () => run(async () => {
  if (!canSavePreview()) throw new Error('请先生成当前零件及目标质量编号的预览。');
  const preview = readonlyPreview;
  const result = await api('platform/save', {part:preview.part,id:preview.draftId});
  if (!result.id) throw new Error('中台未返回预览记录号。');
  if (readonlyPreview !== preview) return;
  preview.savedId = result.id;
  renderRecords();
  tell('本次预览已保存到数据中台。');
}));
$('preview-form').addEventListener('submit', event => {
  event.preventDefault();
  run(async () => {
    if (!lookup || lookup.part !== $('part').value.trim()) throw new Error('请先查询当前输入的零件编号。');
    const target = $('target').value;
    if (!target.trim()) throw new Error('请填写新质量编号。');
    if (scopedDesk()) {
      if (!canPreviewPart()) throw new Error('当前零件未开放改号预览。');
      const part = lookup.part;
      readonlyPreview = null;
      renderRecords();
      tell('正在从正式环境读取 ' + part + ' 的改号预览…');
      const preview = await api('readonly-preview', {part, target});
      tell();
      if (!canPreviewPart() || lookup.part !== part || $('target').value !== target) return;
      if (preview.part !== part || preview.target !== target) throw new Error('预览返回的零件编号或目标质量编号与本次输入不一致。');
      if (!['preview','needs_review'].includes(preview.status) || !Array.isArray(preview.domains) ||
          preview.domains.length !== 3 || !Object.keys(systemNames).every(name => preview.domains.some(domain => domain.name === name))) {
        throw new Error('未取得完整的三系统预览结果，请重新预览。');
      }
      kfuConflict = null;
      readonlyPreview = preview;
      renderRecords();
      return;
    }
    showOperation(await api('preview', { part: lookup.part, target }));
    await refreshHistory();
  });
});
$('execute-button').addEventListener('click', () => {
  if (managedDesk()) {
    if (operationAction() === 'verify') {
      run(async()=>{
        const result = await api('platform/recheck',{part:operation.part,id:operation.id});
        if (result.id !== operation.id || result.part !== operation.part || result.target !== operation.target)
          throw new Error('回读结果与当前调整记录不一致。');
        showOperation(result);
        await refreshHistory();
      });
    } else showWriteDialog();
    return;
  }
  run(async () => {
    const action = operationAction();
    if (action !== 'verify' && !(action === 'execute' && environment?.writeEnabled)) throw new Error('当前无法执行调整。');
    if (operation.part !== $('part').value.trim()) throw new Error('当前输入与预览的批次不一致，请先查询。');
    const path = 'operations/' + encodeURIComponent(operation.id);
    try {
      showOperation(await api(path + '/execute', {}));
    } catch (error) {
      try { showOperation(await api(path)); }
      catch { /* Keep the last known state until the user can refresh. */ }
      await refreshHistory();
      throw error;
    }
    await refreshHistory();
  });
});
$('refresh-operation').addEventListener('click', () => run(async () => {
  showOperation(await readOperation(operation));
  await refreshHistory();
}));
$('requery').addEventListener('click', () => run(() => loadPart(operation.part)));
$('refresh-history').addEventListener('click', () => run(refreshHistory));
function exportInputChanged() {
  clearExportResult();
  manualFeedback();
  $('confirm-fresh').checked = false;
  syncControls();
}
$('export-directory').addEventListener('input', exportInputChanged);
$('export-instance').addEventListener('change', exportInputChanged);
$('confirm-fresh').addEventListener('change', syncControls);

function exportOperationPath() {
  if (!exportEligible() || operation.part !== $('part').value.trim()) throw new Error('请先打开当前零件的待核验合格证单据。');
  return 'operations/' + encodeURIComponent(operation.id);
}
function requestEvidence(action,data) {
  const path = exportOperationPath();
  if (managedDesk()) return api('platform/' + action,{part:operation.part,id:operation.id,...data});
  return api(path + '/' + action,data);
}

function exportSelection() {
  const instance = $('export-instance').value;
  const directory = $('export-directory').value;
  if (!instance || !directory.trim()) throw new Error('请选择合格证并填写本机导出目录。');
  return {instance, directory};
}

$('export-form').addEventListener('submit', event => {
  event.preventDefault();
  run(async () => {
    const selection = exportSelection();
    clearExportResult();
    manualFeedback();
    const result = await requestEvidence('check-export', selection);
    showExportResult(selection.instance, result);
  });
});

async function submitManualEvidence(finalize) {
  const matchingOperation = operation;
  if (finalize && (!$('confirm-fresh').checked || $('manual-progress').dataset.covered !== 'true')) {
    throw new Error('请逐张登记合格证，并确认已从改号后的在办原表重新导出。');
  }
  const body = finalize ? {confirmedFresh:true} : exportSelection();
  $('confirm-fresh').checked = false;
  clearExportResult();
  manualFeedback();
  try {
    showOperation(await requestEvidence(finalize ? 'manual-complete' : 'record-export',body));
  } catch (error) {
    try { showOperation(await readOperation(matchingOperation)); } catch { /* The operator can refresh the last known state. */ }
    manualFeedback(error.message, true);
    await refreshHistory();
    throw error;
  }
  await refreshHistory();
  if (finalize && operation.status === 'complete') document.querySelector('.manual-audit')?.scrollIntoView({block:'center'});
  else if (finalize) manualFeedback(operation.message || '尚未办结，请核对单据状态。', true);
  else manualFeedback(body.instance + ' 的导出证据已登记。');
}
$('record-export').addEventListener('click', () => run(() => submitManualEvidence(false)));
$('manual-complete').addEventListener('click', () => run(() => submitManualEvidence(true)));

function showWriteAccess() {
  const container = $('write-access');
  const selected = environment.writeScope === 'selected-part';
  const part = (operation || lookup)?.part;
  const access = selected ? (partWriteAccess?.part === part ? partWriteAccess : null) : environment.writeAccess;
  const held = kfuCheckUI.blocks(displayedKfuCheck());
  if (selected) {
    $('write-state').textContent = !part ? '正式 · 按零件核对权限' : held ? '正式 · 需核实 KFU 来源' :
      canWritePart(part) ? '正式 · 本件可改号' : '正式 · 本件可查询';
  }
  if (selected ? !part || canWritePart(part) : environment.writeEnabled) { container.hidden = true; return; }
  const domains = access?.domains ?? [];
  const missing = domains.filter(domain=>!domain.allowed && (!held || domain.name !== 'kfu' ||
    domain.fields.some(f=>!f.read || !f.update || !f.writableDatabase)));
  if (held && !missing.length && !access?.reason) { container.hidden = true; return; }
  const names = missing.map(d=>systemNames[d.name]).join('、');
  container.replaceChildren(element('strong',names ? names + ' 的改号权限尚未通过核对。' : '三库改号权限尚未核实。'),
    document.createTextNode(selected ? '当前可查询和预览。权限调整后，请重新查询该零件。' : '当前可查询和预览。权限调整后刷新页面可重新核对。'));
  if (access?.reason) container.append(element('p',access.reason));
  if (missing.length) {
    const details = element('details'), list = element('ul');
    details.append(element('summary','查看需要核对的字段权限'),list);
    for (const domain of missing) {
      const fields = domain.fields.filter(f=>!f.read || !f.update || !f.writableDatabase);
      if (!fields.length) list.append(element('li',systemNames[domain.name] + ' 的本件归属或字段范围待核实。'));
      for (const f of fields) {
        const reasons = [!f.read && '缺少读取权限',!f.update && '缺少更新权限',!f.writableDatabase && '数据库未开放写入'].filter(Boolean);
        list.append(element('li',systemNames[domain.name] + '　' + f.table + '.' + f.field + '　' + reasons.join('，')));
      }
    }
    container.append(details);
  }
  container.hidden = false;
}

async function start() {
  await run(async () => {
    try {
      environment = await api('status');
      deskSession.configure(environment);
      if (environment.authRequired && !environment.authenticated) return;
      $('trace-button').hidden = environment.traceFields !== true;
      $('transfer-link').hidden = environment.transferCorrection !== true;
      $('platform-link').hidden = environment.platform !== true;
      if (scopedDesk()) {
        document.body.classList.add('lookup-only');
        $('part').readOnly = !selectableLookup();
        const requestedPart = location.hash.slice(1);
        $('part').value = environment.part || (selectableLookup() && validPart(requestedPart) ? requestedPart : '');
        $('mode').textContent = 'SQL Server';
        $('write-state').textContent = '正式只读';
        document.title = '质量编号查询 · 数据中台';
        document.querySelector('.intro h1').textContent = '质量编号查询';
        document.querySelector('.intro p').textContent = selectableLookup() ? '输入勤哲零件编号，核对销售来源和用友、KFU、勤哲当前记录。' :
          '核对指定零件的销售来源和用友、KFU、勤哲当前记录。';
        $('query-heading').textContent = '本次查询';
        $('lookup-button').textContent = selectableLookup() ? '查询零件' : '重新实时查询';
        if (environment.previewPart || environment.previewScope === 'selected-part') {
          document.querySelector('.query-panel').append($('preview-form'));
          $('target').placeholder = '输入项目管理部指定的新号';
          $('preview-button').textContent = '预览改号';
        }
        if (managedDesk()) {
          $('write-state').textContent = environment.writeEnabled ? '正式 · 允许改号' : '正式 · 写入待授权';
          document.title = '质量编号调整 · 数据中台';
          document.querySelector('.intro h1').textContent = '质量编号调整';
          document.querySelector('.intro p').textContent = environment.writeScope === 'selected-part' ?
            '输入勤哲零件编号，逐张核对关联单据的现值和新值，确认后写入用友、KFU 和勤哲。' :
            '按零件核对三套系统。本次改号办理零件为 ' + environment.writePart + '。';
          $('toggle-operations').hidden = false;
          document.querySelector('.query-panel').after($('operation-history'));
          document.querySelector("label[for='export-directory']").textContent = '导出子目录名';
          $('export-directory').placeholder = '例如 本次导出01';
          document.querySelector('#export-form > .domain-note').textContent =
            '请从在办原表把两张二维码 PNG 导出到 %LOCALAPPDATA%\\Infomat\\quality-platform\\exports 下的独立子目录，然后填写该子目录名。';
        }
        if (environment.part) await loadPart(environment.part);
        else renderRecords();
        return;
      }
      document.querySelector('.history-panel').hidden = false;
      $('mode').textContent = environment.mode === 'isolated' ? '本机隔离演示' : 'SQL Server';
      $('write-state').textContent = environment.writeEnabled ? '允许执行调整' : '只读';
      if (environment.mode === 'isolated' && !$('part').value) {
        $('part').value = 'SC90000000012';
        $('sample-hint').hidden = false;
      }
    } catch (error) {
      if (!environment) $('mode').textContent = '环境状态未知';
      tell(error.message, true);
      return;
    }
    await refreshHistory();
    renderRecords();
  });
}
start();
