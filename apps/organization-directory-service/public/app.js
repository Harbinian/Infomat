import { batchDifferences, createBatchImport } from './batch-import.js';
import { landing, organizationTree, paths } from './directory-navigation.mjs';

const $ = id => document.getElementById(id);
const portalSession = $('login-title').hasAttribute('data-portal-session');
const titles = {person:'员工',department:'部门',office:'办公室',batch:'批量导入',audit:'变更记录'};
const collections = {person:'persons',department:'departments',office:'offices'};
const states = {active:'启用',inactive:'停用',archived:'归档'};
const employment = {active:'在职',active_regular:'在职已转正',active_probation:'在职试用期',active_internship:'在职实习期',leave:'离职',suspended:'停职',inactive:'停用'};
const genders = {male:'男',female:'女'};
const personnelCategories = {staff:'职员',worker:'工人'};
const employed = new Set(['active','active_regular','active_probation','active_internship']);
const unassignedDepartment = 'unassigned';
const fields = {
  person:[['employee_no','工号','text',true],['person_name','姓名','text',true],['current_department_id','所属部门','department',true],
    ['employment_status','在职状态','employment',true],['job_title','人员职务','text'],['gender','性别','gender'],
    ['hire_date','入职时间','date'],['personnel_category','人员类别','personnelCategory'],['oa_no','OA号','text'],
    ['mobile','手机','tel'],['email','邮箱','email'],['office_ids','办公室（可多选）','offices']],
  department:[['code','部门编码','text',true],['name','部门名称','text',true],['parent_id','上级部门','department'],
    ['department_type','部门类型','text'],['status','部门状态','status',true]],
  office:[['code','办公室编码','text',true],['name','办公室名称','text',true],['department_id','归口部门','department',true],
    ['manager_person_id','办公室负责人','person'],['status','办公室状态','status',true]]
};
const fieldNames = {...Object.fromEntries(Object.values(fields).flat().map(([field,label]) => [field,label])),
  code:'组织编码', name:'名称', status:'状态', department_name:'所属部门', department_code:'所属部门', parent_code:'上级部门', owning_department_code:'归口部门',
  manager_employee_no:'办公室负责人', office_codes:'办公室', office_membership:'办公室', effective_date:'生效日期',transfer_reason:'调岗原因'};
const dates = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'short'});
const transferFields = [['current_department_id','调入部门','department',true],['job_title','调岗后职务','text']];
let user, csrf, directory, view='person', selected, creating=false, dirty=false, busy=false, prepared, pending;
let editorHash, transferEditing=false, historyRequest=0, nextTransferCursor=null;
let section='person';

function element(tag,text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent=text;
  return node;
}
function message(text, isError=false, target='workspace-status') {
  $(target).textContent=text;
  $(target).dataset.error=String(isError);
}
async function request(path,body) {
  const multipart=body instanceof FormData;
  const reply = await fetch(path,{signal:AbortSignal.timeout(multipart ? 45000 : 17000),
    ...(body === undefined ? {} : {method:'POST',headers:{...(!multipart ? {'Content-Type':'application/json'} : {}),'X-CSRF-Token':csrf || ''},
      body:multipart ? body : JSON.stringify(body)})});
  if (reply.status===204) return null;
  if (portalSession && reply.status===401) {
    user=null;
    csrf=null;
    switchWorkspace();
    $('login-title').textContent='登录已失效';
    message('请返回工作门户重新登录。',true,'login-status');
  }
  const data = reply.headers.get('content-type')?.includes('application/json') ? await reply.json() : {};
  if (!reply.ok) throw Object.assign(new Error(data.error || '请求暂未完成，请稍后重试'),{status:reply.status,code:data.code,issues:data.issues});
  return data;
}

const rowId = row => row.person_id ?? row.id;
const nameOf = row => row.person_name || row.name;
const departmentOf = id => directory.departments.find(row => row.id===id)?.name || '';
const rows = () => directory[collections[view]];

