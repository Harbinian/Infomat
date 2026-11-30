import {inventoryKey,statuses,traceForScope} from './model.mjs';

export function indexProjectionFields(model) {
  const rows=new Map(), fields=new Map(), links=new Map();
  for (const row of model.data.inputInventory?.rows ?? []) {
    if (!row.code) continue;
    const key=inventoryKey(row);
    rows.set(key,rows.has(key)?null:row);
  }
  for (const field of model.elements.values()) {
    if (field.type!=='field' || !field.code) continue;
    const table=model.elements.get(field.tableId);
    if (table?.type!=='table' || !table.code) continue;
    const system=model.systems.get(table.systemId).name;
    const key=inventoryKey({system,table:table.code.replace(/^dbo\./,''),code:field.code});
    if (rows.get(key)) fields.set(field.id,key);
  }
  function record(key,side,other,relation) {
    if (!links.has(key)) links.set(key,{sources:[],uses:[]});
    links.get(key)[side].push({row:rows.get(other),relation});
  }
  for (const relation of model.relations.values()) {
    if (relation.nature!=='structural_projection' || !['forward','reverse'].includes(relation.direction)) continue;
    let source=fields.get(relation.source), target=fields.get(relation.target);
    if (!source || !target || source===target) continue;
    if (relation.direction==='reverse') [source,target]=[target,source];
    record(target,'sources',source,relation);
    record(source,'uses',target,relation);
  }
  return links;
}

export function indexObservedFields(model) {
  const byField=new Map();
  const visited=new Set();
  function collect(scope,relationId,trace) {
    if (!trace || visited.has(trace)) return;
    visited.add(trace);
    for(const row of trace.rows) for(const match of row.matches) {
      function record(key,value) {
        if(!byField.has(key)) byField.set(key,new Map());
        const examples=byField.get(key);
        const edge=model.relations.get(relationId);
        const entryKey=edge?.sourceRelationId ? JSON.stringify([relationId,row.key,match.id]) : scope.id;
        if(!examples.has(entryKey)) examples.set(entryKey,{
          scopeId:scope.id,relationId,rowKey:row.key,matchId:match.id,scopeName:scope.name,label:row.label,value,
        });
      }
      for(const field of match.observations?.fields ?? []) {
        if(field.inputField) record(JSON.stringify(field.inputField),field.value);
      }
      for(const ref of match.reviewInputs ?? []) record(inventoryKey(ref),match.label);
    }
  }
  for(const scope of model.scopes.values()) {
    for(const id of scope.relationIds) collect(scope,id,traceForScope(scope,model.relations.get(id)));
  }
  for(const edge of model.relations.values()) collect({id:'',name:'全部环节'},edge.id,edge.rowTrace);
  return byField;
}

