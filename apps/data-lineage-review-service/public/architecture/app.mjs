import { ArchitectureScene } from './scene.mjs';
import { createInputInspector } from './input-inventory.mjs';
import { readModel, extendModel, fromTrace, isContainer, types, natures, directions, statuses, traceForScope } from './model.mjs';
import { project, selectionAt, levelNames, relationLabel, scopeModel } from './rollup.mjs';
import { excludedBusinessFields, businessScope, withSampleKeys, tableNeighborhood, fieldNeighborhood } from './business-view.mjs';
import { createFieldPicker } from './field-picker.mjs';
import { createGovernance } from './governance.mjs';

const $ = id => document.getElementById(id);
const openGovernance=createGovernance($('model-review'),notify);
let reviewBasis=null;
const inputInspector=createInputInspector($('input-inspector'),example=>{
  const url=new URL(location.href);
  for (const key of ['inputs','inputCode','field','row','match']) url.searchParams.delete(key);
  let scopeId=example.scopeId;
  if (scopeId===undefined) {
    const current=fullModel.scopes.get(url.searchParams.get('scope'));
    const choices=[...fullModel.scopes.values()].filter(s=>s.relationIds.includes(example.relationId));
    scopeId=current?.relationIds.includes(example.relationId)?current.id:choices.sort((a,b)=>a.relationIds.length-b.relationIds.length)[0]?.id;
  }
  url.searchParams.set('scope',scopeId ?? ''); url.searchParams.set('level','field');
  url.searchParams.set('relation',example.relationId);
  if (example.rowKey!==undefined) url.searchParams.set('row',example.rowKey);
  if (example.matchId!==undefined) url.searchParams.set('match',example.matchId);
  history.replaceState(null,'',url);
  showModel(fullModel,origin);
});
$('input-inspector').addEventListener('close',()=>{
  const url=new URL(location.href);
  if (url.searchParams.has('inputs')) {
    url.searchParams.delete('inputs'); url.searchParams.delete('inputCode'); history.replaceState(null,'',url);
  }
});
const inputButton=button('填写与审批',()=>inputInspector.open());
inputButton.hidden=true; $('import').before(inputButton);
const symbols = {table:'cube',field:'sphere',owner:'owner',system:'system',document:'file'};
let fullModel, view, anchor, choices = [];
let scoped, business, exclusions, focusTable, focusField;
const picksByScope=new Map();
let pickedFields=new Set();
const openFieldPicker=createFieldPicker($('field-picker'),applyFieldPicks);
let model, scene, selected, isRelation = false, expanded = new Set(), appendFile = false, loadTicket = 0, origin = '';
let noticeTimer;
let workspaceHidden=Boolean(window.frameElement?.hidden), localModelPending=false, loadingFile=0;
let rendererUnavailable=false;
function resumeScene() {
  try {
    scene.resume();
    if (rendererUnavailable) {
      $('scene-message').hidden=true;
      for (const id of ['fit','zoom-in','zoom-out']) $(id).disabled=false;
      $('focus').disabled=!selected;
    }
    rendererUnavailable=false;
  } catch {
    rendererUnavailable=true;
    $('scene-message').hidden=false;
    $('scene-message').textContent='三维场景需要 WebGL 2。目录和关系清单仍可使用。';
    for (const id of ['fit','focus','zoom-in','zoom-out']) $(id).disabled=true;
  }
}
window.addEventListener('map-workspace:hide',()=>{
  workspaceHidden=true;
  scene?.pause();
});
window.addEventListener('map-workspace:show',()=>{
  workspaceHidden=false;
  if (scene) resumeScene();
});
window.addEventListener('map-workspace:dirty',event=>{
  if (loadingFile || localModelPending) event.preventDefault();
});
function el(tag, content, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}
function icon(name, extra='') {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns,'svg'), use = document.createElementNS(ns,'use');
  svg.setAttribute('class', 'icon ' + extra); svg.setAttribute('aria-hidden','true');
  use.setAttribute('href','/architecture/icons.svg#'+name); svg.append(use); return svg;
}
function button(label, run, className) {
  const b = el('button',undefined,className); b.type='button'; b.addEventListener('click',run);
  if (label) b.append(el('span',label)); return b;
}
function dot(color) { const s=el('i',undefined,'swatch'); s.style.backgroundColor=color; return s; }
function place(e) { return [model.systems.get(e.systemId)?.name,model.elements.get(e.tableId)?.name].filter(Boolean).join(' / '); }
function fieldPath(e) {
  const table=model.elements.get(e.tableId);
  return model.systems.get(e.systemId).name+' / '+(table.code || table.name)+'.'+(e.code || e.name);
}
function notify(message) {
  clearTimeout(noticeTimer); $('notice').textContent=message; $('notice').hidden=false;
  noticeTimer=setTimeout(() => { $('notice').hidden=true; },4500);
}
function choose(id, relation=false, remember=true) {
  if (!(relation ? view.relations : view.elements).has(id)) return;
  if (remember) anchor = relation ? {relation:true, members:view.level === 'field' ? [id] : view.relations.get(id).members} : {element:view.elements.get(id)};
  if (remember) syncRelationLocation();
  choices=[];
  selected=id; isRelation=relation;
  if (!relation) expanded.add(view.elements.get(id).systemId);
  scene?.select(id,relation);
  $('focus').disabled=!scene || rendererUnavailable;
  renderTree(); renderDetail();
  if (!$('relations-pane').hidden) renderRelations();
}
function treeRow(e) {
  const b=button(e.name,() => choose(e.id),e.type==='field'?'field-row':'');
  b.prepend(icon(e.kind==='offline'?'file':symbols[e.type])); b.title=[place(e),e.name,e.code].filter(Boolean).join(' / ');
  b.setAttribute('aria-current',String(!isRelation && selected===e.id));
  if (e.type!=='field') return b;
  const row=el('div',undefined,'pick-tree-field'), check=el('input');
  check.type='checkbox'; check.value=e.id; check.checked=pickedFields.has(e.id);
  check.setAttribute('aria-label','勾选字段 '+b.title);
  check.onchange=()=>{
    const next=initialFieldPicks();
    if (check.checked) next.add(e.id); else next.delete(e.id);
    applyFieldPicks(next,e.id);
    [...$('tree').querySelectorAll('input')].find(input=>input.value===e.id)?.focus({preventScroll:true});
  };
  row.append(check,b); return row;
}
function renderTree() {
  const q=$('search').value.trim().toLowerCase(), root=$('tree');
  root.replaceChildren();
  const match=(...values) => values.filter(Boolean).join(' ').toLowerCase().includes(q);
  for (const s of model.systems.values()) {
    const items=[...view.elements.values()].filter(e => e.systemId===s.id);
    const systemMatch=match(s.name,s.id,s.code);
    if (view.level === 'system') {
      if (systemMatch) root.append(treeRow(view.elements.get(s.id)));
      continue;
    }
    const visible=items.filter(e => !q || systemMatch || match(e.name,e.code,e.id,model.departments.get(e.departmentId)?.name));
    if (q && !visible.length && !systemMatch) continue;
    const open=!!q || expanded.has(s.id);
    const heading=button(s.name,() => {
      if (q) { $('search').value=''; expanded.add(s.id); }
      else if (open) expanded.delete(s.id); else expanded.add(s.id);
      renderTree();
    },'system-row');
    heading.prepend(icon(open?'down':'chevron','twist'),icon(s.kind==='offline'?'file':'system')); heading.append(el('small',String(items.length)));
    heading.setAttribute('aria-expanded',String(open)); root.append(heading);
    if (!open) continue;
    const branch=el('div',undefined,'branch');
    for (const table of items.filter(isContainer)) {
      const fields=items.filter(e => e.tableId===table.id);
      if (!visible.includes(table) && !fields.some(f => visible.includes(f))) continue;
      branch.append(treeRow(table),...fields.filter(f => visible.includes(f) || visible.includes(table)).map(treeRow));
    }
    branch.append(...visible.filter(e => e.type==='owner').map(treeRow));
    if (!items.length) branch.append(el('p','尚未加入元素','empty'));
    root.append(branch);
  }
  if (!root.children.length) root.append(el('p',q?'没有匹配项':'尚未加入系统','empty'));
}
function section(title) {
  const block=el('section',undefined,'detail-section'); block.append(el('h3',title)); $('detail').append(block); return block;
}
function properties(rows) {
  const dl=el('dl');
  for (const [key,value] of rows) {
    const dd=el('dd'); dd.append(value); dl.append(el('dt',key),dd);
  }
  return dl;
}
function elementLink(e) { return button(e.name,() => choose(e.id)); }
function related(e, context) {
  const b=button(e.name,() => choose(e.id),'related'); b.prepend(icon(symbols[e.type])); b.title=[place(e),e.name].join(' / ');
  b.append(el('small',context || types.get(e.type),'end')); return b;
}
function detailHeader(kind,label,title,code) {
  const top=el('div',undefined,'detail-top'), chip=el('span',undefined,'type-chip');
  chip.append(icon(kind),label); top.append(chip,el('h2',title));
  if (code) top.append(el('div',code,'technical')); $('detail').append(top);
  if (reviewBasis && origin==='configured' && selected) {
    const group=isRelation && view.level!=='field' ? view.relations.get(selected) : null;
    if (!group || group.members.length===1) {
      const key=group?group.members[0]:selected, subject=isRelation?'relation':view.elements.get(selected)?.type==='system'?'system':'element';
      const subjectTitle=isRelation ? [model.elements.get(model.relations.get(key).source).name,model.elements.get(model.relations.get(key).target).name].join(' ／ ') : title;
      top.append(button('核对与评审记录',()=>openGovernance(reviewBasis,subject,key,subjectTitle),'detail-action'));
    } else top.append(el('p','选择下方一条原始关系后，可登记核对依据和评审记录。','detail-note'));
  }
  return top;
}
function countLabel(group) {
  return '候选 '+group.counts.candidate+' · 已确认 '+group.counts.confirmed+(group.hasTraceKeys?' · 含追溯依据':'');
}
function stepTo(level, nextAnchor) {
  anchor=nextAnchor;
  changeLevel(level,true,true);
  if (selected && !$('stage').hidden) scene?.focus();
}
function syncRelationLocation() {
  const url=new URL(location.href);
  if (!anchor?.relation || anchor.members.length!==1 || url.searchParams.get('relation')!==anchor.members[0]) {
    url.searchParams.delete('row'); url.searchParams.delete('match');
  }
  if (anchor?.relation && anchor.members.length===1) url.searchParams.set('relation',anchor.members[0]);
  else url.searchParams.delete('relation');
  if (view.level==='table' && model.gapsByTable?.has(anchor?.element?.id)) url.searchParams.set('gap',anchor.element.id);
  else url.searchParams.delete('gap');
  history.replaceState(null,'',url);
}
function memberButton(title, note, run) {
  const b=button(title,run,'member-row');
  b.append(el('small',note)); return b;
}
function fieldMember(id) {
  const r=model.relations.get(id), [a,b]=ordered(r,model);
  return memberButton(a.name+' '+connector(r)+' '+b.name,
    fieldPath(a)+' '+connector(r)+' '+fieldPath(b)+' · '+statuses.get(r.status),
    ()=>stepTo('field',{relation:true,members:[id]}));
}
function groupTitle(r,graph=view) {
  const [a,b]=ordered(r,graph);
  if (a.id===b.id) return a.name+'（内部关系）';
  return a.name+' '+connector(r)+' '+b.name;
}
function showGroup(r) {
  detailHeader('link',levelNames.get(view.level)+'汇总',r.systemPair?groupTitle(r):relationLabel(r));
  if (r.systemPair) {
    section('业务字段关系').append(properties([['候选',String(r.counts.candidate)],['已确认',String(r.counts.confirmed)]]));
    const tables=project(model,'table');
    const ids=new Set(r.members.map(id=>tables.groupByRelation.get(id)));
    const detail=section('按表查看 · '+ids.size);
    for (const group of [...ids].map(id=>tables.relations.get(id)).sort((a,b)=>b.members.length-a.members.length)) {
      detail.append(memberButton(groupTitle(group,tables),relationLabel(group)+' · '+countLabel(group),
        ()=>stepTo('table',{relation:true,members:group.members})));
    }
    return;
  }
  if (view.level==='table' && r.members.length===1) {
    const relation=model.relations.get(r.members[0]);
    if (relation.sourceRelationId && relation.rowTrace) {
      const t=relation.rowTrace, sample=section('本单字段对应');
      sample.append(el('code',t.parentKey+' = '+t.referenceKey,'sample-key'),
        el('p',statuses.get(relation.status)+' · '+t.date+' 归档','detail-note'));
      for (const row of t.rows) {
        sample.append(el('b',row.label+' · '+(row.lookupValue ?? row.key),'sample-row'));
        for (const m of row.matches) sample.append(el('p',m.label+' · '+t.childKey.split('.').at(-1)+' '+m.id,'detail-note'));
      }
      const refs=el('details',undefined,'source-reference');
      refs.append(el('summary','字段依据与出处'),el('p',relation.evidence,'detail-note'));
      for (const path of t.sources) refs.append(el('p',path,'detail-note'));
      sample.append(refs,button('下钻到字段关系',()=>stepTo('field',{relation:true,members:[relation.id]}),'detail-action'));
      return;
    }
  }
  const sides=section('汇总端点');
  for (const [key,id] of [['A',r.source],['B',r.target]]) {
    const e=view.elements.get(id);
    const label=e.type==='system'?e.name:place(e)+' / '+e.name;
    sides.append(memberButton(key+' · '+label,'查看'+(e.type==='system'?'系统':'数据表'),()=>choose(id)));
  }
  section(r.hasTraceKeys?'业务字段关系统计':'字段关系统计').append(properties([
    ['方向',directions.get(r.direction)],['候选',String(r.counts.candidate)],['已确认',String(r.counts.confirmed)],
  ]));
  if (view.level==='system') {
    const drill=section('表级关系');
    drill.append(button('下钻到表级',()=>stepTo('table',{relation:true,members:r.members}),'detail-action'));
  }
  const members=section(r.hasTraceKeys?'字段关系与追溯依据':'下钻至字段关系 · '+r.members.length);
  for (const id of r.members) members.append(fieldMember(id));
}
function showElementNotes(e) {
  const table=e.type==='field'?model.elements.get(e.tableId):e;
  const gaps=model.gapsByTable?.get(table.id);
  if (gaps) {
    const box=section('依据缺口');
    for (const gap of gaps) {
      box.append(el('strong',gap.title,'gap-title'),el('p',gap.detail,'detail-note'));
      for (const ref of gap.evidence || []) {
        const item=el('div',undefined,'gap-evidence');
        item.append(el('b',ref.title),el('p',ref.detail),el('small',ref.source));
        box.append(item);
      }
    }
  }
  if(e.type==='document' && e.inventoryObject) {
    section('填写与审批').append(button('查看本表单的填写与审批依据',()=>inputInspector.open(e.inventoryObject),'member-row'));
  }
  if (e.type==='field' && table.inventoryObject) {
    const items=fullModel.data.inputInventory.rows.filter(r=>r.system+' / '+r.table===table.inventoryObject && !r.code && r.name===e.name);
    if (items.length===1) section('填写与审批').append(button('查看此项的办理与填写依据',
      ()=>inputInspector.open(table.inventoryObject,'',e.name),'member-row'));
  }
  if (table.type==='table' && fullModel.data.inputInventory) {
    const system=model.systems.get(table.systemId).name, name=table.code?.replace(/^dbo\./,'') || table.name;
    const code=e.type==='field'?e.code:'';
    const object=system+' / '+name;
    const rows=fullModel.data.inputInventory.rows.filter(r=>r.system===system && r.table===name && (!code || r.code===code) ||
      !code && r.contextTables?.includes(object));
    if (rows.length) {
      const box=section('填写与审批');
      const answers=rows.filter(r=>r.businessMethod);
      if (answers.length) {
        const summary=el('details',undefined,'source-reference');
        summary.append(el('summary','业务已答 · '+answers.length+' 项'));
        for (const row of answers) summary.append(button(row.businessName+' · '+row.businessMethod,
          ()=>inputInspector.open(row.system+' / '+row.table,row.code,row.name),'member-row'));
        box.append(summary);
      }
      box.append(button(code?'查看此字段的填写依据':'查看本表字段的填写依据',()=>inputInspector.open(object,code),'member-row'));
    }
  }
  if (e.note) section('业务说明').append(el('p',e.note,'detail-note'));
  if (!e.reviewReferences?.length) return;
  const refs=section('可供核对的材料');
  for (const ref of e.reviewReferences) {
    const item=el('details',undefined,'source-reference');
    item.append(el('summary',ref.title),el('p',ref.detail,'detail-note'),el('small',ref.source));
    refs.append(item);
  }
}
function showRowTrace(trace) {
  const box=section('按单据行追溯');
  if (trace.rows.some(row=>row.matches.length===2) && trace.rows.every(row=>row.matches.length<=2)) {
    box.classList.add('compare-branches');
  }
  const condition=el('div',undefined,'trace-rule');
  condition.append(el('code',trace.parentKey+' = '+trace.referenceKey),el('code',trace.condition));
  box.append(condition);
  const label=el('label',trace.parentLabel+' · '+trace.date+' 归档','trace-label');
  const select=el('select');
  for (const row of trace.rows) select.add(new Option(row.label+'（'+row.matches.length+' 条）',row.key));
  select.selectedIndex=Math.max(0,trace.rows.findIndex(row=>row.matches.length>1));
  const params=new URLSearchParams(location.search), rowKey=params.get('row');
  if (params.get('relation')===selected && trace.rows.some(r=>r.key===rowKey)) select.value=rowKey;
  label.append(select);
  const branches=el('div',undefined,'trace-branches');
  branches.setAttribute('aria-live','polite');
  function appendCrossChecks(container,refs) {
    for (const ref of refs ?? []) {
      const link=el('a',ref.label), url=new URL(location.href);
      url.search=new URLSearchParams({scope:ref.scopeId,relation:ref.relationId,row:ref.rowKey}).toString();
      link.href=url.href; container.append(link);
    }
  }
  function renderBranches() {
    const row=trace.rows[select.selectedIndex];
    const locationParams=new URLSearchParams(location.search);
    const focus=locationParams.get('relation')===selected && locationParams.get('row')===row.key ? locationParams.get('match') : null;
    branches.replaceChildren();
    branches.classList.toggle('trace-pair',row.matches.length===2);
    if (trace.recordKey) branches.append(el('code',trace.recordKey+' = '+row.key));
    branches.append(el('code',trace.parentKey+' = '+(row.lookupValue ?? row.key)),el('strong',trace.childLabel+' · '+row.matches.length+' 条'));
    if (row.note || !row.matches.length) branches.append(el('p',row.note || '本次归档未匹配到明细。','detail-note'));
    for (const match of row.matches) {
      const branch=el('div',undefined,'trace-branch');
      if (focus===match.id) {
        branch.setAttribute('aria-current','true');
        requestAnimationFrame(()=>{if(branch.isConnected) branch.scrollIntoView({block:'nearest'});});
      }
      branch.append(el('b',match.label),el('code',trace.childKey.split('.').at(-1)+' = '+match.id),
        el('code',trace.referenceKey.split('.').at(-1)+' = '+match.reference));
      if (match.detail) branch.append(el('small',match.detail));
      if (match.observations) {
        const o=match.observations, item=el('details',undefined,'source-reference');
        item.append(el('summary',o.title));
        for (const f of o.fields) {
          const line=el('div',undefined,'observed-field');
          line.append(el('span',f.label),el('b',f.value));
          if (f.inputField) {
            const [system,table,code]=f.inputField;
            const link=button('字段依据',()=>inputInspector.open(system+' / '+table,code),'observed-input');
            link.setAttribute('aria-label',f.label+'的字段依据'); line.append(link);
          } else {
            const link=el('a','取数依据'), url=new URL(location.href);
            url.search=new URLSearchParams({scope:f.scopeId,relation:f.relationId}).toString();
            link.href=url.href; link.setAttribute('aria-label',f.label+'的取数依据'); line.append(link);
          }
          item.append(line);
        }
        if (o.note) item.append(el('p',o.note,'detail-note'));
        item.append(el('small',o.source));
        branch.append(item);
      }
      if (match.reviewInputs?.length) {
        const items=el('div',undefined,'trace-actions');
        items.setAttribute('role','group');
        items.setAttribute('aria-label','办理方式与填写依据');
        branch.append(el('small','办理方式与填写依据'));
        for (const ref of match.reviewInputs) {
          const label=ref.code || ref.name;
          items.append(button(label,()=>inputInspector.open(ref.system+' / '+ref.table,ref.code,ref.name),'review-input'));
        }
        branch.append(items);
      }
      const links=el('div',undefined,'trace-actions');
      for (const step of trace.follow || []) {
        const url=new URL(location.href);
        url.searchParams.delete('level'); url.searchParams.delete('inputs'); url.searchParams.delete('field'); url.searchParams.delete('match');
        const destination=traceForScope(fullModel.scopes.get(step.scopeId),fullModel.relations.get(step.relationId));
        if (model.relations.get(step.relationId)?.rowTrace!==destination) url.searchParams.set('scope',step.scopeId);
        url.searchParams.set('relation',step.relationId); url.searchParams.set('row',match.id);
        const link=el('a',step.label); link.href=url.href; links.append(link);
      }
      appendCrossChecks(links,match.crossChecks);
      if (links.childElementCount) branch.insertBefore(links,branch.querySelector('.source-reference'));
      branches.append(branch);
    }
    if (row.crossChecks?.length) {
      const links=el('div',undefined,'trace-actions');
      appendCrossChecks(links,row.crossChecks);
      branches.append(el('strong','同一行的对照记录'),links);
    }
    if (row.matches.length && trace.relatedScopes?.length) {
      const links=el('div',undefined,'trace-actions');
      for (const scope of trace.relatedScopes) {
        const link=el('a',scope.label), url=new URL(location.href);
        url.search=new URLSearchParams({scope:scope.scopeId,level:'table'}).toString();
        link.href=url.href; links.append(link);
      }
      branches.append(el('strong','关联表级视图'),links);
    }
  }
  select.onchange=()=>{
    const url=new URL(location.href); url.searchParams.set('relation',selected); url.searchParams.set('row',select.value);
    url.searchParams.delete('match');
    history.replaceState(null,'',url); renderBranches();
  };
  renderBranches();
  const refs=el('details',undefined,'source-reference');
  refs.append(el('summary','归档查询与结果'));
  for (const path of trace.sources) refs.append(el('p',path,'detail-note'));
  box.append(refs,label,branches);
}
function showParent(e) {
  const system=e.type==='system';
  detailHeader(e.kind==='offline'?'file':symbols[e.type],system?(e.kind==='offline'?'线下资料区':'系统'):types.get(e.type),e.name,e.code);
  showElementNotes(e);
  if (!system) {
    const owners=(e.ownerIds || []).map(id=>model.elements.get(id).name);
    const area=model.systems.get(e.systemId);
    section('元素属性').append(properties([[area.kind==='offline'?'所在区域':'所属系统',area.name],
      ['所属部门',model.departments.get(e.departmentId)?.name || '待补'],['数据责任方',owners.join('、') || '待补']]));
  }
  const catalog=$('technical-fields').checked ? scoped : business;
  const children=[...catalog.elements.values()].filter(row=>system ? isContainer(row) && row.systemId===e.id : row.tableId===e.id);
  const next=system?'table':'field';
  const heading=system?(e.kind==='offline'?'下钻至业务资料':children.some(c=>c.type==='document')?'下钻至数据表与资料':'下钻至数据表'):'下钻至字段';
  const items=section(heading+' · '+children.length);
  if (!children.length) items.append(el('p','尚未补入','detail-note'));
  for (const child of children) items.append(button(child.name,()=>stepTo(next,{element:child}),'related'));
  const groups=[...view.relations.values()].filter(r=>r.source===e.id || r.target===e.id);
  const box=section('汇总关系 · '+groups.length);
  if (!groups.length) box.append(el('p','当前没有关联的字段关系。','detail-note'));
  for (const r of groups) box.append(memberButton(groupTitle(r),relationLabel(r)+' · '+countLabel(r),()=>choose(r.id,true)));
}
function renderDetail() {
  $('detail').replaceChildren();
  if (choices.length>1) {
    const box=section('选择要查看的'+(anchor.relation?'关系':'元素')+' · '+choices.length);
    for (const id of choices) {
      if (anchor.relation && view.level==='field') box.append(fieldMember(id));
      else if (anchor.relation) {
        const group=view.relations.get(id);
        box.append(memberButton(groupTitle(group),relationLabel(group)+' · '+countLabel(group),()=>choose(id,true)));
      } else box.append(button(view.elements.get(id).name,()=>choose(id),'related'));
    }
    return;
  }
  if (!selected) { $('detail').append(el('p','选择系统目录或场景中的元素，查看属性和关系。','empty')); return; }
  if (view.level!=='field') {
    if (isRelation) showGroup(view.relations.get(selected));
    else showParent(view.elements.get(selected));
    return;
  }
  if (isRelation) {
    const r=model.relations.get(selected);
    if (r.rowTrace) {
      const t=r.rowTrace;
      const heading=detailHeader('link','字段关系',t.parentLabel+'与'+t.childLabel,r.id+' · '+natures.get(r.nature));
      const meta=el('div',undefined,'trace-meta');
      meta.append('状态 ',el('b',statuses.get(r.status)),'　方向 ',el('span',directions.get(r.direction)));
      heading.append(meta);
      showRowTrace(t);
    } else {
      detailHeader('link','字段关系',natures.get(r.nature),r.id);
      section('关系属性').append(properties([['状态',statuses.get(r.status)],['方向',directions.get(r.direction)]]));
    }
    const endpoints=section('字段端点');
    for (const [k,id] of [['A',r.source],['B',r.target]]) {
      const e=model.elements.get(id); endpoints.append(el('p',k+' · '+fieldPath(e),'detail-note'),related(e));
    }
    section('关系依据').append(el('p',r.evidence || '尚未补入','detail-note'));
    if(origin==='trace'){
      const link=el('a','核对这条血缘关系 ↗','detail-action');
      link.href='/trace?'+new URLSearchParams({field:r.source,relation:r.id});link.target='_blank';link.rel='noopener';$('detail').append(link);
    }
    const provenance=r.provenance;
    if (typeof provenance?.source==='string') {
      const rows=[['来源',provenance.source]];
      if (provenance.recordId) rows.push(['来源记录',String(provenance.recordId)]);
      if (provenance.sourceStatus) rows.push(['原始标注',String(provenance.sourceStatus)]);
      section('依据位置').append(properties(rows));
    }
    return;
  }
  const e=model.elements.get(selected), dep=model.departments.get(e.departmentId);
  detailHeader(symbols[e.type],types.get(e.type),e.name,e.code || (['owner','document'].includes(e.type) ? '' : e.id));
  showElementNotes(e);
  const department=el('span'); department.append(dot(dep?.color || '#8392a5'),dep?.name || '待补');
  const area=model.systems.get(e.systemId);
  const rows=[[area.kind==='offline'?'所在区域':'所属系统',area.name],['所属部门',department]];
  if (e.type!=='owner') {
    const holders=el('span');
    for (const [i,id] of (e.ownerIds || []).entries()) { if(i) holders.append('、'); holders.append(elementLink(model.elements.get(id))); }
    rows.push(['数据责任方',holders.childNodes.length?holders:'待补']);
  }
  if (e.type==='field') {
    const container=model.elements.get(e.tableId);
    rows.push([container.type==='document'?'所在资料':'所在表',elementLink(container)],['数据类型',e.dataType || '待补']);
    if (exclusions.has(e.id)) rows.push(['统计口径',exclusions.get(e.id)+' · 仅供追溯']);
  }
  if (origin==='trace' && e.type==='field') rows.push(['评审范围',e.excluded?'已退出，保留历史':'当前范围']);
  const source=[e.sourceFile,e.sourceLocation,e.sourcePointer].filter(Boolean).join(' / ');
  if (source) rows.push(['原始位置',source]);
  section('元素属性').append(properties(rows));
  const children=[...model.elements.values()].filter(child => e.type==='owner' ? child.ownerIds?.includes(e.id) : child.tableId===e.id);
  if (e.type!=='field') {
    const box=section((e.type==='document'?'资料字段':e.type==='table'?'表内字段':'负责的元素')+' · '+children.length);
    if (!children.length) box.append(el('p','尚未补入','detail-note'));
    for (const child of children) box.append(related(child,child.dataType));
  }
  const ids=new Set(e.type==='field'?[e.id]:children.filter(c=>c.type==='field').map(c=>c.id));
  const edges=[...model.relations.values()].filter(r=>ids.has(r.source)||ids.has(r.target));
  const block=section('字段关系 · '+edges.length);
  if (!edges.length) block.append(el('p',view.pickedFields?'当前选择下没有相关字段连线。':'当前数据集尚无相关字段连线。','detail-note'));
  for (const r of edges) {
    const [a,b]=ordered(r);
    const item=button(a.name+' '+connector(r)+' '+b.name,()=>choose(r.id,true),'related');
    item.title=place(a)+' / '+a.name+' '+connector(r)+' '+place(b)+' / '+b.name;
    item.prepend(icon('link')); item.append(el('small',statuses.get(r.status),'end')); block.append(item);
  }
  if (origin==='trace' && e.type==='field') {
    const matrix=el('a','治理此字段的 CRUD / RACI ↗','detail-action');matrix.href='/matrix?field='+encodeURIComponent(e.id);matrix.target='_blank';matrix.rel='noopener';$('detail').append(matrix);
    const link=el('a','打开字段血缘追溯 ↗','detail-action'); link.href='/trace?field='+encodeURIComponent(e.id); link.target='_blank'; link.rel='noopener';
    $('detail').append(link);
  }
}
function connector(r) {
  if (r.systemPair) return '—';
  if (r.direction==='unspecified') return '⋯';
  return r.nature==='correspondence' || r.direction==='association' ? '—' : '→';
}
function ordered(r, graph=model) {
  const ids=r.direction==='reverse'?[r.target,r.source]:[r.source,r.target]; return ids.map(id=>graph.elements.get(id));
}
function renderRelations() {
  const list=$('relation-list'); list.replaceChildren(); $('relation-count').textContent=view.relations.size;
  for (const r of view.relations.values()) {
    const b=button('',()=>choose(r.id,true),'rel-row');
    const [a,z]=ordered(r,view);
    for (const [i,node] of [a,z].entries()) {
      if (i===1) b.append(el('span',connector(r)));
      const cell=el('span',node.name);
      if (node.type!=='system') cell.append(el('small',place(node)));
      b.append(cell);
    }
    const grouped=view.level!=='field', n=grouped?r.counts.candidate+r.counts.confirmed:0;
    const suffix=grouped?(n?' · '+n+' 条':' · 追溯依据'):'';
    const tag=el('span',relationLabel(r)+suffix,'end');
    tag.append(el('small',grouped?countLabel(r):statuses.get(r.status))); b.append(tag);
    b.setAttribute('aria-current',String(isRelation && selected===r.id)); list.append(b);
  }
  if (!list.children.length) list.append(el('p',view.pickedFields?'所选字段在当前范围内没有已收录的直接关系。':'此数据集尚未补入字段关系。','empty'));
}
function switchView(spatial) {
  $('stage').hidden=!spatial; $('relations-pane').hidden=spatial;
  $('spatial-tab').setAttribute('aria-pressed',String(spatial)); $('relations-tab').setAttribute('aria-pressed',String(!spatial));
  if (spatial) scene?.draw(); else if (model) renderRelations();
}
function renderLegend() {
  const system=view.level==='system', departments=$('departments');
  departments.replaceChildren(); departments.hidden=system; departments.previousElementSibling.hidden=system;
  if (!system) {
    const present=new Set([...view.elements.values()].map(e=>e.departmentId ?? null));
    const legend=[...model.departments.values()].filter(d=>present.has(d.id));
    if (present.has(null)) legend.push({name:'部门待补',color:'#8392a5'});
    for (const d of legend) {
      const row=el('span',undefined,'department'); row.append(dot(d.color),d.name); departments.append(row);
    }
  }
  const hasDocuments=[...model.elements.values()].some(e=>e.type==='document');
  const keys=view.level==='field' ? [...types].filter(([t])=>t!=='document' || hasDocuments) : [[view.level,system?'系统':'数据表']];
  if (system && [...model.systems.values()].some(s=>s.kind==='offline')) keys.push(['document','线下资料区']);
  if (view.level==='table' && hasDocuments) keys.push(['document','业务资料']);
  document.querySelector('.type-key').replaceChildren(...keys.map(([type,name])=>{
    const row=el('span'); row.append(icon(symbols[type]),name); return row;
  }));
}
function initialFieldPicks() {
  if (!pickedFields.size && view?.level==='field' && !$('center-field-control').hidden && focusField) return new Set([focusField]);
  return new Set(pickedFields);
}
function applyFieldPicks(selection,preferredId) {
  pickedFields=new Set(selection);
  picksByScope.set($('scope').value,pickedFields);
  const source=$('technical-fields').checked?scoped:business;
  for (const id of selection) {
    const field=source.elements.get(id);
    if (field) expanded.add(field.systemId);
  }
  const preferred=[preferredId,anchor?.element?.id,...selection].find(id=>selection.has(id) && source.elements.has(id));
  const fallback=source.elements.get(focusField) || source.elements.get(focusTable) || source.elements.values().next().value;
  const element=source.elements.get(preferred) || fallback;
  anchor=element?{element}:null;
  changeLevel('field');
}
function changeLevel(level, updateUrl=true, revealTarget=false) {
  const technical=$('technical-fields');
  const selectedRelations=anchor?.relation ? anchor.members : [];
  // A direct field/evidence link must still resolve even when its join key is omitted from business counts.
  if ((level==='field' && exclusions.has(anchor?.element?.id)) ||
      selectedRelations.some(id=>scoped.relations.has(id) && !business.relations.has(id) &&
        (level==='field' || !$('scope').value || !scoped.relations.get(id).rowTrace))) technical.checked=true;
  model=technical.checked ? {...scoped,businessRelations:business.relations} : business;
  const available=[...model.elements.values()].filter(e=>e.type==='field');
  $('pick-fields').disabled=!available.length && !pickedFields.size;
  $('pick-fields').textContent='选择字段'+(pickedFields.size?'（'+pickedFields.size+'）':'');
  if (!technical.checked && level!=='field' && $('scope').value) model=withSampleKeys(business,scoped);
  const containers=[...model.elements.values()].filter(isContainer);
  if (level==='field' && pickedFields.size) {
    const visible=new Set([...pickedFields].filter(id=>model.elements.has(id)));
    if (visible.size) {
      const comparison=fieldNeighborhood(model,visible);
      const includesAnchor=anchor?.relation?selectedRelations.every(id=>comparison.relations.has(id)):comparison.elements.has(anchor?.element?.id);
      if (includesAnchor || !revealTarget) {
        model=comparison;
        if (!includesAnchor) anchor={element:model.elements.get(visible.values().next().value)};
      }
    }
  }
  $('picked-summary').hidden=!model.pickedFields;
  if (model.pickedFields) $('picked-summary').querySelector('span').textContent='已选 '+model.pickedFields.size+' 个字段 · '+model.relations.size+' 条直接关系';
  const singleTable=(level==='field' && !model.pickedFields && available.length>180) ||
    (level==='table' && containers.length>40);
  $('field-table-control').hidden=!singleTable;
  $('center-field-control').hidden=true;
  if (singleTable) {
    const options=containers;
    const firstRelation=model.relations.get(selectedRelations[0]);
    const from=anchor?.element || model.elements.get(firstRelation?.source);
    const preferred=from?.tableId || (isContainer(from)?from.id:focusTable);
    focusTable=options.find(e=>e.id===preferred)?.id || options.find(e=>e.systemId===from?.systemId)?.id || options[0]?.id;
    $('field-table').replaceChildren(...options.map(e=>new Option(model.systems.get(e.systemId).name+' / '+e.name,e.id)));
    $('field-table').value=focusTable;
    const fields=level==='field' ? [...model.elements.values()].filter(e=>e.tableId===focusTable) : [];
    if (fields.length) {
      const wanted=from?.type==='field'?from.id:focusField;
      focusField=fields.find(e=>e.id===wanted)?.id || fields[0].id;
      $('center-field').replaceChildren(...fields.map(e=>new Option([e.name,e.code!==e.name && e.code].filter(Boolean).join(' · '),e.id)));
      $('center-field').value=focusField;
      $('center-field-control').hidden=false;
      if (!anchor?.relation && !from?.tableId) anchor={element:model.elements.get(focusField)};
    }
    model=tableNeighborhood(model,focusTable,fields.length ? focusField : undefined);
  }
  view=project(model,level,{combineSystemPairs:!$('scope').value && containers.length>40});
  scene?.setModel(view);
  renderLegend();
  for (const control of $('levels').querySelectorAll('button')) {
    control.disabled=false; control.setAttribute('aria-pressed',String(control.dataset.level===level));
  }
  const field=level==='field';
  $('edge-key').textContent=field?'字段关系':levelNames.get(level)+'汇总关系';
  $('structure-key').hidden=!field;
  $('relations-pane').querySelector('h2').textContent=field?'字段关系清单':levelNames.get(level)+'汇总关系';
  $('stage').querySelector('h2').textContent=levelNames.get(level)+'架构空间';
  $('search').placeholder=field?'搜索系统、表或字段':level==='table'?'搜索系统或表':'搜索系统';
  if (singleTable || model.pickedFields) $('search').placeholder='搜索当前图中的元素';
  choices=selectionAt(model,view,anchor).filter(id=>(anchor?.relation?view.relations:view.elements).has(id));
  selected=null; isRelation=false;
  if (choices.length===1) choose(choices[0],!!anchor.relation,false);
  else {
    $('focus').disabled=true; renderTree(); renderDetail();
    if (!$('relations-pane').hidden) renderRelations();
  }
  if (updateUrl) {
    const url=new URL(location.href);
    if (field && !fullModel.data.defaultView) url.searchParams.delete('level'); else url.searchParams.set('level',level);
    history.replaceState(null,'',url);
    syncRelationLocation();
  }
}
function applyDefaultView(data) {
  const defaults=data.defaultView;
  const url=new URL(location.href), params=url.searchParams;
  if (params.has('inputs') && !data.inputInventory?.rows.some(r=>r.businessMethod)) return;
  if (defaults && !['scope','level','relation','row','field'].some(k=>params.has(k))) {
    params.set('scope',defaults.scopeId); params.set('level',defaults.level);
    history.replaceState(null,'',url);
  }
}
function showModel(next,source,pick,partial=false,previousSelection=null,append=false) {
  if (fullModel!==next) {
    localModelPending=false;
    exclusions=excludedBusinessFields(next);
    if (!append) {
      picksByScope.clear(); $('technical-fields').checked=false;
      focusTable=null; focusField=null;
    }
  }
  fullModel=next; origin=source;
  $('review-mode').textContent=reviewBasis && source==='configured'?'可登记评审':'模型浏览';
  inputInspector.set(next);
  inputButton.hidden=!next.data.inputInventory;
  const params=new URLSearchParams(location.search);
  const scopeId=params.get('scope');
  scoped=scopeModel(fullModel,scopeId);
  business=businessScope(scoped,exclusions);
  model=scoped;
  const select=$('scope');
  select.replaceChildren(new Option('全部环节',''));
  for (const s of fullModel.scopes.values()) select.add(new Option(s.name,s.id));
  select.value=fullModel.scopes.has(scopeId)?scopeId:'';
  const stages=$('life-stages');
  stages.hidden=source!=='configured' || fullModel.data.datasetId!=='material-26112702';
  stages.replaceChildren();
  if (!stages.hidden) {
    stages.append(el('strong','直角打磨器 · 26112702'));
    for (const s of next.scopes.values()) {
      const b=button(s.name.split(' · ')[0],()=>{select.value=s.id;select.dispatchEvent(new Event('change'))});
      b.setAttribute('aria-pressed',String(s.id===select.value));stages.append(b);
    }
  }
  pickedFields=picksByScope.get(select.value) || new Set();
  $('scope-control').hidden=!fullModel.scopes.size;
  const note=fullModel.scopes.get(select.value)?.note || fullModel.data.scopeNote;
  $('scope-note').hidden=!note; $('scope-note').querySelector('p').textContent=note || '';
  const gaps=fullModel.scopes.get(select.value)?.gaps || [];
  const gapPanel=$('scope-gaps');
  gapPanel.hidden=!gaps.length;
  gapPanel.replaceChildren();
  if (gaps.length) {
    gapPanel.append(el('h3','依据缺口 · '+gaps.length));
    for (const gap of gaps) {
      const item=button(gap.title,()=>view.level==='table' && view.elements.has(gap.tableId)?choose(gap.tableId):stepTo('table',{element:scoped.elements.get(gap.tableId)}),'gap-link');
      item.title=model.elements.get(gap.tableId).name+' · '+gap.detail;
      gapPanel.append(item);
    }
  }
  next=model;
  const sourceLabel=({demo:'示例数据',trace:'字段血缘追溯快照',configured:'架构文件',file:'本地文件'})[source];
  $('source').textContent=sourceLabel+'  /  '+(fullModel.scopes.get(select.value)?.name || next.data.name)+(partial?' · 部分分支':'');
  $('dataset-name').textContent=(next.scopes.get(select.value)?.name || next.data.name)+' · '+sourceLabel;
  const offline=[...next.systems.values()].filter(s=>s.kind==='offline').length;
  $('tree-title').textContent=offline?'系统与线下资料':'系统目录'; $('system-count').textContent=next.systems.size;
  const reasons=new Map();
  for(const id of scoped.elements.keys()) if(exclusions.has(id)) {
    const reason=exclusions.get(id); reasons.set(reason,(reasons.get(reason)||0)+1);
  }
  $('evidence-control').hidden=!reasons.size;
  $('evidence-control').title='以下字段不计入业务统计：'+[...reasons].map(([label,count])=>label+' '+count).join(' · ');
  const instances=[...scoped.relations.values()].some(r=>r.sourceRelationId);
  const stats=[['系统',next.systems.size-offline],...['table','field','owner','document']
    .map(t=>[({field:instances?'业务字段节点':'业务字段',table:instances?'业务表节点':'业务表'})[t] || types.get(t),[...business.elements.values()].filter(e=>e.type===t).length]).filter(([name,n])=>name!=='业务资料'||n>0),[instances?'业务关系实例':'业务字段关系',business.relations.size]];
  $('stats').replaceChildren(...stats.map(([k,n])=>{const item=el('span');item.append(el('strong',n),k);return item;}));
  selected=null; isRelation=false; expanded=new Set(); $('search').value='';
  const first=next.elements.get(pick) || business.elements.values().next().value;
  const requested=new URLSearchParams(location.search).get('level');
  const level=levelNames.has(requested)?requested:'field';
  anchor=previousSelection || (first ? {element:first} : null);
  const relationId=params.get('relation');
  const gapId=params.get('gap');
  if (!previousSelection && level==='table' && model.gapsByTable?.has(gapId)) anchor={element:next.elements.get(gapId)};
  if (!previousSelection && next.relations.has(relationId)) anchor={relation:true,members:[relationId]};
  if (!previousSelection && level!=='field' && !pick && !gapId && next.relations.size===1) anchor={relation:true,members:[...next.relations.keys()]};
  changeLevel(level,false,Boolean(pick || relationId));
  if (!previousSelection && params.has('row') && level==='field') {
    const panel=$('detail'), pair=panel.querySelector('.trace-pair .trace-branch');
    if (pair && panel.querySelector('.trace-label select')?.value===params.get('row')) {
      const rect=pair.getBoundingClientRect(), bounds=panel.getBoundingClientRect();
      if (rect.height<=bounds.height) panel.scrollTop+=Math.max(0,rect.bottom-bounds.bottom+8);
    }
  }
  const requestedInputs=params.get('inputs'), inventory=fullModel.data.inputInventory;
  if (requestedInputs && inventory && !pick && !previousSelection) {
    if (requestedInputs==='1') inputInspector.open();
    else if (inventory.stages?.some(s=>'stage:'+s.id===requestedInputs) ||
      inventory.rows.some(r=>r.system+' / '+r.table===requestedInputs || r.contextTables?.includes(requestedInputs))) inputInspector.open(requestedInputs,params.get('inputCode') || '');
  }
  if (relationId && !previousSelection && next.relations.has(relationId)) scene?.focus();
  if (scene && !rendererUnavailable) {
    $('scene-message').hidden=next.systems.size>0;
    $('scene-message').textContent='当前数据集为空，可通过“载入数据”追加系统与元素。';
  }
  $('append-file').disabled=false; $('save-dataset').disabled=false;
}
async function readJson(url) {
  const res=await fetch(url);
  if (!res.ok) throw new Error('读取失败（HTTP '+res.status+'）');
  return res.json();
}
function download(data,filename) {
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'}));
  const a=el('a'); a.href=url; a.download=filename; a.click(); setTimeout(()=>URL.revokeObjectURL(url),3000);
}
function setFileMessage(message,failed=false) {
  $('file-message').textContent=message; $('file-message').classList.toggle('error',failed);
}
async function loadExample() {
  const ticket=++loadTicket;
  const next=readModel(await readJson('/architecture/example.json'));
  if (ticket!==loadTicket) return;
  showModel(next,'demo'); $('loader').close();
}
function clearTraceLocation() {
  const url=new URL(location.href); url.searchParams.delete('field'); url.searchParams.delete('relation'); history.replaceState(null,'',url);
}
$('search').addEventListener('input',()=>{if(model)renderTree();});
$('pick-fields').onclick=()=>openFieldPicker($('technical-fields').checked?scoped:business,initialFieldPicks());
$('picked-summary').querySelector('button').onclick=()=>applyFieldPicks(new Set());
$('technical-fields').onchange=()=>{
  if (!$('technical-fields').checked && (exclusions.has(anchor?.element?.id) ||
      anchor?.members?.some(id=>!business.relations.has(id)))) {
    const field=anchor.element || scoped.elements.get(scoped.relations.get(anchor.members[0])?.source);
    const table=business.elements.get(field?.tableId);
    anchor=table?{element:table}:null;
  }
  changeLevel(view.level);
};
$('field-table').onchange=()=>{
  focusTable=$('field-table').value;
  focusField=null;
  anchor={element:scoped.elements.get(focusTable)};
  changeLevel(view.level);
};
$('center-field').onchange=()=>{
  anchor={element:scoped.elements.get($('center-field').value)};
  changeLevel('field');
};
$('scope').onchange=()=>{
  const url=new URL(location.href);
  if ($('scope').value) url.searchParams.set('scope',$('scope').value); else url.searchParams.delete('scope');
  history.replaceState(null,'',url);
  showModel(fullModel,origin);
};
for (const control of $('levels').querySelectorAll('button')) {
  control.onclick=()=>{ if (view?.level!==control.dataset.level) changeLevel(control.dataset.level); };
}
$('spatial-tab').onclick=()=>switchView(true); $('relations-tab').onclick=()=>switchView(false);
$('fit').onclick=()=>scene?.reset(); $('focus').onclick=()=>scene?.focus();
$('zoom-in').onclick=()=>scene?.zoom(.8); $('zoom-out').onclick=()=>scene?.zoom(1.25);
$('import').onclick=()=>{setFileMessage('载入内容仅在本页保留。需要留存时，可下载当前数据。'); $('loader').showModal();};
function pickFile(append) { appendFile=append; $('file').value=''; $('file').click(); }
$('open-file').onclick=()=>pickFile(false); $('append-file').onclick=()=>pickFile(true);
$('save-dataset').onclick=()=>{ download(fullModel.data,'architecture.json'); localModelPending=false; };
$('blank').onclick=()=>download({schemaVersion:1,datasetId:'my-architecture',name:'我的数据架构',departments:[],systems:[],elements:[],relations:[]},'architecture-template.json');
$('show-example').onclick=()=>loadExample().then(clearTraceLocation).catch(error=>setFileMessage(error.message,true));
$('file').addEventListener('change',async()=>{
  const file=$('file').files[0]; if (!file) return;
  const ticket=++loadTicket, append=appendFile;
  loadingFile=ticket;
  try {
    const data=JSON.parse((await file.text()).replace(/^\uFEFF/,''));
    if (ticket!==loadTicket) return;
    const next=append?extendModel(fullModel,data):readModel(data);
    const source=next.data.datasetId==='example-order-chain'?'demo':'file';
    if (!append) {
      if (next.elements.size>250 && next.data.datasetId!==fullModel?.data.datasetId) {
        const url=new URL(location.href);
        url.search=new URLSearchParams({level:'system'}).toString();
        history.replaceState(null,'',url);
      } else applyDefaultView(next.data);
    }
    showModel(next,source,undefined,false,append ? anchor : null,append);
    localModelPending=true;
    clearTraceLocation(); $('loader').close(); notify(append?'数据已追加':'已打开 '+file.name);
  } catch (error) { if(ticket===loadTicket)setFileMessage('未载入文件。'+(error instanceof SyntaxError?'JSON 格式有误。':error.message),true); }
  finally { if (loadingFile===ticket) loadingFile=0; }
});

