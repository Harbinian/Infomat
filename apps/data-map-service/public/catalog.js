const byId = id => document.getElementById(id);
const form = byId('catalog-form');
const inputs = byId('catalog-inputs');
const notice = byId('catalog-notice');
const query = new URLSearchParams(location.search);
const statuses = { draft:'草稿', confirmed:'已确认', follow_up:'待跟进', excluded:'已排除' };
const labels = { recorder:'记录人', decision:'核对结论', writeRule:'写入或取值时点', changeRule:'上游变更后的处理', followUp:'待补事项', reviewer:'记录人' };
const drafts = new Map();
let catalog;
let kind = query.has('field') ? 'field' : 'key';
let current = null;
let loading = 0;
let searching = 0;
let saving = false;
let searchTimer;
let versionCheck = 0;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}
async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.message || '读取或保存失败。');
    error.status = response.status;
    throw error;
  }
  return result;
}
function control(name, label, value, type = 'textarea') {
  const wrap = node('label', label);
  let input;
  if (type === 'select') {
    input = node('select');
    for (const [code,text] of Object.entries(statuses)) input.add(new Option(text,code));
    input.value = value;
  } else {
    input = node(type === 'textarea' ? 'textarea' : 'input');
    if (type === 'checkbox') {
      input.type = 'checkbox';
      input.checked = value === true;
    } else {
      input.value = value || '';
      input.maxLength = ['reviewer','recorder'].includes(name) ? 80 : 2000;
    }
  }
  input.name = name;
  wrap.append(input);
  return wrap;
}
function showHistory(data) {
  const host = byId('catalog-history');
  host.replaceChildren();
  for (const [set, origin] of [[data.history || [],''], [data.legacyHistory || [],'旧矩阵 · ']]) {
    for (const row of set) {
      const item = node('details');
      const date = row.savedAt ? new Date(row.savedAt).toLocaleString('zh-CN') : '';
      item.append(node('summary', origin + '版本 ' + row.version + (date ? ' · ' + date : '')));
      for (const [key,label] of Object.entries(labels)) {
        if (row[key]) item.append(node('p', label + '　' + row[key]));
      }
      if (row.status) item.append(node('p', '状态　' + (statuses[row.status] || row.status)));
      if (typeof row.originalCompleted === 'boolean') {
        item.append(node('p',row.originalCompleted ? '原字段收集已确认完成' : '原字段收集尚未确认完成'));
      }
      if (typeof row.masterData === 'boolean') item.append(node('p', row.masterData ? '已标记为主数据待认定' : '未标记为主数据待认定'));
      for (const [id,record] of Object.entries(row.lineageNotes || {})) {
        item.append(node('p', id + '　' + [record.writeRule,record.changeRule].filter(Boolean).join(' ／ ')));
      }
      host.append(item);
    }
  }
  if (!host.children.length) host.append(node('p','还没有修订记录。'));
}
function renderForm(scope) {
  inputs.replaceChildren();
  const data = scope.data;
  const original = scope.field ? data.review || {} : data.history[0] || {};
  const draft = drafts.get(scope.id);
  const values = draft?.values || original;
  const evidence = byId('catalog-evidence');
  evidence.replaceChildren();
  if (scope.field) {
    const field = data.field;
    byId('catalog-title').textContent = field.name || field.label;
    byId('catalog-context').textContent = [field.system,field.table,field.id].filter(Boolean).join(' ／ ');
    for (const [text,url] of [['查看字段血缘','/trace'],['打开职责矩阵 ↗','/matrix']]) {
      const link = node('a',text);
      link.href = url + '?' + new URLSearchParams({field:scope.id});
      if (url === '/matrix') { link.target = '_blank'; link.rel = 'noopener'; }
      evidence.append(link);
    }
    inputs.append(control('reviewer',labels.reviewer,values.reviewer,'text'),
      control('masterData','标记为主数据待认定',values.masterData,'checkbox'));
    for (const ref of data.references || []) {
      inputs.append(node('h3',ref.title || ref.id));
      for (const key of ['writeRule','changeRule']) {
        inputs.append(control(ref.id + ':' + key, labels[key], values.lineageNotes?.[ref.id]?.[key]));
      }
    }
  } else {
    const item = scope.item;
    byId('catalog-title').textContent = item.title;
    byId('catalog-context').textContent = [item.system,item.target,item.id].filter(Boolean).join(' ／ ');
    for (const [key,title] of [['source','来源'],['evidence','依据'],['pending','待核事项']]) {
      if (item[key]) evidence.append(node('p', title + '　' + item[key]));
    }
    inputs.append(control('status','本次状态',values.status || 'draft','select'));
    for (const key of ['recorder','decision','writeRule','changeRule','followUp']) {
      inputs.append(control(key, labels[key], values[key], key === 'recorder' ? 'text' : 'textarea'));
    }
  }
  inputs.disabled = Boolean(data.excluded);
  form.hidden = false;
  renderVersion(scope);
  showHistory(data);
}

