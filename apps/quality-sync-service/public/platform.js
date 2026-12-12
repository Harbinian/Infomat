'use strict';

const byId = id => document.getElementById(id);
const sourceNames = new Map([['u8','用友 U8'],['kfu','KFU'],['qinzhe','勤哲']]);
const outcomes = new Map([['change','拟改'],['unchanged','已是目标值'],['review','待核实']]);
let scope = '';
let selectPart = false;
let selectedSource = '';
let detailRequest = 0;
let historyLoaded = false;
let historyRequest = 0;

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function message(text, error = false) {
  const p = node('p',text,error ? 'feedback error' : 'empty');
  p.setAttribute('role',error ? 'alert' : 'status');
  return p;
}

function valueText(value) {
  if (value == null) return '未填写';
  return value === '' ? '空字符串' : String(value);
}

function timeText(iso) {
  const date = new Date(iso);
  return iso && Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN',{hour12:false}) : '未记录';
}

async function read(path, body) {
  const options = body === undefined ? {} : {
    method:'POST', headers:{'Content-Type':'application/json','X-Requested-With':'quality-sync'},body:JSON.stringify(body),
  };
  let response;
  try { response = await fetch('/api/'+path,{...options,cache:'no-store'}); }
  catch { throw new Error('无法连接平台，请稍后重试。'); }
  deskSession.check(response);
  const data = await response.json().catch(()=>null);
  if (!response.ok || data == null) throw new Error(data?.error || '未取得有效的平台数据（HTTP '+response.status+'）。');
  return data;
}

function makeTable(headings, className) {
  const table = node('table',undefined,className);
  const row = table.createTHead().insertRow();
  for (const heading of headings) {
    const th = node('th',heading);
    th.scope = 'col';
    row.append(th);
  }
  table.createTBody();
  return table;
}

function renderCatalog(data) {
  const host = byId('catalog-content');
  if (!Array.isArray(data.sources) || !Array.isArray(data.fields) || !Array.isArray(data.rules))
    throw new Error('平台返回的字段目录不完整。');
  if (!data.sources.length) return host.replaceChildren(message('当前目录尚未登记来源系统。'));
  const layout = node('div',undefined,'catalog-layout');
  const picker = node('nav',undefined,'source-picker');
  picker.setAttribute('aria-label','来源系统');
  const pane = node('div',undefined,'catalog-data');
  const buttons = new Map();
  function show(source) {
    selectedSource = source.id;
    for (const [id,button] of buttons) button.setAttribute('aria-current',id === source.id ? 'true' : 'false');
    pane.replaceChildren(node('h3',source.name+'关联规则'));
    const rules = data.rules.filter(rule=>rule.sourceId === source.id);
    if (rules.length) {
      const list = node('ul');
      for (const rule of rules) list.append(node('li',rule.description));
      pane.append(list);
    } else pane.append(node('p','尚未登记关联规则。','domain-note'));
    const fields = data.fields.filter(field=>field.sourceId === source.id);
    pane.append(node('h3','已登记字段（'+fields.length+'）'));
    if (!fields.length) return pane.append(node('p','尚未登记字段。','domain-note'));
    const table = makeTable(['业务表','字段及用途','关联字段','定位说明']);
    for (const field of fields) {
      const tr = table.tBodies[0].insertRow();
      tr.insertCell().append(node('span',field.tableName,'quality-value'));
      tr.insertCell().append(node('div',field.fieldName,'quality-value'),node('small',field.role));
      tr.insertCell().textContent = field.matchFields.length ? field.matchFields.join('、') : '未登记';
      tr.insertCell().textContent = field.description;
    }
    pane.append(table);
  }
  for (const source of data.sources) {
    const button = node('button',undefined,'history-item');
    button.type = 'button';
    button.append(node('strong',source.name),node('small',source.engine+' · 登记访问方式　'+source.access));
    button.addEventListener('click',()=>show(source));
    picker.append(button); buttons.set(source.id,button);
  }
  layout.append(picker,pane); host.replaceChildren(layout);
  show(data.sources.find(source=>source.id === selectedSource) || data.sources[0]);
}

async function loadCatalog() {
  const button = byId('reload-catalog');
  if (button.disabled) return;
  button.disabled = true;
  try { renderCatalog(await read('platform/catalog')); }
  catch (error) { byId('catalog-content').replaceChildren(message(error.message,true)); }
  finally { button.disabled = false; }
}