export function createInputInspector(dialog,openExample) {
  const find=id=>dialog.querySelector('#'+id);
  const list=find('input-list'), table=find('input-table'), kind=find('input-kind'), search=find('input-search');
  const count=find('input-count'), approval=find('input-approval'), next=find('input-next'), prev=find('input-prev');
  const limit=40;
  let model, inventory, observedFields, projections, page=0, focusKey='';
  const back=find('input-back'), trail=[];
  const kinds=['人工填写','人工选择','人工判定','人工办理','线下核对','自动编号（允许更正）','审批记录要求'];
  const pendingUsage=new Map([['usage/has_values','待核 · 归档有值'],['usage/all_empty','待核 · 归档全空'],['usage/unknown','待核 · 无可用统计']]);
  function matchesKind(row){
    if(!kind.value)return true;
    if(kind.value==='business-answers')return !!row.businessMethod;
    if(kind.value==='workbook-checks')return !!row.workbookCheck;
    if(kind.value==='manual')return row.kind.startsWith('人工') || kinds.includes(row.kind);
    if(kind.value==='evidence/database-default')return typeof row.databaseDefault==='string';
    if(kind.value==='evidence/default-binding')return row.hasDatabaseDefault===true || typeof row.databaseDefault==='string';
    if(pendingUsage.has(kind.value))return row.kind==='待核' && kind.value==='usage/'+(row.usageStatus??'unknown');
    return row.kind===kind.value;
  }
  const make=(tag,value)=>{const e=document.createElement(tag); e.textContent=value; return e;};
  const objectKey=r=>r.system+' / '+r.table;
  let stageObjects=new Map();
  function visit(object,code) {
    trail.push({table:table.value,kind:kind.value,search:search.value,approval:approval.checked,page,focusKey,
      from:document.activeElement?.closest('details')?.dataset.key,
      expanded:new Set([...list.querySelectorAll('details[open]')].map(item=>item.dataset.key)),scroll:list.scrollTop});
    showField(object,code);
    list.querySelector('summary')?.focus({preventScroll:true});
  }
  back.onclick=()=>{
    const previous=trail.pop();
    if (!previous) return;
    table.value=previous.table; kind.value=previous.kind; search.value=previous.search; approval.checked=previous.approval;
    page=previous.page; focusKey=previous.focusKey; back.hidden=!trail.length; render(previous.expanded);
    list.scrollTop=previous.scroll;
    const item=[...list.querySelectorAll('details[open]')].find(d=>d.dataset.key===previous.from);
    item?.querySelector('summary')?.focus({preventScroll:true});
  };
  function renderProjections(item,links) {
    for (const [side,title] of [['sources','来源字段'],['uses','引用此字段']]) {
      if (!links[side].length) continue;
      const group=make('section','');
      group.className='input-field-links'; group.setAttribute('aria-label',title);
      group.append(make('h3',title));
      for (const {row,relation} of links[side]) {
        const line=make('div','');
        const field=make('button',objectKey(row)+'.'+row.code);
        field.type='button'; field.onclick=()=>visit(objectKey(row),row.code);
        line.append(field,make('span',statuses.get(relation.status)));
        const proof=make('button','图上查看连线');
        proof.type='button'; proof.onclick=()=>{dialog.close();openExample({relationId:relation.id});};
        line.append(proof); group.append(line);
        if (relation.evidence) group.append(make('small',relation.evidence));
      }
      item.append(group);
    }
  }
  function render(expanded) {
    if (!inventory) return;
    const q=search.value.trim().toLowerCase();
    const stage=stageObjects.get(table.value);
    const matches=inventory.rows.filter(r=>(stage?stage.has(objectKey(r)):(!table.value || table.value===objectKey(r) || r.contextTables?.includes(table.value))) &&
      matchesKind(r) &&
      (!approval.checked || r.approval) && (!focusKey || inventoryKey(r)===focusKey) &&
      (!q || [r.name,r.code,r.system,r.table,r.form,r.businessName,r.businessMethod,r.businessRole,...(r.physicalField || []),...r.proofs.map(p=>p.detail)]
        .some(t=>t?.toLowerCase().includes(q))));
    const pages=Math.max(1,Math.ceil(matches.length/limit));
    page=Math.min(page,pages-1);
    count.textContent=matches.length+' 项 · 第 '+(page+1)+' / '+pages+' 页';
    if (kind.value==='manual' && matches.length) {
      const layers=new Map();
      for (const r of matches) layers.set(r.layer,(layers.get(r.layer) || 0)+1);
      count.textContent+=' · '+[...layers].map(([layer,n])=>layer+' '+n).join('、');
    }
    prev.disabled=page===0; next.disabled=page===pages-1;
    list.replaceChildren();
    for (const r of matches.slice(page*limit,(page+1)*limit)) {
      const item=make('details',''), summary=make('summary','');
      item.dataset.key=inventoryKey(r);
      const field=make('span',r.businessName || r.name);
      if (r.code && r.code!==r.name) field.append(make('small',r.code));
      summary.append(field,make('span',objectKey(r)),make('span',r.businessMethod || r.kind)); item.append(summary);
      if (r.businessMethod) item.append(make('p','业务已答 · '+r.businessMethod+(r.businessRole?' · '+r.businessRole:'')));
      item.append(make('p',[r.layer,r.form].filter(Boolean).join(' · ')));
      if (r.physicalField) {
        const [system,tableName,code]=r.physicalField;
        const button=make('button','查看 '+tableName+'.'+code+' 的字段依据');
        button.type='button';
        button.onclick=()=>visit(system+' / '+tableName,code);
        item.append(button);
      } else if (r.contextTables?.length) {
        const note=r.code || r.workbookCheck?'。':r.layer==='请求字段'?'。转单取值和写入位置见下方依据。':r.layer.endsWith('动作')?'。办理依据见下方记录。':'。此项目对应的物理列待核。';
        item.append(make('p','关联对象　'+r.contextTables.join('、')+note));
      }
      if (!r.proofs.length || (r.kind==='待核' && !r.proofs.some(p=>p.source!=='fieldUsage'))) item.append(make('p','填写、取数和修改方式待核。'));
      if (kind.value==='usage/unknown' && !r.usageStatus) item.append(make('p','此项没有对应的字段使用统计。'));
      for (const p of r.proofs) {
        const ref=make('div',''); ref.className='input-proof';
        ref.append(make('p',p.detail),make('small',inventory.sources[p.source].path+' / '+p.locator));
        item.append(ref);
      }
      if (r.metadata) item.append(make('small','列目录 · '+inventory.sources[r.metadata].path+' / dbo.'+r.table+'.'+r.code));
      let loaded=false;
      function loadLinks() {
        if (!item.open || loaded) return;
        loaded=true;
        projections ??= indexProjectionFields(model);
        const links=projections.get(item.dataset.key);
        if (links) renderProjections(item,links);
        observedFields ??= indexObservedFields(model);
        const examples=new Map(r.physicalField ? observedFields.get(JSON.stringify(r.physicalField)) : []);
        for(const [scope,item] of observedFields.get(inventoryKey(r)) ?? []) examples.set(scope,item);
        if(!examples.size) return;
        const group=make('div','');
        group.dataset.samples='';
        group.append(make('p',inventory.rows.some(r=>r.businessMethod)?'本单对应的图中记录':'图中样本（每个环节列一条，可进入后换行查看）'));
        for(const example of examples.values()){
          const control=make('button',example.scopeName+' · '+example.label+' · '+example.value);
          control.type='button';
          control.onclick=()=>{dialog.close();openExample(example);};
          group.append(control);
        }
        item.append(group);
      }
      item.addEventListener('toggle',loadLinks);
      if (expanded?.has(item.dataset.key)) {item.open=true; loadLinks();}
      list.append(item);
    }
    if (!matches.length) {
      const message=stage && kind.value==='manual' && !approval.checked && !q
        ? '本环节尚未识别出有依据的人工项。选择「全部方式」可核对其他记录。'
        : '没有符合当前条件的记录。';
      list.append(make('p',message));
    }
    list.scrollTop=0;
  }
  function resetPage(){page=0; focusKey=''; render();}
  for (const ctl of [table,kind,approval]) ctl.onchange=resetPage;
  search.oninput=resetPage;
  prev.onclick=()=>{page--;render();}; next.onclick=()=>{page++;render();};
  const inspector={
    set(next){
      if(model!==next) {observedFields=undefined; projections=undefined; trail.length=0;}
      model=next;
      const data=next.data.inputInventory;
      inventory=data;
      stageObjects=new Map((data?.stages || []).map(s=>['stage:'+s.id,new Set(s.objects)]));
    },
    open(object='',code='',name='') {
      trail.length=0;
      showField(object,code,name);
    }
  };
  function showField(object,code='',name='') {
      if (!inventory) return;
      back.hidden=!trail.length;
      const all=[...new Set(inventory.rows.flatMap(r=>[objectKey(r),...(r.contextTables || [])]))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
      table.replaceChildren(new Option('全部表单与表',''));
      if(stageObjects.size){
        const stages=make('optgroup',''); stages.label='按业务环节';
        stages.append(...inventory.stages.map(s=>new Option(s.name,'stage:'+s.id)));
        table.append(stages);
      }
      const forms=make('optgroup',''); forms.label='按表单或表';
      forms.append(...all.map(s=>new Option(s,s))); table.append(forms);
      const values=[...new Set(inventory.rows.map(r=>r.kind))];
      kind.replaceChildren(new Option('全部方式',''),new Option('全部人工项','manual'),...values.map(s=>new Option(s,s)));
      const hasAnswers=inventory.rows.some(r=>r.businessMethod);
      if(hasAnswers)kind.add(new Option('业务已答','business-answers'),1);
      if(inventory.rows.some(r=>r.workbookCheck))kind.add(new Option('审批与系统带入','workbook-checks'),1);
      if(inventory.rows.some(r=>typeof r.databaseDefault==='string')){
        kind.add(new Option('已取得默认表达式','evidence/database-default'),2);
      }
      if(inventory.rows.some(r=>r.hasDatabaseDefault===true)){
        kind.add(new Option('已查到数据库默认约束','evidence/default-binding'),2);
      }
      if(inventory.rows.some(r=>r.usageStatus)){
        const group=make('optgroup',''); group.label='按归档数据筛选待核项';
        group.append(...[...pendingUsage].map(([value,label])=>new Option(label,value)));
        kind.insertBefore(group,kind.options[2]??null);
      }
      table.value=all.includes(object) || stageObjects.has(object)?object:'';
      const stage=stageObjects.get(object);
      if(all.includes(object))kind.value='';
      else if(!hasAnswers)kind.value='manual';
      else kind.value=!stage || inventory.rows.some(r=>r.businessMethod && stage.has(objectKey(r)))?'business-answers':'';
      search.value=code || name;
      const row=(code || name) && inventory.rows.find(r=>objectKey(r)===object && (code?r.code===code:!r.code && r.name===name));
      focusKey=row?inventoryKey(row):'';
      approval.checked=false; page=0;
      render(); if (!dialog.open) dialog.showModal();
      if (focusKey && list.querySelector('details')) list.querySelector('details').open=true;
  }
  return inspector;
}