function switchWorkspace() {
  $('login').hidden=Boolean(user);
  $('workspace').hidden=!user;
  $('session-actions').hidden=!user;
  $('signed-in-name').textContent=user?.name || '';
  $('audit-nav').hidden=!user?.canMaintain;
  $('batch-nav').hidden=!user?.canMaintain;
  $('transfer-nav').hidden=!user?.canMaintain;
  document.querySelectorAll('[data-transfer-import]').forEach(button=>button.hidden=!user?.canMaintain || section!=='transfer');
  $('export-transfers').hidden=!user?.canMaintain || view!=='person';
}

function resetEditor() {
  selected=null;
  creating=false;
  dirty=false;
  prepared=null;
  pending=null;
  transferEditing=false;
  $('personnel-actions').hidden=true;
  closeTransferHistory();
  editorHash=directory.snapshot_hash;
  $('editor-form').hidden=true;
  $('comparison').hidden=true;
  $('editor-empty').hidden=false;
  $('editor-title').textContent=section==='transfer' ? '登记调岗' : '查看目录';
  $('editor-empty').textContent=section==='transfer'
    ? '选择员工，登记调入部门或调岗后职务。批量办理会更新当前资料，历史补录只追加调岗记录。'
    : '选择左侧记录查看详情。';
}

async function refreshDirectory(retain=false) {
  const snapshot = await request('/api/directory/v1'+(user.canMaintain ? '?include_contacts=true' : ''));
  directory=snapshot;
  const departmentFilter=$('person-department');
  const previousDepartment=departmentFilter.value;
  const departments=[...directory.departments].sort((a,b) => a.name.localeCompare(b.name,'zh-CN') || a.code.localeCompare(b.code));
  const options = [choice('','全部部门'), ...departments.map(department => choice(department.id,department.name))];
  if (directory.persons.some(row => !row.current_department_id)) options.push(choice(unassignedDepartment,'未分配部门'));
  departmentFilter.replaceChildren(...options);
  departmentFilter.value=options.some(option => option.value===previousDepartment) ? previousDepartment : '';
  if (retain) {
    editorHash=snapshot.snapshot_hash;
    clearCheck();
  } else resetEditor();
  renderRows();
}

function mayLeave() {
  if (view==='batch' && !batch.canLeave()) return false;
  if (busy || pending) {
    message('请先核对本次保存结果。',true);
    return false;
  }
  return !dirty || confirm('本次修改尚未保存。确定离开当前记录吗？');
}

function editOrganization(kind, row) {
  if (!mayLeave()) return;
  view=kind;
  showEditor(row);
  if (!row) $('editor-fields').querySelector('input')?.focus();
}

function renderOrganization(key) {
  const {root,unresolved}=organizationTree(directory,key);
  function branch(nodes) {
    const list=element('ul');
    list.className='organization-tree';
    for (const {row,kind,parentName,children} of nodes) {
      const item=element('li'), button=element('button'), title=element('div');
      button.type='button';
      button.setAttribute('aria-pressed',String(view===kind && selected===row.id));
      button.dataset.entity=kind;
      title.append(element('strong',row.name),element('small',[titles[kind],row.code,parentName].filter(Boolean).join(' · ')));
      button.append(title,element('span',states[row.status] || row.status));
      button.addEventListener('click',()=>editOrganization(kind,row));
      item.append(button);
      if (children.length) item.append(branch(children));
      list.append(item);
    }
    return list;
  }
  const result=[];
  if (root.length) result.push(branch(root));
  if (unresolved.length) result.push(element('h3','上级或归口关系待核对'),branch(unresolved));
  $('records').replaceChildren(...(result.length ? result : [element('p','未找到符合条件的记录。')]));
}

