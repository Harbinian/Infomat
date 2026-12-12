(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const root = byId('md-atlas');
  const example = document.body.dataset.atlasScope === 'example';
  const atlas = JSON.parse(byId('md-atlas-data').textContent);
  const nodes = new Map(atlas.nodes.map(node => [node.id,node]));
  const edges = new Map(atlas.edges.map(edge => [edge.id,edge]));
  const searchDialog = byId('atlas-search-dialog');
  const reviewDialog = byId('atlas-review-dialog');
  const nearby = byId('atlas-near-dialog');
  const draftByItem = new Map();
  const names = {evidence:'补充依据',question:'登记待核问题',decision:'记录核对结论'};
  let offset=0, queryRequest=0, relationRequest=0, revisionRequest=0, currentReview=null, saving=false;
  const itemId = () => root.dataset.display==='life' ? root.dataset.lifeItem : root.dataset.atlasItem;
  const nodeKey = id => id?.split(':')[1];
  const selectedLabel = () => {
    const id=itemId() || '', [kind,key,index]=id.split(':');
    if (kind==='node') return nodes.get(key)?.t;
    if (kind==='field') return nodes.get(key)?.f[Number(index)];
    if (kind==='edge') {
      const e=edges.get(key);
      return e ? e.id+' · '+nodes.get(e.s).t+' → '+nodes.get(e.t).t : '';
    }
    return root.querySelector('.lc-detail h3')?.textContent || '';
  };
  function element(tag,text) {
    const item=document.createElement(tag);
    if(text!==undefined)item.textContent=text;
    return item;
  }
  async function read(url,options) {
    const response=await fetch(url,options);
    const payload=await response.json();
    if(!response.ok)throw Object.assign(new Error(payload.message || '未能读取数据。'),{status:response.status});
    return payload;
  }
  function selection(updateAddress=true) {
    const id=itemId(),label=id?selectedLabel():'';
    const original = root.dataset.mesLayer==='open' && label;
    byId('atlas-current').textContent=original ? '原图所选 · '+label : label || '选择对象、字段或连线';
    byId('atlas-review-open').textContent=original ? '「'+label+'」治理记录' : '治理记录';
    byId('atlas-neighbours').textContent=original ? '查「'+label+'」原图关系' : '查直接关系';
    byId('atlas-review-open').disabled=!id;
    byId('atlas-neighbours').disabled=!id;
    const more=byId('atlas-more');
    more.hidden=!id;
    if(id?.startsWith('case')){
      more.textContent='查看本例的 U8 模型';more.href='/architecture?model=material';
    }else if(id){
      more.textContent=id.startsWith('edge:')?'查起点相关字段':original?'查原图字段血缘':'查字段血缘';more.href='/trace?q='+encodeURIComponent(id.startsWith('edge:')?nodes.get(edges.get(nodeKey(id)).s).t:label);
    }
    if(updateAddress) {
      const u=new URL(location.href);
      if(id) u.searchParams.set('subject',id);else u.searchParams.delete('subject');
      u.searchParams.set('view',root.dataset.display);
      history.replaceState(null,'',u);
    }
  }
  function locate(id) {
    if(!id) return;
    document.dispatchEvent(new CustomEvent('atlas-locate',{detail:id}));
    selection();
  }
  function restoreAddress() {
    const u=new URL(location.href), target=u.searchParams.get('subject');
    if(target){
      root.dataset.restoringAtlas='true';
      locate(target);
      delete root.dataset.restoringAtlas;
      if(itemId()!==target){
        history.replaceState(null,'',u);
        byId('atlas-current').textContent='此链接未定位到原图项目，请查询后重新选择。';
        byId('atlas-review-open').disabled=byId('atlas-neighbours').disabled=true;
        byId('atlas-more').hidden=true;
      }
    } else selection(false);
  }
  document.addEventListener('atlas-selection',()=>selection());
  document.addEventListener('mes-layer-change',()=>selection(false));
  document.addEventListener('click',ev=>{
    const field=ev.target.closest('[data-atlas-field]');
    if(field)locate(field.dataset.atlasField);
  });
  window.addEventListener('popstate',restoreAddress);
  function layerParams(values) {
    const params=new URLSearchParams(values);
    if (!example) {
      const layers=[...root.querySelectorAll('[data-systems] input:checked')].map(input=>input.value);
      if (layers.length!==atlas.systems.length) params.set('systems',layers.join(','));
    }
    return params;
  }
  async function search(page=0) {
    const request=++queryRequest;
    offset=page;
    const container=byId('atlas-results');
    container.replaceChildren();
    byId('atlas-count').textContent='查询中…';
    byId('atlas-prev').disabled=byId('atlas-next').disabled=true;
    const mes=root.dataset.mesLayer==='open';
    const query={q:byId('atlas-query').value,kind:byId('atlas-kind').value,offset:String(page),scope:mes?'mes':example?'example':'model'};
    const params=mes ? new URLSearchParams(query) : layerParams(query);
    try {
      const data=await read('/api/atlas/search?'+params);
      if(request!==queryRequest || !searchDialog.open)return;
      byId('atlas-count').textContent=data.total ? '共 '+data.total+' 项，显示第 '+(data.offset+1)+' 至 '+(data.offset+data.items.length)+' 项' : '没有匹配项';
      for(const item of data.items){
        const button=element('button');
        button.type='button';
        button.append(element('strong',item.label),element('small',item.kind+' · '+item.description));
        button.onclick=()=>{
          searchDialog.close();
          if(item.id.startsWith('mes:')) document.dispatchEvent(new CustomEvent('mes-locate',{detail:item.id.slice(4)}));
          else locate(item.id);
        };
        container.append(button);
      }
      byId('atlas-prev').disabled=!page;
      byId('atlas-next').disabled=data.offset+data.items.length>=data.total;
    } catch(error){if(request===queryRequest)byId('atlas-count').textContent=error.message;}
  }
  byId('atlas-search-open').onclick=()=>{
    const mes=root.dataset.mesLayer==='open',kind=byId('atlas-kind');
    for (const option of kind.options) option.hidden=mes && !!option.value && !['勤哲候选对象','MES 业务行为'].includes(option.value);
    if(kind.selectedOptions[0]?.hidden) kind.value='';
    searchDialog.showModal();search();byId('atlas-query').focus();
  };
  byId('atlas-query').oninput=()=>search();
  byId('atlas-kind').onchange=()=>search();
  byId('atlas-prev').onclick=()=>search(Math.max(0,offset-50));
  byId('atlas-next').onclick=()=>search(offset+50);
  async function showRelations() {
    const subject=itemId(), request=++relationRequest;
    const list=byId('atlas-near-results'), hint=byId('atlas-near-hint');
    const isEdge=subject.startsWith('edge:')||subject.startsWith('case-edge:');
    byId('atlas-direction').parentElement.hidden=isEdge;
    list.replaceChildren();hint.textContent='正在查询…';
    try{
      const data=await read('/api/atlas/item?'+layerParams({subject,direction:byId('atlas-direction').value}));
      if(request!==relationRequest||!nearby.open)return;
      byId('atlas-near-title').textContent=data.subject.label;
      const count=data.relations.length;
      hint.textContent=data.parent?'该字段列在所属对象下，以下 '+count+' 条为对象级关系。':isEdge?'选择起点或终点可回到原图。':'当前方向有 '+count+' 条直接关系。';
      const link=(label,id)=>{const button=element('button',label);button.type='button';button.onclick=()=>{nearby.close();locate(id);};return button;};
      for(const row of data.relations){
        const entry=element('article');
        entry.append(element('small',row.type+(row.sourceStatus?' · '+row.sourceStatus:'')),link(row.fromLabel+' → '+row.toLabel+'　'+row.label,row.id));
        if(isEdge)entry.append(link('起点　'+row.fromLabel,row.from),link('终点　'+row.toLabel,row.to));
        list.append(entry);
      }
    }catch(error){if(request===relationRequest)hint.textContent=error.message;}
  }
  byId('atlas-neighbours').onclick=()=>{byId('atlas-direction').value='both';nearby.showModal();showRelations();};
  byId('atlas-direction').onchange=showRelations;
  function newDraft() {
    return {reviewer:'',action:'question',note:'',evidence:'',version:null,submissionId:null,dirty:false};
  }
  function captureDraft() {
    if(!currentReview||saving)return;
    const draft=draftByItem.get(currentReview.id);
    if (!draft) return;
    const values={action:byId('atlas-action').value,reviewer:byId('atlas-reviewer').value,note:byId('atlas-note').value,evidence:byId('atlas-evidence').value};
    if(Object.entries(values).some(([key,value])=>draft[key]!==value)){
      Object.assign(draft,values,{dirty:!!(values.note||values.reviewer||values.evidence||values.action!=='question'),submissionId:null});
    }
    byId('atlas-evidence').required=values.action!=='question';
  }
  for(const event of ['input','change'])byId('atlas-review-form').addEventListener(event,captureDraft);
  function showHistory(rows){
    const host=byId('atlas-history');
    host.replaceChildren();
    if(!rows.length)host.append(element('p','尚无已保存记录。'));
    for(const row of rows){
      const article=element('article');
      article.append(element('strong',names[row.action]),element('small',row.reviewer+' · '+new Date(row.savedAt).toLocaleString('zh-CN')+' · 第 '+row.version+' 版'),element('p',row.note));
      if(row.evidence)article.append(element('p','依据　'+row.evidence));
      host.append(article);
    }
  }
  async function loadReview(id,keepInputs=false){
    const request=++revisionRequest;
    const draft=draftByItem.get(id) || newDraft();draftByItem.set(id,draft);
    currentReview={id,ready:false};
    if (!keepInputs) {
      byId('atlas-review-title').textContent=selectedLabel() || id;
      byId('atlas-review-context').textContent='治理记录';
      byId('atlas-reviewer').value=draft.reviewer;byId('atlas-action').value=draft.action;
      byId('atlas-note').value=draft.note;byId('atlas-evidence').value=draft.evidence;byId('atlas-evidence').required=draft.action!=='question';
      byId('atlas-history').replaceChildren();
    }
    byId('atlas-save').disabled=true;byId('atlas-reconcile').hidden=true;
    byId('atlas-feedback').textContent='正在读取历次记录…';
    try{
      const data=await read('/api/atlas/reviews?subject='+encodeURIComponent(id));
      if(request!==revisionRequest || !reviewDialog.open)return;
      const version=data.history[0]?.version || 0;
      const sourceChanged = draft.dirty && draft.digest && draft.digest !== data.digest;
      const conflict = draft.dirty && draft.version !== null && draft.version !== version;
      if (!conflict && !sourceChanged) { draft.version=version; draft.digest=data.digest; }
      currentReview={id,digest:data.digest,version,ready:!conflict&&!sourceChanged};
      byId('atlas-review-title').textContent=data.label;byId('atlas-review-context').textContent=data.kind+' · 治理记录';
      showHistory(data.history);
      byId('atlas-save').disabled=!currentReview.ready;
      byId('atlas-reconcile').hidden=!conflict||Boolean(sourceChanged);
      byId('atlas-reconcile').textContent='采用已核对的版本';
      byId('atlas-feedback').textContent=sourceChanged?'来源快照已变化，原填写和版本已保留，请核对来源。':
        conflict?'已出现第 '+version+' 版。当前填写仍基于第 '+draft.version+' 版，请核对下方的历次记录。':draft.dirty?'已保留本页未保存的填写。':'';
    }catch(error){if(request===revisionRequest){byId('atlas-feedback').textContent=error.message+' 原填写已保留。';byId('atlas-reconcile').textContent='重新读取记录';byId('atlas-reconcile').hidden=false;}}
  }
  byId('atlas-review-open').onclick=()=>{if(itemId()){reviewDialog.showModal();loadReview(itemId());}};
  byId('atlas-reconcile').onclick=()=>{
    if (!currentReview || saving) return;
    if (currentReview.version===undefined) return loadReview(currentReview.id,true);
    const draft=draftByItem.get(currentReview.id);
    if (!draft || draft.digest!==currentReview.digest) return;
    draft.version=currentReview.version;draft.submissionId=null;currentReview.ready=true;
    byId('atlas-save').disabled=false;byId('atlas-reconcile').hidden=true;
    byId('atlas-feedback').textContent='已采用第 '+draft.version+' 版，当前填写已保留。';
  };
  byId('atlas-review-form').onsubmit=async ev=>{
    ev.preventDefault();
    if(saving||!currentReview?.ready)return;
    captureDraft();
    const {id,digest}=currentReview, draft=draftByItem.get(id);
    if(!draft.dirty)return;
    const octets=crypto.getRandomValues(new Uint8Array(16));octets[6]=(octets[6]&15)|64;octets[8]=(octets[8]&63)|128;
    const hex=Array.from(octets,b=>b.toString(16).padStart(2,'0')).join('');
    draft.submissionId??=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
    const payload={digest,expectedVersion:draft.version,submissionId:draft.submissionId,action:draft.action,reviewer:draft.reviewer,note:draft.note,evidence:draft.evidence};
    saving=true;
    for(const control of byId('atlas-review-form').elements)control.disabled=true;
    byId('atlas-feedback').textContent='正在保存…';
    let conflict=false, failed='';
    try{
      await read('/api/atlas/reviews?subject='+encodeURIComponent(id),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      draftByItem.delete(id);
    }catch(error){failed=error.message;conflict=error.status===409;}
    finally{saving=false;for(const control of byId('atlas-review-form').elements)control.disabled=false;}
    if(!failed){await loadReview(id);if(currentReview?.id===id && currentReview.ready)byId('atlas-feedback').textContent='治理记录已保存。';}
    else if(conflict)await loadReview(id);
    else byId('atlas-feedback').textContent=failed;
  };
  for(const close of root.querySelectorAll('.atlas-close')) close.onclick=()=>{if(!saving)close.closest('dialog').close();};
  reviewDialog.addEventListener('cancel',e=>{if(saving)e.preventDefault();});
  reviewDialog.addEventListener('close',()=>{captureDraft();currentReview=null;++revisionRequest;});
  const hasDrafts=()=>saving||[...draftByItem.values()].some(d=>d.dirty);
  window.addEventListener('beforeunload',ev=>{if(hasDrafts()){ev.preventDefault();ev.returnValue='';}});
  window.addEventListener('map-workspace:dirty',ev=>{if(hasDrafts())ev.preventDefault();});
  window.addEventListener('map-workspace:hide',()=>{captureDraft();++revisionRequest;});
  window.addEventListener('map-workspace:show',ev=>{
    if(ev.detail?.restored && !saving && currentReview && reviewDialog.open) loadReview(currentReview.id,true);
  });
  restoreAddress();
})();
