import {splitActorRole,actorRoleValue} from './actor-selection.js';

export const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
export const array = value => Array.isArray(value) ? value : [];
export function reviewIdentityName(user) {
  const name = user?.name || '';
  return /^local-(?:pmo|recorder|dept-\d+|authority)$/u.test(user?.id) ? name.replace(/（演练）$/u, '') : name;
}
export const short = (value, limit = 70) => String(value || '').length > limit ? String(value).slice(0, limit) + '…' : String(value || '');
export const statusNames = {pending:'待确认',confirmed:'已确认材料版本',planned:'计划中',frozen:'已冻结',needs_followup:'待续议',reviewed:'已完成走查',draft:'草稿',submitted:'已提交',open:'待跟进',in_progress:'跟进中',awaiting_review:'待指定人复核',closed:'已关闭',department:'部门内',cross_department:'跨部门',policy:'涉及制度决定',approve:'同意关闭',return:'退回补充'};
export const tag = (value, label) => `<span class="tag ${['confirmed','reviewed','closed','approve'].includes(value)?'green':['pending','needs_followup','awaiting_review','planned'].includes(value)?'amber':value==='frozen'?'blue':''}">${escape(label || statusNames[value] || value || '待明确')}</span>`;
export const button = (label, action, id = '', options = {}) => `<button class="button ${options.primary?'primary':''} ${options.small?'small':''} ${options.teal?'teal':''} ${options.danger?'danger':''}" data-action="${escape(action)}" data-id="${escape(id)}" ${options.disabled?'disabled':''} ${options.title?`title="${escape(options.title)}"`:''}>${escape(label)}</button>`;
export const empty = (title, message = '') => `<div class="empty"><strong>${escape(title)}</strong>${escape(message)}</div>`;
export const field = (label, value) => `<dt>${escape(label)}</dt><dd>${escape(value || '材料未填写')}</dd>`;
export const dateTime = value => value ? new Date(value).toLocaleString('zh-CN',{hour12:false}) : '—';
export const heading = (title, subtitle, actions = '') => `<div class="page-heading"><div><span class="eyebrow">联合评审工作区</span><h1>${escape(title)}</h1><p class="subtitle">${escape(subtitle)}</p></div><div class="button-row">${actions}</div></div>`;
export const choices = (items, valueKey = 'id', labelKey = 'name') => items.map(item => ({value:item[valueKey],label:item[labelKey]}));
export function options(items, selected = '', blank = '') {
  return `${blank!==null?`<option value="">${escape(blank || '请选择')}</option>`:''}${items.map(item=>`<option value="${escape(item.value)}" ${String(selected)===String(item.value)?'selected':''} ${item.disabled?'disabled':''}>${escape(item.label)}</option>`).join('')}`;
}