function renderRows() {
  if (!directory || !collections[view]) return;
  const key = $('search').value.trim().toLocaleLowerCase('zh-CN');
  if (section==='department') return renderOrganization(key);
  const departmentFilter = view==='person' ? $('person-department').value : '';
  const grouped = view==='person' && !departmentFilter;
  const result=[], groups=new Map();
  for (const row of rows()) {
    const departmentId = row.current_department_id || unassignedDepartment;
    if (departmentFilter && departmentId!==departmentFilter) continue;
    const description = departmentOf(row.current_department_id || row.department_id || row.parent_id);
    const identity = row.employee_no || row.code;
    if (!`${nameOf(row)} ${identity} ${description}`.toLocaleLowerCase('zh-CN').includes(key)) continue;
    const button=element('button');
    button.type='button';
    button.setAttribute('aria-pressed',String(selected===rowId(row)));
    const title=element('div');
    title.append(element('strong',nameOf(row)),element('small',[identity,view==='person' ? row.job_title : description].filter(Boolean).join(' · ')));
    button.append(title,element('span',view==='person' ? employment[row.employment_status] : states[row.status]));
    button.addEventListener('click',() => { if (mayLeave()) showEditor(row,section==='transfer'); });
    if (grouped) {
      if (!groups.has(departmentId)) groups.set(departmentId,[]);
      groups.get(departmentId).push(button);
    } else result.push(button);
  }
  if (grouped) {
    for (const option of Array.from($('person-department').options).slice(1)) {
      if (!groups.has(option.value)) continue;
      const heading=element('h3',option.textContent);
      result.push(heading,...groups.get(option.value));
    }
  }
  $('records').replaceChildren(...(result.length ? result : [element('p','未找到符合条件的记录。')]));
}

function choice(value,label) {
  const option=element('option',label);
  option.value=value;
  return option;
}

function inputFor([field,label,type,required], row) {
  const wrapper=element('div');
  wrapper.className='field';
  const lab=element('label',label);
  lab.htmlFor=`edit-${field}`;
  const list = {department:directory.departments.filter(item => item.status==='active' || item.id===row?.[field]),
    person:directory.persons.filter(item => employed.has(item.employment_status) || item.person_id===row?.[field]),
    offices:directory.offices.filter(item => item.status==='active'||row?.office_ids?.includes(item.id))};
  const choices = {status:states,employment,gender:genders,personnelCategory:personnelCategories};
  const options = list[type]?.map(item => [rowId(item),type==='offices' ? `${item.name} · ${departmentOf(item.department_id)}`
    : type==='department' && transferEditing ? `${item.name} · ${item.code}` : nameOf(item)])
    || (choices[type] ? Object.entries(choices[type]) : null);
  const input=element(options ? 'select' : 'input');
  input.id=lab.htmlFor;
  input.name=field;
  input.required=Boolean(required);
  const value=row?.[field] ?? (['status','employment_status'].includes(field) ? 'active' : '');
  if (options) {
    if (type==='offices') {
      input.multiple=true;
      input.size=options.length ? 3 : 2;
      if (!options.length) {
        const empty=choice('','暂无可选办公室');
        empty.disabled=true;
        input.append(empty);
      }
    } else if (['department','person','gender','personnelCategory'].includes(type)) {
      input.append(choice('',required ? '请选择' : type==='person' ? '无' : '未填写'));
    }
    for (const [key,label] of options) {
      const option=choice(key,label);
      option.selected=input.multiple ? value.includes(key) : key===value;
      input.append(option);
    }
  } else {
    input.type=type;
    input.maxLength=field==='email' ? 255 : field==='mobile' ? 64 : 128;
    input.value=value;
    input.readOnly=Boolean(row && ['code','employee_no'].includes(field));
  }
  wrapper.append(lab,input);
  return wrapper;
}

