const pageSize=40;

export function createFieldPicker(dialog,onApply) {
  const get=id=>dialog.querySelector('#'+id);
  const query=get('pick-query'), table=get('pick-table'), only=get('pick-only'), list=get('pick-options');
  let rows=[], draft=new Set(), original=new Set(), incident=new Map(), page=0;
  window.addEventListener('map-workspace:dirty',event=>{
    if (dialog.open && (draft.size!==original.size || [...draft].some(id=>!original.has(id)))) event.preventDefault();
  });

  function updateCount() {
    const edges=new Set();
    let visible=0;
    for (const id of draft) {
      if (!incident.has(id)) continue;
      visible++;
      for (const relation of incident.get(id)) edges.add(relation);
    }
    const hidden=draft.size-visible;
    get('pick-count').textContent='已勾选 '+visible+' 个字段 · '+edges.size+' 条直接关系'+(hidden?' · '+hidden+' 个排除项暂隐藏':'');
    get('pick-clear').disabled=!draft.size;
  }
  function render() {
    const terms=query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const found=rows.filter(r=>(!table.value || r.field.tableId===table.value) && (!only.checked || draft.has(r.field.id)) &&
      terms.every(word=>r.search.includes(word)));
    const pages=Math.max(1,Math.ceil(found.length/pageSize));
    page=Math.min(page,pages-1);
    get('pick-page').textContent=found.length+' 个可选字段 · '+(page+1)+' / '+pages+' 页';
    get('pick-prev').disabled=page===0;
    get('pick-next').disabled=page+1===pages;
    list.replaceChildren();
    for (const {field,location} of found.slice(page*pageSize,(page+1)*pageSize)) {
      const label=document.createElement('label');
      label.className='pick-columns';
      const first=document.createElement('span'), check=document.createElement('input');
      check.type='checkbox'; check.value=field.id; check.checked=draft.has(field.id);
      check.onchange=()=>{
        if (check.checked) draft.add(field.id); else draft.delete(field.id);
        if (only.checked) render(); else updateCount();
      };
      const name=document.createElement('span'); name.textContent=field.name;
      if (field.code && field.code!==field.name) {
        const code=document.createElement('small'); code.textContent=field.code; name.append(code);
      }
      first.append(check,name);
      const source=document.createElement('span'), count=document.createElement('span');
      source.textContent=location; count.textContent=incident.get(field.id).length+' 条';
      label.append(first,source,count); list.append(label);
    }
    if (!found.length) {
      const empty=document.createElement('p'); empty.className='empty';
      empty.textContent=only.checked?'当前筛选下没有已勾选的字段。':'当前范围内没有匹配字段。';
      list.append(empty);
    }
    list.scrollTop=0; updateCount();
  }
  query.oninput=table.onchange=only.onchange=()=>{page=0;render();};
  get('pick-prev').onclick=()=>{page--;render();};
  get('pick-next').onclick=()=>{page++;render();};
  get('pick-clear').onclick=()=>{draft.clear();page=0;render();};
  get('pick-cancel').onclick=()=>dialog.close();
  get('pick-apply').onclick=()=>{const selection=new Set(draft);dialog.close();onApply(selection);};
  return (source,selected)=>{
    rows=[]; incident=new Map(); draft=new Set(selected); original=new Set(draft);
    const tables=new Map();
    for (const field of source.elements.values()) {
      if (field.type!=='field') continue;
      const parent=source.elements.get(field.tableId), system=source.systems.get(field.systemId);
      const location=system.name+' / '+parent.name;
      tables.set(parent.id,location); incident.set(field.id,[]);
      rows.push({field,location,search:[field.name,field.code,location,parent.code].join(' ').toLowerCase()});
    }
    for (const relation of source.relations.values()) {
      incident.get(relation.source).push(relation.id);
      incident.get(relation.target).push(relation.id);
    }
    const options=[...tables].sort((a,b)=>a[1].localeCompare(b[1],'zh-CN'));
    table.replaceChildren(new Option('全部表',''),...options.map(([id,label])=>new Option(label,id)));
    query.value=''; only.checked=false; page=0; render(); dialog.showModal(); query.focus();
  };
}