let dialogContext;
let submitting = false;
const dialog = document.querySelector('#work-dialog');
const form = document.querySelector('#dialog-form');
const retained = new Map();
export const dirtyDialogs = new Set();
export function dialogOpen() { return dialog.open; }
function actorPositions(roles,actor){
  const items=(roles[actor.department]||[]).map(value=>({value,label:value}));
  if(actor.position&&!items.some(item=>item.value===actor.position))items.push({value:actor.position,label:`${actor.position}（原值保留，待核对）`,disabled:true});
  return options(items,actor.position,'请选择执行岗位');
}
function actorControl(item,value,attributes,labelId){
  const name=escape(item.name), prefix=`dialog-field-${name}`;
  const original=dialogContext.originalActor;
  const drafts=dialogContext.actorDrafts;
  const actor=splitActorRole(drafts.fixed,item.roles);
  return `<div class="actor-picker" role="group" aria-labelledby="${labelId}" ${attributes}>
    <input type="hidden" name="${name}" value="${escape(value)}">
    <div class="actor-picker-grid"><label for="${prefix}-department">执行部门<select id="${prefix}-department" data-actor-part="department">${options(Object.keys(item.roles).map(value=>({value,label:value})),actor.department,'未指定执行主体')}</select></label>
    <label for="${prefix}-position">执行岗位<select id="${prefix}-position" data-actor-part="position">${actorPositions(item.roles,actor)}</select></label></div>
    <div data-actor-virtual hidden><label for="${prefix}-virtual">虚拟角色<textarea id="${prefix}-virtual" data-actor-part="virtual" rows="2" maxlength="${item.max}" placeholder="例如申请人、申请人所在部门负责人">${escape(drafts.virtual)}</textarea></label></div>
    <div data-actor-documented hidden><label for="${prefix}-documented">材料所述办理角色<textarea id="${prefix}-documented" data-actor-part="documented" rows="2" maxlength="${item.max}">${escape(drafts.documented)}</textarea></label></div>
    ${original?`<p class="help actor-original">修改前的办理角色：${escape(original)}</p>`:''}
    <p class="help actor-mode-note" aria-live="polite"></p></div>`;
}
function syncActorControls(target){
  for(const item of dialogContext.fields.filter(item=>item.type==='actor')){
    const picker=document.getElementById(`dialog-field-${item.name}`),hidden=form.elements[item.name];
    const department=picker.querySelector('[data-actor-part="department"]'),position=picker.querySelector('[data-actor-part="position"]');
    const virtual=picker.querySelector('[data-actor-part="virtual"]');
    const documented=picker.querySelector('[data-actor-part="documented"]');
    const drafts=dialogContext.actorDrafts;
    if(target===department){
      drafts.fixed=department.value;
      position.innerHTML=actorPositions(item.roles,{department:department.value,position:''});
    }else if(target===position)drafts.fixed=actorRoleValue(department.value,position.value);
    else if(target===virtual)drafts.virtual=virtual.value;
    else if(target===documented)drafts.documented=documented.value;
    const kind=form.elements.walkthrough_actor_kind?.value;
    const control=kind==='process_control', named=kind==='documented_role';
    const modeSelect=form.elements.actor_assignment_mode;
    if(modeSelect)modeSelect.disabled=control||named;
    const mode=modeSelect?.value;
    const fixed=!control&&!named&&(!mode||mode==='fixed_department');
    const company=!control&&!named&&mode==='company_wide';
    hidden.value=control?'':named?drafts.documented:fixed?drafts.fixed:company?drafts.virtual:dialogContext.originalActor;
    document.getElementById(picker.getAttribute('aria-labelledby')).hidden=company||named;
    picker.querySelector('.actor-picker-grid').hidden=!fixed;
    picker.querySelector('[data-actor-virtual]').hidden=!company;
    picker.querySelector('[data-actor-documented]').hidden=!named;
    documented.disabled=!named;
    virtual.disabled=!company;
    department.disabled=!fixed;position.disabled=!fixed||!department.value;
    picker.querySelector('.actor-mode-note').textContent=control?'本步只标记流程起止或按已有结果流转。保存后办理角色留空。':named?'沿用材料明确写出的身份。具体目录岗位可在核对后选定。':fixed?'选择执行部门后，再选择该部门的岗位。':company?'填写本步骤的办理身份。具体由谁承担，可在部门分配规则中说明。':'办理角色沿用修改前的内容。请在部门分配规则中说明如何确定执行主体。';
  }
}
function controlHtml(item, value, attributes, labelId) {
  const name = escape(item.name);
  if (item.type === 'actor') return actorControl(item,value,attributes,labelId);
  if (item.type === 'checks') return `<div class="check-list" role="group" aria-labelledby="${labelId}" ${attributes}>${item.choices.map(choice=>`<label class="check-item"><input type="checkbox" name="${name}" value="${escape(choice.value)}" ${array(value).includes(choice.value)?'checked':''}><span>${escape(choice.label)}</span></label>`).join('') || '<span class="subtle-text">暂无可选项</span>'}</div>`;
  const control = `name="${name}" ${attributes} ${item.required?'required':''} ${item.max?`maxlength="${item.max}"`:''}`;
  if (item.type === 'textarea') return `<textarea ${control} rows="${item.rows||3}" ${item.readOnly?'readonly':''} placeholder="${escape(item.placeholder||'')}">${escape(value)}</textarea>`;
  if (item.type === 'select') return `<select ${control}>${options(item.choices, value, item.blank || '待明确 / 暂不指定')}</select>`;
  if (item.type === 'file') return `<input type="file" ${control} accept=".json,application/json" ${item.multiple===false?'':'multiple'} ${item.directory?'webkitdirectory':''}><span class="subtle-text">${value?.length?`已保留上次选择的 ${value.length} 个文件；重新选择将替换本项。`:''}</span>`;
  return `<input type="${item.type || 'text'}" ${control} value="${escape(value)}" placeholder="${escape(item.placeholder||'')}">`;
}
function fieldHtml(item, value) {
  const name = escape(item.name);
  const id = `dialog-field-${name}`, labelId = `${id}-label`;
  const helpId = `field-help-${name}`, statusId = `field-status-${name}`;
  const descriptions = [item.help ? helpId : '', item.status ? statusId : ''].filter(Boolean).join(' ');
  const attributes = `id="${id}" ${descriptions ? `aria-describedby="${descriptions}"` : ''}`;
  const label = `${escape(item.label)}${item.required ? '<span aria-hidden="true"> *</span>' : ''}`;
  const caption = ['checks','actor'].includes(item.type) ? `<span class="form-label" id="${labelId}">${label}</span>` : `<label for="${id}">${label}</label>`;
  return `<div class="form-field ${item.full?'full':''}">${caption}${controlHtml(item,value,attributes,labelId)}${item.help?`<span class="help" id="${helpId}">${escape(item.help)}</span>`:''}${item.status?`<p class="field-status" id="${statusId}" aria-live="polite"></p>`:''}</div>`;
}
export function dialogValues() {
  const values = {};
  if (!dialogContext) return values;
  const data = new FormData(form);
  for (const item of dialogContext.fields) {
    if (item.type==='file') {const selected=form.elements[item.name]?.files;values[item.name] = selected?.length?selected:dialogContext.restored[item.name];}
    else if(item.type==='select')values[item.name]=form.elements[item.name].value;
    else values[item.name] = item.type==='checks' ? data.getAll(item.name) : String(data.get(item.name) ?? '');
  }
  return values;
}
export function openDialog({key,title,fields,values={},description='',submit='保存',onSubmit,onSaved,userId,baseRevision,getRevision,trackInitialValues=false,transient=false}) {
  const retentionKey = `${userId}:${key}`;
  const restored = {...values,...(transient?undefined:retained.get(retentionKey))};
  const initialValues = trackInitialValues ? restored.__initialValues ?? values : undefined;
  dialogContext = {key:retentionKey,fields,onSubmit,onSaved,restored,baseRevision:restored.__baseRevision??baseRevision,getRevision,initialValues,transient};
  if(fields.some(item=>item.type==='actor')){
    const original=(initialValues??values).current_actor_role??'';
    dialogContext.originalActor=original;
    dialogContext.actorDrafts=restored.__actorDrafts??{fixed:original,virtual:original,documented:original};
  }
  document.querySelector('#dialog-title').textContent = title;
  document.querySelector('#dialog-submit').textContent = submit;
  const closeLabel=transient?'取消':'保留输入并关闭';
  dialog.querySelector('header [data-close-dialog]').setAttribute('aria-label',closeLabel);
  dialog.querySelector('footer [data-close-dialog]').textContent=closeLabel;
  document.querySelector('#dialog-retention').hidden=transient;
  document.querySelector('#dialog-body').innerHTML = `${description?`<div class="form-callout">${escape(description)}</div>`:''}<div class="form-grid">${fields.map(item=>fieldHtml(item,restored[item.name]??(item.type==='checks'?[]:''))).join('')}</div>`;
  document.querySelector('#dialog-error').hidden = true;
  syncActorControls();
  updateFieldStatuses();
  dialog.showModal();
  document.querySelector('#dialog-body').scrollTop=0;
}
export function closeDialog(discard = false) {
  if(submitting&&!discard)return;
  if (dialogContext) {
    if (discard) { retained.delete(dialogContext.key); dirtyDialogs.delete(dialogContext.key); }
    else if (dirtyDialogs.has(dialogContext.key)) retainDialog(dialogValues());
  }
  dialog.close(); dialogContext = null;
  window.dispatchEvent(new Event('draftstatechange'));
}
function retainDialog(values) {
  retained.set(dialogContext.key,{...values,__baseRevision:dialogContext.baseRevision,__initialValues:dialogContext.initialValues,__actorDrafts:dialogContext.actorDrafts});
}
function updateFieldStatuses(){
  const fields=dialogContext.fields.filter(item=>item.status);
  if(!fields.length)return;
  const values=dialogValues();
  for(const item of fields){
    const status=document.getElementById(`field-status-${item.name}`),text=item.status(values);
    if(status.textContent!==text)status.textContent=text;
  }
}
form.addEventListener('input',event=>{
  if (!dialogContext || dialogContext.transient) return;
  syncActorControls(event.target);
  dirtyDialogs.add(dialogContext.key); retainDialog(dialogValues());
  updateFieldStatuses();
  window.dispatchEvent(new Event('draftstatechange'));
});
form.addEventListener('submit',async event=>{
  event.preventDefault(); if (!dialogContext) return;
  if(submitting)return;
  const submit = document.querySelector('#dialog-submit');
  const error = document.querySelector('#dialog-error');
  const submittedValues=dialogValues();
  const {onSaved}=dialogContext;
  const lockedControls=[...form.elements].filter(control=>!control.disabled);
  lockedControls.forEach(control=>{control.disabled=true;});
  submitting=true;submit.disabled = true; error.hidden = true;
  try { await dialogContext.onSubmit(submittedValues,dialogContext.baseRevision,dialogContext.initialValues); closeDialog(true); }
  catch (failure) {
    error.textContent = failure.message; error.hidden = false;
    if(failure.status===409){dialogContext.baseRevision=dialogContext.getRevision?.()??dialogContext.baseRevision;if(!dialogContext.transient)retainDialog(submittedValues);}
    return;
  }
  finally { submitting=false;lockedControls.forEach(control=>{control.disabled=false;});submit.disabled = false; }
  onSaved?.();
});
form.addEventListener('click',event=>{if(event.target.closest('[data-close-dialog]')) closeDialog();});
dialog.addEventListener('cancel',event=>{event.preventDefault();closeDialog();});