function showEditor(row, transfer=false) {
  selected=row ? rowId(row) : null;
  creating=!row;
  dirty=false;
  transferEditing=transfer;
  editorHash=directory.snapshot_hash;
  closeTransferHistory();
  clearCheck();
  const controls=(transfer ? transferFields : fields[view]).map(field => inputFor(field,row));
  $('editor-fields').classList.toggle('person-fields',view==='person');
  if (user.canMaintain) {
    const reason=element('div');
    reason.className=view==='person' ? 'field' : 'field wide';
    const label=element('label',transfer ? '调岗原因' : '变更原因');
    const input=element('textarea');
    label.htmlFor='edit-reason'; input.id=label.htmlFor;
    input.name='reason'; input.required=true; input.rows=2; input.maxLength=1000;
    reason.append(label,input); controls.push(reason);
  }
  $('editor-fields').replaceChildren(...controls);
  $('editor-fields').disabled=!user.canMaintain;
  $('editor-actions').hidden=!user.canMaintain;
  $('personnel-actions').hidden=!row || view!=='person' || !user.canMaintain;
  $('register-transfer').textContent=transfer ? '返回人员资料' : '登记调岗';
  $('check-change').textContent=transfer ? '核对调岗' : '核对本次变更';
  $('save').textContent=transfer ? '保存调岗' : '保存并生效';
  $('editor-title').textContent=row ? (transfer ? `${nameOf(row)} · 登记调岗` : nameOf(row)) : `新增${titles[view]}`;
  $('editor-form').hidden=false;
  $('editor-empty').hidden=true;
  renderRows();
}

function clearCheck() {
  prepared=null;
  $('save').disabled=true;
  $('comparison').hidden=true;
}

function displayValue(field,value) {
  if (value===null || value===undefined || value==='') return '空';
  if (field==='status') return states[value] || '未记录';
  if (field==='employment_status') return employment[value] || '未记录';
  if (field==='gender') return genders[value] || '未记录';
  if (field==='personnel_category') return personnelCategories[value] || '未记录';
  return Array.isArray(value) ? value.join('、') : String(value);
}

function comparisonTable(changes) {
  const table=element('table');
  table.className='changes';
  const labels=table.createTHead().insertRow();
  for (const title of ['字段','变更前','变更后']) labels.append(element('th',title));
  const body=table.createTBody();
  for (const change of changes.filter(item => Object.hasOwn(fieldNames,item.field))) {
    const row=body.insertRow();
    row.append(element('td',fieldNames[change.field]),element('td',displayValue(change.field,change.before)),element('td',displayValue(change.field,change.after)));
  }
  return table;
}

function showComparison(changes,issues=[]) {
  const box=$('comparison');
  const rows=changes.flatMap(change => change.fields || []);
  const issueList=element('ul');
  issueList.append(...issues.map(issue => element('li',issue.message)));
  box.replaceChildren(element('h3','变更前后'),rows.length ? comparisonTable(rows) : element('p','没有可保存的字段变化。'), ...(issues.length ? [issueList] : []));
  box.hidden=false;
  box.scrollIntoView({block:'nearest'});
}