async function start() {
  $('append-file').disabled=true; $('save-dataset').disabled=true; $('focus').disabled=true;
  scene=new ArchitectureScene($('viewport'),$('labels'),choose);
  if (!workspaceHidden && !window.frameElement?.hidden) resumeScene();
  const field=new URLSearchParams(location.search).get('field');
  try {
    if (field===null) {
      const key=new URLSearchParams(location.search).get('model') || 'main';
      const ticket=++loadTicket, dataset=await readJson('/architecture/dataset?model='+encodeURIComponent(key));
      if (ticket===loadTicket) {
        const next=readModel(dataset.data);
        reviewBasis=dataset.reviewAvailable?{key:dataset.key,digest:dataset.digest}:null;
        applyDefaultView(next.data);
        showModel(next,dataset.source);
      }
    }
    else {
      const ticket=++loadTicket;
      const trace=await readJson('/api/lineage/trace?depth=1&references=true&field='+encodeURIComponent(field));
      if (ticket===loadTicket) showModel(fromTrace(trace),'trace',field,trace.truncated);
    }
  } catch (error) {
    if (model) return;
    $('scene-message').hidden=false; $('scene-message').textContent=(field===null?'架构数据':'字段血缘追溯')+'读取失败。'+error.message+'。可通过“载入数据”打开本地文件。';
    $('source').textContent='数据未载入'; $('dataset-name').textContent='数据未载入';
  }
}
start();