function appendEvidence(section, title, lines, style) {
  if (!lines.length) return;
  const box = node('div',undefined,style);
  const ul = node('ul');
  for (const text of lines) ul.append(node('li',text));
  box.append(node('h4',title),ul); section.append(box);
}

function snapshotDomain(domain) {
  const section = node('section',undefined,'domain');
  const head = node('div',undefined,'domain-heading');
  head.append(node('h3',sourceNames.get(domain.name) || domain.name));
  section.append(head);
  if (domain.unavailable) section.append(node('p','预览时未能读取此系统。','domain-note issue'));
  for (const issue of domain.issues || []) section.append(node('p',issue.message || String(issue),'domain-note issue'));
  if (domain.rows.length) {
    const table = makeTable(['来源表 / 字段','单据与定位','当时字段值','拟调整为','预览结果'],'snapshot-table');
    for (const row of domain.rows) {
      const tr = table.tBodies[0].insertRow();
      const location = row.sourceLocation;
      const field = domain.name === 'u8' ? 'mom_orderdetail.Define29' :
        domain.name === 'kfu' ? 'momorderdetail.质量编号' : row.label;
      tr.insertCell().textContent = field;
      const record = tr.insertCell();
      if (location) {
        record.append(node('div','表单 '+location.instance+' · 第 '+location.row+' 行'));
        if (location.operation) record.append(node('div','工序 '+location.operation,'record-origin'));
        if (location.workItem) record.append(node('div','工作项 '+location.workItem,'record-origin'));
        if (location.partFields?.length) record.append(node('div','匹配字段 '+location.partFields.join('、'),'record-origin'));
      } else {
        record.append(node('div',row.label || row.id));
        if (row.detailId) record.append(node('div','明细内码 '+row.detailId,'record-origin'));
      }
      if (row.note) record.append(node('div',row.note,'record-note'));
      tr.insertCell().append(node('span',valueText(row.before),'quality-value'));
      tr.insertCell().append(node('span',valueText(row.after),'quality-value'));
      tr.insertCell().append(node('span',outcomes.get(row.action) || '待核实',row.action === 'review' ? 'badge warn' : 'badge'));
    }
    section.append(table);
  } else if (!domain.unavailable) section.append(node('p','当时未列出可调整的字段。','domain-note'));
  const notes = items => (items || []).map(item=>item.label+'（'+item.count+' 条）　'+item.reason);
  appendEvidence(section,'保留原值',notes(domain.preserved),'preserved');
  appendEvidence(section,'待核实线索',notes(domain.findings),'findings');
  appendEvidence(section,'当时关联的在办合格证',(domain.certificates || []).map(cert=>
    '表单 '+cert.rcId+' · 行 '+cert.rowNo+' · 零部件号 '+cert.component+' · 原表质量编号 '+valueText(cert.quality)),'preserved');
  return section;
}

async function showRecord(summary, button, list) {
  const request = ++detailRequest;
  for (const item of list.children) item.setAttribute('aria-current',item === button ? 'true' : 'false');
  const detail = byId('saved-detail');
  detail.replaceChildren(message('正在读取保存时的明细…'));
  try {
    const result = await read('platform/detail',{part:scope,id:summary.id});
    if (request !== detailRequest) return;
    const preview = result.preview;
    if (result.id !== summary.id || result.part !== scope || preview?.part !== scope ||
        result.target !== summary.target || preview.target !== summary.target || !Array.isArray(preview.domains))
      throw new Error('返回的明细与选中的预览记录不符。');
    const header = node('div',undefined,'saved-heading');
    header.append(node('h3',scope+' · 目标质量编号 '+valueText(preview.target)),
      node('p','取数时间 '+timeText(preview.queriedAt)+'　保存时间 '+timeText(result.savedAt),'domain-note'));
    if (preview.status === 'needs_review') header.append(node('p','保存时有待核实事项，详见各系统明细。','record-note'));
    detail.replaceChildren(header,...preview.domains.map(snapshotDomain));
  } catch (error) {
    if (request === detailRequest) detail.replaceChildren(message(error.message,true));
  }
}

