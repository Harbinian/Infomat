import { fieldSourceLocation, snapshotLink, tableLabel } from '/field-presentation.js';

const $=id=>document.getElementById(id), form=$('review-form');
const names=['status','nature','direction','reviewer','evidence','method','joinKey','timing','changeRule','reason'];
const nature={value_flow:'取值传递',correspondence:'字段对应',validation_reference:'核验依据',structural_projection:'结构投影',unspecified:'关系待核对'};
const operation={create:'创建',use:'使用',read:'读取',update:'更新',retire:'停用',delete:'删除'};
const drafts=new Map();let trace=null,active=null,root=new URLSearchParams(location.search).get('field'),epoch=0,panelEpoch=0,saving=false;
let versionCheck=0;
const mapView=Boolean(document.querySelector('script[src="/view-bridge.js"]'));
const node=(tag,text,className)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(className)el.className=className;return el;};
const uuid=()=>{const b=crypto.getRandomValues(new Uint8Array(16));b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;const s=[...b].map(x=>x.toString(16).padStart(2,'0')).join('');return `${s.slice(0,8)}-${s.slice(8,12)}-${s.slice(12,16)}-${s.slice(16,20)}-${s.slice(20)}`;};
async function request(url,body){const response=await fetch(url,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await response.json();if(!response.ok){const e=new Error(data.message||'读取失败');e.status=response.status;throw e;}return data;}
function locationLabel(f){return [f.system,f.processName,tableLabel(f),f.label].filter(Boolean).join(' / ');}
function badge(edge) {
  const label = edge.confirmationBasis === 'direct_evidence' ? '证据直接判定'
    : edge.confirmationBasis === 'review_record' && edge.status === 'confirmed' ? '人工已确认'
    : edge.status === 'confirmed' ? '已确认' : '候选';
  return node('span',label,'badge '+edge.status);
}
function updateDraftCount(){$('draft-count').textContent=drafts.size?'未保存 '+drafts.size+' 项':'';}
function capture(){if(!active)return;const values=Object.fromEntries(names.map(name=>[name,form.elements.namedItem(name).value]));drafts.set(active.key,{...active.values,...values,targetFieldId:active.target?.id||active.values.targetFieldId});updateDraftCount();}
form.addEventListener('input',capture);form.addEventListener('change',capture);
window.addEventListener('beforeunload',event=>{if(drafts.size||saving)event.preventDefault();});
window.addEventListener('map-workspace:dirty',event=>{if(drafts.size||saving)event.preventDefault();});
window.addEventListener('map-workspace:hide',()=>{versionCheck++;});
window.addEventListener('map-workspace:show',event=>{if(event.detail?.restored)checkActiveVersion();});
function setMessage(id,text,error=false){$(id).textContent=text;$(id).classList.toggle('error',error);}
function summary(s){
  if (Number.isInteger(s.directEvidence)) {
    $('summary').textContent = `当前范围 ${s.relations} 条关系 · 证据直接判定 ${s.directEvidence} · 人工确认 ${s.reviewedConfirmed} · 候选 ${s.candidate} · 涉及 ${s.fieldsWithRelations} 个字段`;
    document.querySelector('.legend').textContent = '证据直接判定：原文引用、模板对应或视图列来源。人工确认：有单独核对记录。↔ 表示字段对应或方向待核。';
    return;
  }
  $('summary').textContent=`当前范围可定位关系 ${s.relations} 条 · 已确认 ${s.confirmed} · 候选 ${s.candidate} · 涉及字段 ${s.fieldsWithRelations} 个 · 全空字段的 ${s.historicalRelations} 条关系保留历史，不计入应评审。`;}
function mapRelationAddress(id) {
  if (!mapView || !trace) return;
  const url = new URL(location.href);
  if (id) url.searchParams.set('relation',id);
  else url.searchParams.delete('relation');
  for (const [key,value] of Object.entries({
    depth:trace.depth===2 ? null : trace.depth,
    direction:trace.direction==='both' ? null : trace.direction,
    status:trace.confirmedOnly ? 'confirmed' : null,
    references:trace.includeReferences ? 'true' : null
  })) {
    if (value===null) url.searchParams.delete(key);
    else url.searchParams.set(key,value);
  }
  if (url.href !== location.href) history.replaceState(null,'',url);
}
async function chooseField(id){if(saving)return;const u=new URL(location.href);if(id!==root){panelEpoch++;active=null;form.hidden=true;form.inert=false;$('review-empty').hidden=false;$('review-empty').textContent=drafts.size?'已切换起点；原关系未保存的填写已保留，重新选中该关系可继续。':'点击关系，查看证据和历史；未确认的内容可保存为候选。';$('history').replaceChildren();if(mapView)u.searchParams.delete('relation');trace=null;$('add-relation').disabled=true;}root=id;u.searchParams.set('field',id);history.replaceState(null,'',u);$('field-results').hidden=true;await refresh();}
function fieldCard(f,current=false){const button=node('button',undefined,'trace-node'+(current?' current':''));button.type='button';button.dataset.fieldId=f.id;button.title=locationLabel(f)+(f.boundaries?.length?'\n'+f.boundaries.join('\n'):'');button.append(node('small',f.system+(f.excluded?' · 已退出评审范围':'')),node('strong',f.label),node('small',tableLabel(f),'node-context'));if(f.processName)button.append(node('small','所属流程：'+f.processName));if(f.boundaries?.length)button.append(node('small','有原始系统边界说明，点击查看'));button.addEventListener('click',()=>chooseField(f.id));return button;}
function openRelation(id){if(saving||!trace)return;loadRelation(id);}
function edgeButton(edge,fromId){const button=node('button',undefined,'edge-chip');button.type='button';button.dataset.relationId=edge.id;button.append(badge(edge),node('span',nature[edge.nature]||edge.nature));
  const association=['unspecified','association'].includes(edge.direction)||edge.nature==='correspondence';
  const effectiveFrom=edge.direction==='reverse'?edge.target:edge.source;
  button.append(node('span',association?'↔':effectiveFrom===fromId?'→':'←','arrow'));if(edge.direction==='unspecified')button.append(node('small','方向待核对'));button.addEventListener('click',()=>openRelation(edge.id));return button;}
function renderTrace(data){trace=data;summary(data.summary);$('add-relation').disabled=data.root.excluded;$('subject').replaceChildren(node('h1',data.root.label),node('p',locationLabel(data.root)),node('small',data.root.excluded?'全空字段的历史追溯，不能新增或确认关系':'按本字段出现位置与来源快照追溯'));
  const matrix=node('a',mapView?'字段职责评审 ↗':'打开此字段的数据矩阵 ↗');matrix.href='/matrix?field='+encodeURIComponent(root);matrix.target='_blank';matrix.rel='noopener';$('subject').append(matrix);
  if (mapView) {
    const snapshot = node('a','字段有值分析 ↗');
    snapshot.href = snapshotLink(data.root);
    snapshot.target = '_blank';
    snapshot.rel = 'noopener';
    $('subject').append(document.createTextNode('　'),snapshot);
    window.parent.mapWorkspace?.setSnapshot(window,data.root.id,snapshot.href);
  }
  if (Number.isInteger(data.summary.directEvidence)) {
    const governance = node('a','字段治理记录');
    governance.href='/governance?'+new URLSearchParams({field:root});
    governance.target='_blank'; governance.rel='noopener';
    $('subject').append(document.createTextNode('　'),governance);
  }
  const spatial=node('a','查看三维架构 ↗');spatial.href='/architecture?field='+encodeURIComponent(root);spatial.target='_blank';spatial.rel='noopener';$('subject').append(document.createTextNode('　'),spatial);
  const provenance=node('details');provenance.append(node('summary','来源位置与快照'),node('p',[data.root.sourceFile,fieldSourceLocation(data.root),data.root.sourcePointer].filter(Boolean).join(' ／ ')),node('small','技术定位：'+data.root.system+' / '+data.root.table+'.'+data.root.technicalName+(data.root.sourceSha256?' · SHA-256 '+data.root.sourceSha256:'')));$('subject').append(provenance);
  if(data.root.jsonKind==='form_item')$('subject').append(node('p',({current_state:'原文声明：现状材料',proposed_design:'原文声明：拟议设计',to_be:'原文声明：拟议设计'}[data.root.formDesignState]||'原表单的现状或设计属性待核对'),'boundary'));
  for(const boundary of data.root.boundaries || [])$('subject').append(node('p',boundary,'notice'));
  if(data.root.actions.length){const details=node('details');details.append(node('summary','所属数据对象／表单的动作声明（需核对实际办理）'));for(const action of data.root.actions)details.append(node('p',(operation[action.operation]||action.operation||'动作待核对')+' · '+(action.name||'步骤引用待核对'),'actions'));$('subject').append(details);}
  const nodes=new Map(data.nodes.map(n=>[n.id,n])),edges=new Map(data.edges.map(e=>[e.id,e]));$('paths').replaceChildren();
  setMessage('trace-message',data.paths.length?`深度 ${data.depth} 内展开 ${data.nodes.length} 个字段、${data.edges.length} 条关系。上下游按取值／结构方向筛选，字段对应可双向查看。`:'尚无符合当前筛选的可定位链路。可查看候选、扩大深度，或补充有依据的候选关系。');
  $('limit-note').hidden=!data.truncated;$('limit-note').textContent='当前显示部分分支（最多'+data.maxNodes+'个字段、'+data.maxPaths+'条链）。可点击中间字段继续追溯，完整关系见导出。';
  for(const path of data.paths){const section=node('article',undefined,'path');section.append(node('div',(path.confirmed?'全部关系已确认':'含候选关系')+(path.directionPending?' · 含方向待核对':path.containsCorrespondence?' · 含字段对应，不能视为值复制':''),'path-heading'));const scroll=node('div',undefined,'chain-scroll'),chain=node('div',undefined,'chain'),viewNodes=data.direction==='upstream'?[...path.nodes].reverse():path.nodes,viewEdges=data.direction==='upstream'?[...path.edges].reverse():path.edges;viewNodes.forEach((id,i)=>{chain.append(fieldCard(nodes.get(id),id===root));if(i<viewEdges.length)chain.append(edgeButton(edges.get(viewEdges[i]),id));});scroll.append(chain);section.append(scroll);$('paths').append(section);}
  $('relations').replaceChildren(...data.edges.map(edge=>{const button=node('button',undefined,'edge-row');button.type='button';button.dataset.relationId=edge.id;button.append(badge(edge),node('span',' '+nodes.get(edge.source).label+' ↔ '+nodes.get(edge.target).label),node('small',nature[edge.nature]+' · '+edge.evidenceLevel));button.addEventListener('click',()=>openRelation(edge.id));return button;}));
  $('gaps').replaceChildren(node('h2','原文线索与追溯缺口'));if(!data.gaps.length)$('gaps').append(node('p','当前材料未列出其他可定位的字段来源。没有关系不代表没有业务往来；缺少证据时保持待补。','boundary'));
  for(const gap of data.gaps){const details=node('details',undefined,'gap-row');details.append(node('summary',gap.reason),node('pre',JSON.stringify(gap.evidence,null,2)));$('gaps').append(details);}
}
async function refresh(){if(!root){summary(await request('/api/lineage/summary'));return;}const ticket=++epoch;setMessage('trace-message','正在读取追溯链…');try{const q=new URLSearchParams({field:root,direction:$('direction').value,depth:$('depth').value,status:$('status-filter').value,references:String($('include-references').checked)});const data=await request('/api/lineage/trace?'+q);if(ticket===epoch)renderTrace(data);}catch(error){if(ticket===epoch)setMessage('trace-message',error.message,true);}}
for(const id of ['direction','depth','status-filter','include-references'])$(id).addEventListener('change',refresh);$('refresh').addEventListener('click',refresh);
function bindSearch(input,results,system,choose){let timer=0,ticket=0;const load=()=>{clearTimeout(timer);const n=++ticket;timer=setTimeout(async()=>{const q=input.value.trim();if(!q){results.hidden=true;return;}try{const data=await request('/api/lineage/search?'+new URLSearchParams({q,system:system?.value||''}));if(n!==ticket)return;results.hidden=false;results.replaceChildren(...data.fields.map(f=>{const button=node('button');button.type='button';button.append(node('strong',f.label),node('small',locationLabel(f)));button.addEventListener('click',()=>{choose(f);results.hidden=true;});return button;}));if(!data.fields.length)results.append(node('p','未找到当前评审范围内的字段。'));}catch(error){if(n===ticket){results.hidden=false;results.replaceChildren(node('p',error.message));}}},180);};input.addEventListener('input',load);if(system)system.addEventListener('change',load);}
bindSearch($('field-search'),$('field-results'),$('source-filter'),f=>chooseField(f.id));
const initialQuery = new URLSearchParams(location.search).get('q');
if (!root && initialQuery?.trim()) {
  $('field-search').value = initialQuery;
  $('field-search').dispatchEvent(new Event('input'));
}
bindSearch($('target-search'),$('target-results'),null,f=>{if(!active?.proposal)return;active.target=f;$('selected-target').textContent='B：'+locationLabel(f);capture();});
function renderHistory(rows){$('history').replaceChildren(node('h2','保存历史'));for(const row of [...rows].reverse()){const article=node('article');article.append(node('strong','版本 '+row.version+' · '+(row.status==='confirmed'?'已确认':'候选')),node('p',row.reviewer+' · '+new Date(row.savedAt).toLocaleString('zh-CN')),node('p','依据：'+row.evidence),node('p','本次说明：'+row.reason));$('history').append(article);}}
function panel(values,source,target,evidence,rows,proposal=false){form.inert=false;form.dataset.scopeKey=active.key;$('review-empty').hidden=true;form.hidden=false;$('proposal-target').hidden=!proposal;$('endpoints').replaceChildren(node('p','A：'+locationLabel(source)),node('p','B：'+(target?locationLabel(target):'请选择另一个字段')));
  $('evidence-content').replaceChildren(node('p',evidence.assertion||'新增关系仅保存为候选，确认需另行核对。'),node('pre',JSON.stringify(evidence.evidence||[],null,2)));
  document.getElementById('direct-evidence-action')?.remove();
  const direct = evidence.confirmationBasis === 'direct_evidence';
  form.toggleAttribute('data-direct-evidence',direct && !drafts.has(active.key));
  if (direct) {
    const note = node('div',undefined,'direct-evidence-note');
    note.id='direct-evidence-action';
    const assertions = {
      json_form_reference:'当前材料中的字段引用已定位到具体模型属性。',
      derived_template_correspondence:'模板声明由原 JSON 导出，两端字段已唯一定位。',
      view_projection:'查询结果的来源元数据已定位到具体源列。'
    };
    note.append(node('p',assertions[evidence.kind] || evidence.evidenceLevel));
    if (!active.detail?.readOnly && !drafts.has(active.key)) {
      const button=node('button','登记例外');
      button.type='button';
      button.addEventListener('click',()=>{
        form.removeAttribute('data-direct-evidence');
        button.remove();
        form.elements.namedItem('reason').focus();
      });
      note.append(button);
    }
    $('evidence-details').after(note);
  }
  const readOnly=!!active.detail?.readOnly;
  for(const name of names){form.elements.namedItem(name).value=values[name]||({status:'candidate',nature:'unspecified',direction:'unspecified'}[name]||'');form.elements.namedItem(name).disabled=readOnly;}
  for(const name of ['status','nature','direction'])form.elements.namedItem(name).disabled=proposal||readOnly;
  $('save-relation').disabled=readOnly;
  $('relation-status').closest('label').hidden=proposal;setMessage('review-message',readOnly?'包含全空字段，历史只读查看，不纳入应评审。':drafts.has(active.key)?'已恢复此关系未保存的填写':'');$('reload-review').hidden=$('rebase-review').hidden=true;renderHistory(rows);
}
function displayRelation(id,detail){
    const key='relation:'+id,review=detail.edge.review;
    const initial={...Object.fromEntries(names.map(n=>[n,review?.[n]||''])),status:review?.status||'candidate',nature:review?.nature||detail.edge.nature,direction:review?.direction||detail.edge.direction,
      expectedVersion:detail.edge.version,edgeFingerprint:detail.edge.fingerprint,basisDigest:detail.basisDigest,submissionId:uuid()};
    active={key,id,detail,proposal:false,values:drafts.get(key)||initial};panel(active.values,detail.source,detail.target,detail.edge,detail.history);
    if (mapView && !trace?.edges.some(edge=>edge.id===id)) {
      $('endpoints').append(node('p','此关系直接连接当前起点，位于当前展示的追溯链路范围之外。','notice'));
    }
    if(drafts.has(key))compareRevision(active,detail);
}
async function loadRelation(id){const ticket=++panelEpoch;form.inert=true;try{
    const detail=await request('/api/lineage/relations/'+encodeURIComponent(id));if(ticket!==panelEpoch)return;
    if (mapView && !trace?.edges.some(edge=>edge.id===id) && detail.source.id!==root && detail.target.id!==root) {
      active=null;form.hidden=true;$('history').replaceChildren();
      $('review-empty').hidden=false;
      $('review-empty').textContent='当前起点的追溯范围内未找到链接所指的关系。请核对起点及筛选条件。';
      return;
    }
    displayRelation(id,detail);
    mapRelationAddress(id);
  }catch(error){if(ticket===panelEpoch){if(form.hidden){$('review-empty').hidden=false;$('review-empty').textContent=error.message;}else setMessage('review-message',error.message,true);}}finally{if(ticket===panelEpoch)form.inert=false;}}
$('add-relation').addEventListener('click',()=>{if(!trace||saving)return;panelEpoch++;mapRelationAddress(null);const key='proposal:'+root;active={key,proposal:true,source:trace.root,target:null,values:drafts.get(key)||{basisDigest:trace.basisDigest,expectedVersion:0,submissionId:uuid(),status:'candidate',nature:'unspecified',direction:'unspecified'}};
  if(active.values.targetFieldId){const current=active,restoringId=current.values.targetFieldId;request('/api/lineage/trace?field='+encodeURIComponent(restoringId)+'&depth=1').then(data=>{if(active===current&&!current.target&&current.values.targetFieldId===restoringId){current.target=data.root;$('selected-target').textContent='B：'+locationLabel(data.root);}}).catch(()=>{});}
  $('target-search').value='';$('selected-target').textContent='';panel(active.values,trace.root,null,{evidence:[]},[],true);});
form.addEventListener('submit',async event=>{event.preventDefault();if(!active||saving||$('save-relation').disabled)return;capture();const current=active,value={...drafts.get(current.key)};
  if(current.proposal){value.sourceFieldId=current.source.id;value.targetFieldId=current.target?.id||value.targetFieldId;if(!value.targetFieldId){setMessage('review-message','请选择候选关系的另一个字段。',true);return;}}
  saving=true;const controls=[...form.elements].filter(el=>!el.disabled);controls.forEach(el=>el.disabled=true);setMessage('review-message','正在保存关系记录…');
  try{const result=await request('/api/lineage/relations'+(current.proposal?'':'/'+current.id),value);drafts.delete(current.key);updateDraftCount();await refresh();await loadRelation(result.review.itemId);setMessage('review-message','已保存关系记录；字段矩阵和其他关系的状态保持。');}
  catch(error){setMessage('review-message',error.message+' 本次填写已保留。',true);if(error.status===409){current.blocked=true;$('reload-review').hidden=false;}}
  finally{saving=false;controls.forEach(el=>el.disabled=false);if(active?.blocked||active?.detail?.readOnly)$('save-relation').disabled=true;if(active?.proposal)for(const n of ['status','nature','direction'])form.elements.namedItem(n).disabled=true;}
});
function compareRevision(edit, latest) {
  const draft = drafts.get(edit.key) || edit.values;
  const changed = draft.expectedVersion!==latest.edge.version || draft.basisDigest!==latest.basisDigest;
  const invalid = latest.readOnly || draft.edgeFingerprint!==latest.edge.fingerprint;
  edit.latest = changed && !invalid ? latest : null;
  edit.blocked = Boolean(invalid || changed);
  $('save-relation').disabled=edit.blocked;
  $('rebase-review').hidden=!edit.latest;
  if(edit.latest)$('rebase-review').textContent='采用已核对的版本';
  $('reload-review').hidden=true;
  if (invalid) setMessage('review-message','关系的证据或评审范围已变化，保留原填写和版本，请核对来源。',true);
  else if (changed) setMessage('review-message','来源或修订已更新。当前填写基于第 '+draft.expectedVersion+' 版，最新为第 '+latest.edge.version+' 版，请核对历史。');
  else if (drafts.has(edit.key)) setMessage('review-message','已核对版本，保留当前填写。');
}
async function checkActiveVersion(){
  const edit=active, selection=panelEpoch;
  if(!edit||saving||form.inert)return;
  const ticket=++versionCheck;
  const applicable=()=>ticket===versionCheck && edit===active && selection===panelEpoch && !saving;
  edit.blocked=true;edit.latest=null;
  $('save-relation').disabled=true;$('rebase-review').hidden=true;$('reload-review').hidden=true;
  setMessage('review-message','正在核对已保存版本…');
  try{
    const latest=await request(edit.proposal?'/api/lineage/summary':'/api/lineage/relations/'+encodeURIComponent(edit.id));
    if(!applicable())return;
    if(edit.proposal){
      edit.blocked=latest.basisDigest!==edit.values.basisDigest;
      $('save-relation').disabled=edit.blocked;
      setMessage('review-message',edit.blocked?'来源范围已变化，候选关系的填写和字段选择已保留，请核对来源。':'已核对来源范围，保留当前填写。',edit.blocked);
    }else if(!drafts.has(edit.key) && (latest.edge.version!==edit.values.expectedVersion || latest.basisDigest!==edit.values.basisDigest || latest.readOnly!==edit.detail.readOnly)){
      displayRelation(edit.id,latest);
      setMessage('review-message','已读取最新关系，第 '+latest.edge.version+' 版。');
    }else{
      renderHistory(latest.history);
      compareRevision(edit,latest);
      if(!edit.blocked && !drafts.has(edit.key))setMessage('review-message','已核对当前版本。');
    }
  }catch(error){if(applicable()){setMessage('review-message',error.message+' 原填写已保留，可以重新读取。',true);$('reload-review').hidden=false;}}
}
$('reload-review').addEventListener('click',checkActiveVersion);
$('rebase-review').addEventListener('click',()=>{if(!active?.latest)return;capture();const draft=drafts.get(active.key);draft.expectedVersion=active.latest.edge.version;draft.basisDigest=active.latest.basisDigest;draft.submissionId=uuid();active.values=draft;active.latest=null;active.blocked=false;$('save-relation').disabled=false;$('rebase-review').hidden=true;setMessage('review-message','已采用核对后的版本，本次填写保持。');});
if (mapView) {
  const params=new URLSearchParams(location.search);
  for(const [key,id] of [['direction','direction'],['depth','depth'],['status','status-filter']]){
    const select=$(id),value=params.get(key);
    if([...select.options].some(option=>option.value===value))select.value=value;
  }
  $('include-references').checked=params.get('references')==='true';
}
refresh().then(()=>{
  const id=new URLSearchParams(location.search).get('relation');
  if(id && trace && (mapView || trace.edges.some(edge=>edge.id===id)))openRelation(id);
}).catch(error=>setMessage('trace-message',error.message,true));