function renderVersion(scope) {
  const draft = drafts.get(scope.id);
  const data = scope.data;
  const changed = draft && draft.version !== scope.version;
  byId('catalog-rebase').hidden = !changed || Boolean(data.excluded) || draft.digest !== scope.digest;
  byId('catalog-save').disabled = Boolean(data.excluded || changed || draft && draft.digest !== scope.digest);
  notice.textContent = data.excluded ? '当前条目仅供追溯历史。' : draft && draft.digest !== scope.digest ?
    '来源快照已变化，已保留填写。请复制所需内容并核对原始依据。' : changed ?
    '已有新修订，已保留填写。请核对右侧历史后采用最新版本。' : draft ? '已恢复未保存的填写。' : '';
}
async function select(id) {
  if (saving) return;
  const ticket = ++loading;
  const field = kind === 'field';
  const item = field ? null : catalog?.items.find(row => row.id === id);
  if (!field && !item) return;
  current = null;
  form.hidden = true;
  notice.textContent = '正在读取条目和历史…';
  byId('catalog-title').textContent = '正在读取';
  for (const key of ['catalog-context','catalog-evidence','catalog-history']) byId(key).replaceChildren();
  const path = field ? '/api/fields/' + encodeURIComponent(id) + '/governance'
    : '/api/items/' + encodeURIComponent(id) + '/reviews';
  try {
    const data = await api(path);
    if (ticket !== loading) return;
    current = {id,field,item,data,path,version:(field ? data.review?.version : data.history[0]?.version) || 0,
      digest:field ? data.catalogDigest : catalog.catalogDigest};
    const nextUrl = new URL(location.href);
    nextUrl.searchParams.delete('field'); nextUrl.searchParams.delete('item');
    nextUrl.searchParams.set(field ? 'field' : 'item',id);
    history.replaceState(null,'',nextUrl);
    for(const b of byId('catalog-options').children) b.setAttribute('aria-pressed',String(b.dataset.id === id));
    renderForm(current);
  } catch (error) { if (ticket === loading) notice.textContent = error.message; }
}
function option(row) {
  const button = node('button');
  button.type = 'button';
  button.dataset.id = row.id;
  button.setAttribute('aria-pressed',String(current?.id === row.id));
  button.append(node('strong',row.title || row.label || row.name),node('small',[row.system,row.table || row.target].filter(Boolean).join(' ／ ')));
  button.addEventListener('click',()=>select(row.id));
  return button;
}
async function list() {
  const text = byId('catalog-search').value.trim();
  const host = byId('catalog-options');
  const ticket = ++searching;
  if (kind === 'field' && !text) { host.replaceChildren(node('p','输入字段或表名，选择要治理的具体字段。')); return; }
  try {
    const rows = kind === 'field' ? (await api('/api/lineage/search?' + new URLSearchParams({q:text}))).fields
      : (catalog?.items || []).filter(r => r.group === kind && [r.title,r.target,r.system,r.id].join(' ').toLowerCase().includes(text.toLowerCase()));
    if (ticket !== searching) return;
    host.replaceChildren(...rows.map(option));
    if (!rows.length) host.append(node('p','没有匹配的条目。'));
  } catch (error) { if (ticket === searching) host.textContent = error.message; }
}
function setKind(next) {
  if (saving) return;
  loading++; searching++; current = null; kind = next;
  form.hidden = true;
  byId('catalog-search').value = '';
  byId('catalog-title').textContent = '请选择条目';
  for (const id of ['catalog-evidence','catalog-context','catalog-history','catalog-notice']) byId(id).replaceChildren();
  for (const b of document.querySelectorAll('[data-kind]')) b.setAttribute('aria-pressed',String(b.dataset.kind === kind));
  list();
}
for (const b of document.querySelectorAll('[data-kind]')) b.addEventListener('click',() => {
  if (saving) return;
  history.replaceState(null,'',location.pathname);
  setKind(b.dataset.kind);
});
byId('catalog-search').addEventListener('input',() => {
  searching++; clearTimeout(searchTimer); searchTimer = setTimeout(list,150);
});
function readValues() {
  const fields = form.elements;
  if (current.field) {
    const lineageNotes = {};
    for (const ref of current.data.references || []) {
      lineageNotes[ref.id] = { writeRule:fields.namedItem(ref.id+':writeRule').value,changeRule:fields.namedItem(ref.id+':changeRule').value };
    }
    return {reviewer:fields.reviewer.value,masterData:fields.masterData.checked,lineageNotes};
  }
  return Object.fromEntries(['status','recorder','decision','writeRule','changeRule','followUp'].map(key=>[key,fields.namedItem(key).value]));
}
function capture() {
  if (!current || saving) return;
  const prior = drafts.get(current.id);
  drafts.set(current.id,{version:prior?.version ?? current.version,digest:prior?.digest ?? current.digest,values:readValues()});
}
form.addEventListener('input',capture);
form.addEventListener('change',capture);
window.addEventListener('beforeunload',event=>{if(drafts.size || saving) event.preventDefault();});
window.addEventListener('map-workspace:dirty',event=>{if(drafts.size || saving) event.preventDefault();});
window.addEventListener('map-workspace:hide',()=>{versionCheck++;});
window.addEventListener('map-workspace:show',event=>{if(event.detail?.restored) refreshVersion();});
async function refreshVersion() {
  const scope = current;
  if (!scope || saving) return;
  const ticket = ++versionCheck;
  byId('catalog-save').disabled = true;
  byId('catalog-rebase').hidden = true;
  notice.textContent = '正在核对已保存版本…';
  try {
    const [data, metadata] = await Promise.all([api(scope.path), scope.field ? null : api('/api/health')]);
    if (ticket !== versionCheck || current !== scope || saving) return;
    const latest = (scope.field ? data.review?.version : data.history[0]?.version) || 0;
    const digest = scope.field ? data.catalogDigest : metadata.catalogDigest;
    const changed = latest !== scope.version || digest !== scope.digest;
    let freshCatalog = null;
    if (!scope.field && digest !== catalog.catalogDigest && !drafts.has(scope.id)) {
      freshCatalog = await api('/api/catalog');
      if (ticket !== versionCheck || current !== scope || saving) return;
      if (freshCatalog.catalogDigest !== digest || !freshCatalog.items.some(item=>item.id===scope.id)) {
        throw new Error('条目来源已更新，请重新选择条目。');
      }
    }
    const draft = drafts.get(scope.id);
    if (draft) {
      // The controls and their source references still belong to the draft's snapshot.
      // Updating the inspector alone keeps IME input, cursor and selected options intact.
      scope.data.excluded=data.excluded;
      if (draft.digest===digest && !scope.field) scope.data.history=data.history;
      scope.version=latest; scope.digest=digest;
      inputs.disabled = Boolean(data.excluded);
      renderVersion(scope);
      if (changed || draft.version!==latest || draft.digest!==digest) showHistory(data);
      if (draft.digest===digest && draft.version!==latest) {
        notice.textContent='已出现第 '+latest+' 版。本次填写仍基于第 '+draft.version+' 版，请核对右侧历史。';
      }
      return;
    }
    if (changed) {
      if (freshCatalog) {
        catalog=freshCatalog;
        scope.item=catalog.items.find(item=>item.id===scope.id);
      }
      scope.data=data; scope.version=latest; scope.digest=digest;
      renderForm(scope);
      notice.textContent='已读取最新修订，第 '+latest+' 版。';
    } else {
      renderVersion(scope);
    }
  } catch (error) {
    if (ticket===versionCheck && current===scope) notice.textContent=error.message+' 已保留当前填写，可点击“刷新历史”重试。';
  }
}
byId('catalog-reload').addEventListener('click',refreshVersion);
byId('catalog-rebase').addEventListener('click',()=>{
  const draft = drafts.get(current?.id);
  if (!draft || draft.digest !== current.digest || current.data.excluded) return;
  draft.version = current.version;
  renderVersion(current);
  notice.textContent='已采用第 '+draft.version+' 版，当前填写已保留。';
});
form.addEventListener('submit',async event=>{
  event.preventDefault();
  if (!current || saving || byId('catalog-save').disabled) return;
  capture();
  const scope = current;
  const draft = drafts.get(scope.id);
  if (draft.version !== scope.version || draft.digest !== scope.digest) return;
  const entry = {...draft.values,catalogDigest:draft.digest,expectedVersion:draft.version};
  if (!scope.field) entry.raci = scope.data.history[0]?.raci || Object.fromEntries(['create','read','update','retire'].map(key=>[key,'']));
  // Reuse the submission key across a network retry of the same content.
  const fingerprint = JSON.stringify(entry);
  if (scope.submitted !== fingerprint) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('');
    scope.submissionId = [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
    scope.submitted = fingerprint;
  }
  saving = true; form.inert = true;
  try {
    await api(scope.path,{...entry,submissionId:scope.submissionId});
    drafts.delete(scope.id);
  } catch (error) {
    notice.textContent = error.message;
    if (error.status === 409) {
      byId('catalog-save').disabled = true;
      notice.textContent += ' 请先刷新历史。';
    }
    return;
  } finally { saving = false; form.inert = false; }
  await select(scope.id);
  if (current?.id === scope.id) notice.textContent = '记录已保存。';
});
(async () => {
  try {
    catalog = await api('/api/catalog');
    const item = catalog.items.find(row=>row.id === query.get('item'));
    setKind(item?.group || kind);
    if (query.has('field') || item) await select(query.get('field') || item.id);
  } catch (error) { notice.textContent = error.message; }
})();