async function loadHistory() {
  if (!scope) return;
  const request = ++historyRequest;
  byId('reload-history').disabled = true;
  detailRequest++;
  const list = byId('saved-records'), detail = byId('saved-detail');
  const previous = list.querySelector('[aria-current="true"]')?.dataset.id;
  list.replaceChildren(message('正在读取预览记录…')); detail.replaceChildren();
  try {
    const records = await read('platform/history',{part:scope});
    if (request !== historyRequest) return;
    if (!Array.isArray(records) || records.some(record=>record.part !== scope || !record.id))
      throw new Error('返回的记录列表与当前零件不符。');
    historyLoaded = true;
    if (!records.length) {
      list.replaceChildren(); detail.replaceChildren(message('该零件暂无已保存的预览。在质量编号工作台生成预览后，点击“保存本次预览”即可在这里查看。'));
      return;
    }
    list.replaceChildren();
    const selected = records.find(record=>record.id === previous) || records[0];
    let selectedButton;
    for (const record of records) {
      const button = node('button',undefined,'history-item'); button.type = 'button';
      button.dataset.id = record.id;
      button.append(node('strong','目标 '+valueText(record.target)),node('time','保存于 '+timeText(record.savedAt)));
      button.addEventListener('click',()=>showRecord(record,button,list));
      if (record === selected) selectedButton = button;
      list.append(button);
    }
    await showRecord(selected,selectedButton,list);
  } catch (error) {
    if (request !== historyRequest) return;
    historyLoaded = false;
    list.replaceChildren(); detail.replaceChildren(message(error.message,true));
  } finally {
    if (request === historyRequest) byId('reload-history').disabled = false;
  }
}

function validPart(part) {
  return typeof part === 'string' && part.length <= 128 && /^SC[0-9]+$/.test(part);
}

function setScope(part) {
  scope = part;
  historyRequest++;
  detailRequest++;
  historyLoaded = false;
  byId('reload-history').disabled = !scope;
  byId('saved-records').replaceChildren();
  byId('saved-detail').replaceChildren();
  byId('history-scope').textContent = scope ? '勤哲零件编号　'+scope : '输入零件编号后可查看该件已保存的预览。';
  if (selectPart) {
    const suffix = scope ? '/'+scope : '';
    byId('catalog-link').href = '#catalog'+suffix;
    byId('history-link').href = '#history'+suffix;
  }
}

function switchView() {
  const [view,part] = location.hash.slice(1).split('/');
  if (selectPart && (part || scope)) {
    const selected = validPart(part) ? part : '';
    if (scope !== selected) setScope(selected);
    byId('history-part').value = selected;
  }
  const history = view === 'history';
  byId('catalog').hidden = history; byId('history').hidden = !history;
  byId('catalog-link').toggleAttribute('aria-current',!history);
  byId('history-link').toggleAttribute('aria-current',history);
  byId(history ? 'history-link' : 'catalog-link').setAttribute('aria-current','page');
  if (history && scope && !historyLoaded) void loadHistory();
}

byId('history-part').addEventListener('input',()=>{
  const input = byId('history-part');
  input.setCustomValidity('');
  if (scope && input.value.trim() !== scope) {
    setScope('');
    window.history.replaceState(null,'','#history');
  }
});
byId('history-filter').addEventListener('submit',event=>{
  event.preventDefault();
  const input = byId('history-part'), part = input.value.trim();
  if (!validPart(part)) {
    input.setCustomValidity('请输入完整的 SC 零件编号，SC 后仅可填写数字。');
    input.reportValidity();
    return;
  }
  setScope(part);
  window.history.replaceState(null,'','#history/'+part);
  void loadHistory();
});
byId('reload-catalog').addEventListener('click',loadCatalog);
byId('reload-history').addEventListener('click',loadHistory);
window.addEventListener('hashchange',switchView);
async function startPlatform() {
  try {
    const status = await read('status');
    deskSession.configure(status);
    if (status.authRequired && !status.authenticated) return;
    selectPart = status.platform && status.previewScope === 'selected-part';
    byId('history-filter').hidden = !selectPart;
    setScope(status.previewPart || '');
  } catch (error) { byId('catalog-content').replaceChildren(message(error.message,true)); }
  switchView();
  await loadCatalog();
}
void startPlatform();