function createSaveRequestId() {
  // LAN HTTP pages can use getRandomValues to generate a version 4 UUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

async function checkChanges(event) {
  event.preventDefault();
  if (busy || pending) return;
  const form = new FormData($('editor-form'));
  const values = Object.fromEntries((transferEditing ? transferFields : fields[view]).map(([field]) => [field,field==='office_ids' ? form.getAll(field) : form.get(field)]));
  const change = {entity:view,operation:creating ? 'create':'update',...(creating ? {} : {id:selected}),values,reason:form.get('reason'),expected_snapshot_hash:editorHash,
    ...(transferEditing ? {record_transfer:true} : {})};
  clearCheck();
  busy=true;
  $('editor-fields').disabled=true;
  try {
    const preview=await request('/api/directory/preview',change);
    showComparison(preview.changes,preview.errors);
    if (preview.errors.length || (!preview.summary.added && !preview.summary.updated)) {
      message(preview.errors.length ? '请处理核对结果中的问题。' : '没有需要保存的变化。',Boolean(preview.errors.length));
    } else {
      prepared={...change,request_hash:preview.request_hash,request_id:createSaveRequestId()};
      $('save').disabled=false;
      message('请核对前后内容，再保存生效。');
    }
  } catch(error) { message(error.message,true); }
  finally { busy=false; $('editor-fields').disabled=false; }
}

async function saveChange() {
  if (busy || (!prepared && !pending)) return;
  pending ||= prepared;
  busy=true;
  $('editor-fields').disabled=true;
  $('save').disabled=true;
  let saved;
  try {
    saved=await request('/api/directory/changes',pending);
  } catch(error) {
    if (!error.status || error.status>=500) {
      message('保存结果暂未确认。请使用原请求核对保存结果。',true);
      $('save').textContent='核对保存结果';
      $('save').disabled=false;
      busy=false;
      return;
    }
    pending=null;
    clearCheck();
    if (error.issues) showComparison([],error.issues);
    message(error.message,true);
  } finally { busy=false; }
  if (!pending && !saved) { $('editor-fields').disabled=false; return; }
  pending=null;
  dirty=false;
  const wasTransfer=transferEditing;
  $('save').textContent=wasTransfer ? '保存调岗' : '保存并生效';
  try {
    await refreshDirectory();
    const row=rows().find(record => rowId(record)===saved.entity_id);
    if (row) {
      showEditor(row);
      if (wasTransfer) void loadTransferHistory();
    }
    message(wasTransfer ? '调岗已保存并生效。' : '已保存并生效。');
  } catch { resetEditor(); message('已保存并生效，暂未读到更新后的目录，请刷新。',true); }
}

const stamp = value => value ? dates.format(new Date(value)) : '未记录';
function closeTransferHistory() {
  historyRequest+=1;
  nextTransferCursor=null;
  $('transfer-history').hidden=true;
  $('transfer-records').hidden=true;
  $('transfer-record-rows').replaceChildren();
  $('more-transfer-records').hidden=true;
  $('show-transfer-history').setAttribute('aria-expanded','false');
}

function transferCell(row, position) {
  const label=[position.department_name,position.department_code].filter(Boolean).join(' · ');
  row.insertCell().append(element('div',label || '部门未填写'),element('small',position.job_title || '职务未填写'));
}

async function loadTransferHistory(before) {
  const version=++historyRequest;
  $('transfer-history').hidden=false;
  $('export-person-transfers').href='/api/directory/transfers/export?person_id='+encodeURIComponent(selected);
  $('show-transfer-history').setAttribute('aria-expanded','true');
  const status=$('transfer-status'), more=$('more-transfer-records');
  status.hidden=false;
  status.textContent='正在读取调岗记录…';
  more.disabled=true;
  try {
    const query=before ? `?before=${encodeURIComponent(before)}` : '';
    const {rows,next_cursor}=await request(`/api/directory/persons/${encodeURIComponent(selected)}/transfers${query}`);
    if (version!==historyRequest) return;
    for (const record of rows) {
      const row=$('transfer-record-rows').insertRow();
      row.insertCell().append(element('div',record.effective_date),element('small','登记于 '+stamp(record.operated_at)));
      transferCell(row,record.before);
      transferCell(row,record.after);
      row.insertCell().append(element('div',record.reason));
      if (record.mode==='historical') row.cells[3].append(element('small','历史补录'));
      row.insertCell().textContent=record.actor_name || '未记录';
    }
    const hasRows=$('transfer-record-rows').rows.length>0;
    $('transfer-records').hidden=!hasRows;
    status.textContent=hasRows ? '' : '暂无调岗记录。';
    status.hidden=hasRows;
    nextTransferCursor=next_cursor;
    more.hidden=!next_cursor;
    if (!before) $('transfer-history').scrollIntoView({block:'nearest'});
  } catch {
    if (version===historyRequest) status.textContent='调岗记录读取失败，请重试。';
  } finally {
    if (version===historyRequest) more.disabled=false;
  }
}

async function showAudit(id) {
  const result=await request(`/api/directory/audit/${id}`);
  const detail=$('audit-detail');
  const audit=result.audit;
  const entries=element('dl');
  for (const [label,value] of [['操作人',audit?.actor_name || '未记录'],['操作时间',stamp(audit?.operated_at || result.published_at)],['变更原因',audit?.reason || '未记录']]) {
    entries.append(element('dt',label),element('dd',value));
  }
  if (result.source_file_name!=='directory-change.json') {
    for (const [label,value] of [['来源文件',result.source_file_name],['工作表',result.content.sheetName],['导入行数',result.row_count]]) {
      if (value) entries.append(element('dt',label),element('dd',String(value)));
    }
    const differences=audit?.changes ? batchDifferences(audit.changes,fieldLabel,displayValue)
      : element('p','这条历史记录未保存逐行的变更差异。');
    detail.replaceChildren(element('h2',result.title),entries,differences);
    return;
  }
  const changes=audit?.changes?.flatMap(change => change.fields || []) || [];
  detail.replaceChildren(element('h2',result.title),entries,changes.length ? comparisonTable(changes) : element('p','这条记录未保存逐字段的变更差异。'));
}

async function loadAudit() {
  const kind=$('audit-kind').value;
  const { rows:history }=await request(`/api/directory/audit?kind=${kind}`);
  if (view!=='audit' || kind!==$('audit-kind').value) return;
  $('audit-detail').replaceChildren(element('p','选择一条记录查看变更原因及前后内容。'));
  $('audit-records').replaceChildren(...(history.length ? history.map(record => {
    const button=element('button'); button.type='button';
    const summary=record.history_summary;
    const subject=summary?.after || summary?.before;
    const identity=element('div');
    identity.append(element('strong',(subject && nameOf(subject)) || record.title));
    if (subject) identity.append(element('small',[
      subject.employee_no || subject.code, summary.operation==='create' ? '新增' : '修改', summary.reason
    ].filter(Boolean).join(' · ')));
    button.append(identity,element('span',stamp(record.published_at)));
    button.addEventListener('click',() => showAudit(record.id).catch(error => message(error.message,true)));
    return button;
  }) : [element('p','没有可查看的变更记录。')]));
}

async function chooseView(next, {initial=false,person}={}) {
  if (!initial && ((section===next && !person) || !mayLeave())) return;
  if (!user.canMaintain && ['audit','batch','transfer'].includes(next)) return;
  if (view==='batch') batch.reset();
  section=next;
  view=section==='transfer' ? 'person' : section;
  resetEditor();
  $('view-heading').textContent=section==='department' ? '部门与办公室' : section==='transfer' ? '调岗办理' : titles[view];
  $('directory-view').hidden=!collections[view];
  switchWorkspace();
  $('add').hidden=!user.canMaintain || section==='transfer';
  $('add-office').hidden=!user.canMaintain || section!=='department';
  $('person-department-filter').hidden=view!=='person';
  $('batch-view').hidden=view!=='batch';
  $('audit-view').hidden=view!=='audit';
  $('refresh').hidden=view==='batch';
  $('refresh').textContent=view==='audit' ? '刷新记录':'刷新目录';
  for (const button of document.querySelectorAll('[data-view]')) {
    if (button.dataset.view===section) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  }
  message('');
  if (location.pathname!==paths[section] && (location.pathname!=='/' || section!=='person')) {
    const url=new URL(location.href);
    url.pathname=paths[section];
    history.replaceState(history.state,'',url);
  }
  if (view==='audit') return loadAudit();
  if (view==='batch') return;
  if (!person) $('search').value='';
  $('search').placeholder=view==='person' ? '姓名、工号或部门':'名称或编码';
  $('add').textContent=`新增${titles[view]}`;
  if (person) {
    showEditor(person,section==='transfer');
    if (transferEditing) $('edit-current_department_id').focus();
  } else renderRows();
}

async function enter(auth) {
  user=auth.user;
  csrf=auth.csrfToken;
  const {target,denied}=landing(location.pathname,user.canMaintain);
  if (target==='attendance') return location.replace('/research-attendance/'+location.search+location.hash);
  await refreshDirectory();
  await chooseView(target,{initial:true});
  if (denied) message('当前账号只有目录读取权，无法办理调岗、批量导入或查看变更记录。',true);
}

const fieldLabel = field => fieldNames[field] || '相关资料';
const batch=createBatchImport({request,message,fieldLabel,displayValue,onSaved:() => refreshDirectory(),async onAudit(receipt) {
  $('audit-kind').value=receipt.kind;
  await chooseView('audit');
  await showAudit(receipt.id);
}});

$('login-form')?.addEventListener('submit',async event => {
  event.preventDefault();
  const form=event.currentTarget, button=form.querySelector('button');
  const values=Object.fromEntries(new FormData(form));
  button.disabled=true;
  try { const auth=await request('/api/session/login',values); form.reset(); await enter(auth); }
  catch (error) { message(error.message,true,'login-status'); }
  finally { button.disabled=false; }
});
$('logout')?.addEventListener('click',async () => {
  if (!mayLeave()) return;
  try { await request('/api/session/logout',{}); }
  catch (error) { message(error.message,true,'login-status'); }
  batch.reset();
  resetEditor();
  $('editor-fields').replaceChildren();
  $('audit-records').replaceChildren();
  $('audit-detail').replaceChildren();
  $('comparison').replaceChildren();
  $('records').replaceChildren();
  user=null; csrf=null; directory=null; dirty=false;
  closeTransferHistory();
  switchWorkspace();
});
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click',() => chooseView(button.dataset.view).catch(err => message(err.message,true))));
document.querySelectorAll('[data-transfer-import]').forEach(button => button.addEventListener('click',async () => {
  const kind=button.dataset.transferImport;
  if (view==='batch') {
    if ($('batch-kind').value===kind || !batch.canLeave()) return;
  } else {
    await chooseView('batch');
    if (view!=='batch') return;
  }
  batch.reset(kind);
  $('batch-title').focus();
}));
$('search').addEventListener('input',renderRows);
$('person-department').addEventListener('change',renderRows);
$('add').addEventListener('click',() => editOrganization(section));
$('add-office').addEventListener('click',() => editOrganization('office'));
$('register-transfer').addEventListener('click',() => {
  const person=directory.persons.find(row => row.person_id===selected);
  if (!person || !user.canMaintain) return;
  chooseView(transferEditing?'person':'transfer',{person}).catch(err => message(err.message,true));
});
$('show-transfer-history').addEventListener('click',() => {
  if (!$('transfer-history').hidden) closeTransferHistory();
  else void loadTransferHistory();
});
$('more-transfer-records').addEventListener('click',() => {
  if (nextTransferCursor) void loadTransferHistory(nextTransferCursor);
});
$('editor-fields').addEventListener('input',() => { dirty=true; clearCheck(); });
$('editor-form').addEventListener('submit',checkChanges);
$('save').addEventListener('click',saveChange);
$('audit-kind').addEventListener('change',() => loadAudit().catch(error => message(error.message,true)));
$('refresh').addEventListener('click',async () => {
  if (busy || pending) return;
  try {
    if (view==='audit') await loadAudit();
    else await refreshDirectory(dirty);
    message(dirty ? '已读取最新目录，原输入已保留，请重新核对。' : '已刷新。');
  } catch (error) { message(error.message,true); }
});
window.addEventListener('beforeunload',event => { if (dirty || pending || batch.hasDraft()) event.preventDefault(); });
request('/api/session').then(enter).catch(error => {
  if (error.status===401) return;
  if (portalSession) {
    $('login-title').textContent=error.status===403 ? '当前账号无权访问目录' : '暂时无法打开目录';
    message(error.status===403 ? '请返回工作门户，或联系目录授权人员核对权限。' : '请稍后刷新页面重试。',true,'login-status');
  } else message(error.message,true,'login-status');
});
