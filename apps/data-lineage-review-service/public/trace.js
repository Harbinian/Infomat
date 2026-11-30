import { fieldSourceLocation, tableLabel } from '/field-presentation.js';

const $=id=>document.getElementById(id), form=$('review-form');
const names=['status','nature','direction','reviewer','evidence','method','joinKey','timing','changeRule','reason'];
const nature={value_flow:'取值传递',correspondence:'字段对应',validation_reference:'核验依据',structural_projection:'结构投影',unspecified:'关系待核对'};
const operation={create:'创建',use:'使用',read:'读取',update:'更新',retire:'停用',delete:'删除'};
const drafts=new Map();let trace=null,active=null,root=new URLSearchParams(location.search).get('field'),epoch=0,panelEpoch=0,saving=false;
const node=(tag,text,className)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(className)el.className=className;return el;};
const uuid=()=>{const b=crypto.getRandomValues(new Uint8Array(16));b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;const s=[...b].map(x=>x.toString(16).padStart(2,'0')).join('');return `${s.slice(0,8)}-${s.slice(8,12)}-${s.slice(12,16)}-${s.slice(16,20)}-${s.slice(20)}`;};
async function request(url,body){const response=await fetch(url,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await response.json();if(!response.ok){const e=new Error(data.message||'读取失败');e.status=response.status;throw e;}return data;}
function locationLabel(f){return [f.system,f.processName,tableLabel(f),f.label].filter(Boolean).join(' / ');}
function badge(status){return node('span',status==='confirmed'?'已确认':'候选','badge '+status);}
function updateDraftCount(){$('draft-count').textContent=drafts.size?'未保存 '+drafts.size+' 项':'';}
function capture(){if(!active)return;const values=Object.fromEntries(names.map(name=>[name,form.elements.namedItem(name).value]));drafts.set(active.key,{...active.values,...values,targetFieldId:active.target?.id||active.values.targetFieldId});updateDraftCount();}
form.addEventListener('input',capture);form.addEventListener('change',capture);
window.addEventListener('beforeunload',event=>{if(drafts.size)event.preventDefault();});
function setMessage(id,text,error=false){$(id).textContent=text;$(id).classList.toggle('error',error);}
function summary(s){$('summary').textContent=`当前范围可定位关系 ${s.relations} 条 · 已确认 ${s.confirmed} · 候选 ${s.candidate} · 涉及字段 ${s.fieldsWithRelations} 个 · 全空字段的 ${s.historicalRelations} 条关系保留历史，不计入应评审。`;}
async function chooseField(id){if(saving)return;if(id!==root){panelEpoch++;active=null;form.hidden=true;form.inert=false;$('review-empty').hidden=false;$('review-empty').textContent=drafts.size?'已切换起点；原关系未保存的填写已保留，重新选中该关系可继续。':'点击关系，查看证据和历史；未确认的内容可保存为候选。';$('history').replaceChildren();}root=id;const u=new URL(location.href);u.searchParams.set('field',id);history.replaceState(null,'',u);$('field-results').hidden=true;await refresh();}
function fieldCard(f,current=false){const button=node('button',undefined,'trace-node'+(current?' current':''));button.type='button';button.dataset.fieldId=f.id;button.title=locationLabel(f)+(f.boundaries?.length?'\n'+f.boundaries.join('\n'):'');button.append(node('small',f.system+(f.excluded?' · 已退出评审范围':'')),node('strong',f.label),node('small',tableLabel(f),'node-context'));if(f.processName)button.append(node('small','所属流程：'+f.processName));if(f.boundaries?.length)button.append(node('small','有原始系统边界说明，点击查看'));button.addEventListener('click',()=>chooseField(f.id));return button;}
function openRelation(id){if(saving)return;loadRelation(id);}
function edgeButton(edge,fromId){const button=node('button',undefined,'edge-chip');button.type='button';button.dataset.relationId=edge.id;button.append(badge(edge.status),node('span',nature[edge.nature]||edge.nature));
  const association=['unspecified','association'].includes(edge.direction)||edge.nature==='correspondence';
  const effectiveFrom=edge.direction==='reverse'?edge.target:edge.source;
  button.append(node('span',association?'↔':effectiveFrom===fromId?'→':'←','arrow'));if(edge.direction==='unspecified')button.append(node('small','方向待核对'));button.addEventListener('click',()=>openRelation(edge.id));return button;}
function renderTrace(data){trace=data;summary(data.summary);$('add-relation').disabled=data.root.excluded;$('subject').replaceChildren(node('h1',data.root.label),node('p',locationLabel(data.root)),node('small',data.root.excluded?'全空字段的历史追溯，不能新增或确认关系':'按本字段出现位置与来源快照追溯'));
  const matrix=node('a','打开此字段的数据矩阵 ↗');matrix.href='/matrix?field='+encodeURIComponent(root);matrix.target='_blank';matrix.rel='noopener';$('subject').append(matrix);
    const spatial=node('a','查看三维架构 ↗');spatial.href='/architecture?field='+encodeURIComponent(root);spatial.target='_blank';spatial.rel='noopener';$('subject').append(document.createTextNode('　'),spatial);
  const provenance=node('details');provenance.append(node('summary','来源位置与快照'),node('p',[data.root.sourceFile,fieldSourceLocation(data.root),data.root.sourcePointer].filter(Boolean).join(' ／ ')),node('small','技术定位：'+data.root.system+' / '+data.root.table+'.'+data.root.technicalName+(data.root.sourceSha256?' · SHA-256 '+data.root.sourceSha256:'')));$('subject').append(provenance);
  if(data.root.jsonKind==='form_item')$('subject').append(node('p',({current_state:'原文声明：现状材料',proposed_design:'原文声明：拟议设计',to_be:'原文声明：拟议设计'}[data.root.formDesignState]||'原表单的现状或设计属性待核对'),'boundary'));
  for(const boundary of data.root.boundaries || [])$('subject').append(node('p',boundary,'notice'));
  if(data.root.actions.length){const details=node('details');details.append(node('summary','所属数据对象／表单的动作声明（需核对实际办理）'));for(const action of data.root.actions)details.append(node('p',(operation[action.operation]||action.operation||'动作待核对')+' · '+(action.name||'步骤引用待核对'),'actions'));$('subject').append(details);}
  const nodes=new Map(data.nodes.map(n=>[n.id,n])),edges=new Map(data.edges.map(e=>[e.id,e]));$('paths').replaceChildren();
  setMessage('trace-message',data.paths.length?`深度 ${data.depth} 内展开 ${data.nodes.length} 个字段、${data.edges.length} 条关系。上下游按取值／结构方向筛选，字段对应可双向查看。`:'尚无符合当前筛选的可定位链路。可查看候选、扩大深度，或补充有依据的候选关系。');
  $('limit-note').hidden=!data.truncated;$('limit-note').textContent='当前显示部分分支（最多'+data.maxNodes+'个字段、'+data.maxPaths+'条链）。可点击中间字段继续追溯，完整关系见导出。';
  for(const path of data.paths){const section=node('article',undefined,'path');section.append(node('div',(path.confirmed?'全部关系已确认':'含候选关系')+(path.directionPending?' · 含方向待核对':path.containsCorrespondence?' · 含字段对应，不能视为值复制':''),'path-heading'));const scroll=node('div',undefined,'chain-scroll'),chain=node('div',undefined,'chain'),viewNodes=data.direction==='upstream'?[...path.nodes].reverse():path.nodes,viewEdges=data.direction==='upstream'?[...path.edges].reverse():path.edges;viewNodes.forEach((id,i)=>{chain.append(fieldCard(nodes.get(id),id===root));if(i<viewEdges.length)chain.append(edgeButton(edges.get(viewEdges[i]),id));});scroll.append(chain);section.append(scroll);$('paths').append(section);}
  $('relations').replaceChildren(...data.edges.map(edge=>{const button=node('button',undefined,'edge-row');button.type='button';button.dataset.relationId=edge.id;button.append(badge(edge.status),node('span',' '+nodes.get(edge.source).label+' ↔ '+nodes.get(edge.target).label),node('small',nature[edge.nature]+' · '+edge.evidenceLevel));button.addEventListener('click',()=>openRelation(edge.id));return button;}));
  $('gaps').replaceChildren(node('h2','原文线索与追溯缺口'));if(!data.gaps.length)$('gaps').append(node('p','当前材料未列出其他可定位的字段来源。没有关系不代表没有业务往来；缺少证据时保持待补。','boundary'));
  for(const gap of data.gaps){const details=node('details',undefined,'gap-row');details.append(node('summary',gap.reason),node('pre',JSON.stringify(gap.evidence,null,2)));$('gaps').append(details);}
}
async function refresh(){if(!root){summary(await request('/api/lineage/summary'));return;}const ticket=++epoch;setMessage('trace-message','正在读取追溯链…');try{const q=new URLSearchParams({field:root,direction:$('direction').value,depth:$('depth').value,status:$('status-filter').value,references:String($('include-references').checked)});const data=await request('/api/lineage/trace?'+q);if(ticket===epoch)renderTrace(data);}catch(error){if(ticket===epoch)setMessage('trace-message',error.message,true);}}
for(const id of ['direction','depth','status-filter','include-references'])$(id).addEventListener('change',refresh);$('refresh').addEventListener('click',refresh);
function bindSearch(input,results,system,choose){let timer=0,ticket=0;const load=()=>{clearTimeout(timer);const n=++ticket;timer=setTimeout(async()=>{const q=input.value.trim();if(!q){results.hidden=true;return;}try{const data=await request('/api/lineage/search?'+new URLSearchParams({q,system:system?.value||''}));if(n!==ticket)return;results.hidden=false;results.replaceChildren(...data.fields.map(f=>{const button=node('button');button.type='button';button.append(node('strong',f.label),node('small',locationLabel(f)));button.addEventListener('click',()=>{choose(f);results.hidden=true;});return button;}));if(!data.fields.length)results.append(node('p','未找到当前评审范围内的字段。'));}catch(error){if(n===ticket){results.hidden=false;results.replaceChildren(node('p',error.message));}}},180);};input.addEventListener('input',load);if(system)system.addEventListener('change',load);}
bindSearch($('field-search'),$('field-results'),$('source-filter'),f=>chooseField(f.id));
bindSearch($('target-search'),$('target-results'),null,f=>{if(!active?.proposal)return;active.target=f;$('selected-target').textContent='B：'+locationLabel(f);capture();});
function renderHistory(rows){$('history').replaceChildren(node('h2','保存历史'));for(const row of [...rows].reverse()){const article=node('article');article.append(node('strong','版本 '+row.version+' · '+(row.status==='confirmed'?'已确认':'候选')),node('p',row.reviewer+' · '+new Date(row.savedAt).toLocaleString('zh-CN')),node('p','依据：'+row.evidence),node('p','本次说明：'+row.reason));$('history').append(article);}}
function panel(values,source,target,evidence,rows,proposal=false){form.inert=false;form.dataset.scopeKey=active.key;$('review-empty').hidden=true;form.hidden=false;$('proposal-target').hidden=!proposal;$('endpoints').replaceChildren(node('p','A：'+locationLabel(source)),node('p','B：'+(target?locationLabel(target):'请选择另一个字段')));
  $('evidence-content').replaceChildren(node('p',evidence.assertion||'新增关系仅保存为候选，确认需另行核对。'),node('pre',JSON.stringify(evidence.evidence||[],null,2)));
  const readOnly=!!active.detail?.readOnly;
  for(const name of names){form.elements.namedItem(name).value=values[name]||({status:'candidate',nature:'unspecified',direction:'unspecified'}[name]||'');form.elements.namedItem(name).disabled=readOnly;}
  for(const name of ['status','nature','direction'])form.elements.namedItem(name).disabled=proposal||readOnly;
  $('save-relation').disabled=readOnly;
  $('relation-status').closest('label').hidden=proposal;setMessage('review-message',readOnly?'包含全空字段，历史只读查看，不纳入应评审。':drafts.has(active.key)?'已恢复此关系未保存的填写':'');$('reload-review').hidden=$('rebase-review').hidden=true;renderHistory(rows);
}
async function loadRelation(id){const ticket=++panelEpoch;form.inert=true;try{const detail=await request('/api/lineage/relations/'+id);if(ticket!==panelEpoch)return;const key='relation:'+id,review=detail.edge.review;
    const initial={...Object.fromEntries(names.map(n=>[n,review?.[n]||''])),status:review?.status||'candidate',nature:review?.nature||detail.edge.nature,direction:review?.direction||detail.edge.direction,
      expectedVersion:detail.edge.version,edgeFingerprint:detail.edge.fingerprint,basisDigest:detail.basisDigest,submissionId:uuid()};
    active={key,id,detail,proposal:false,values:drafts.get(key)||initial};panel(active.values,detail.source,detail.target,detail.edge,detail.history);
  }catch(error){setMessage('review-message',error.message,true);}finally{if(ticket===panelEpoch)form.inert=false;}}
$('add-relation').addEventListener('click',()=>{if(!trace||saving)return;panelEpoch++;const key='proposal:'+root;active={key,proposal:true,source:trace.root,target:null,values:drafts.get(key)||{basisDigest:trace.basisDigest,expectedVersion:0,submissionId:uuid(),status:'candidate',nature:'unspecified',direction:'unspecified'}};
  if(active.values.targetFieldId){const current=active,restoringId=current.values.targetFieldId;request('/api/lineage/trace?field='+encodeURIComponent(restoringId)+'&depth=1').then(data=>{if(active===current&&!current.target&&current.values.targetFieldId===restoringId){current.target=data.root;$('selected-target').textContent='B：'+locationLabel(data.root);}}).catch(()=>{});}
  $('target-search').value='';$('selected-target').textContent='';panel(active.values,trace.root,null,{evidence:[]},[],true);});
form.addEventListener('submit',async event=>{event.preventDefault();if(!active||saving)return;capture();const current=active,value={...drafts.get(current.key)};
  if(current.proposal){value.sourceFieldId=current.source.id;value.targetFieldId=current.target?.id||value.targetFieldId;if(!value.targetFieldId){setMessage('review-message','请选择候选关系的另一个字段。',true);return;}}
  saving=true;const controls=[...form.elements].filter(el=>!el.disabled);controls.forEach(el=>el.disabled=true);setMessage('review-message','正在保存关系记录…');
  try{const result=await request('/api/lineage/relations'+(current.proposal?'':'/'+current.id),value);drafts.delete(current.key);updateDraftCount();await refresh();await loadRelation(result.review.itemId);setMessage('review-message','已保存关系记录；字段矩阵和其他关系的状态保持。');}
  catch(error){setMessage('review-message',error.message+' 本次填写已保留。',true);if(error.status===409&&!current.proposal)$('reload-review').hidden=false;}
  finally{saving=false;controls.forEach(el=>el.disabled=false);if(active?.proposal)for(const n of ['status','nature','direction'])form.elements.namedItem(n).disabled=true;}
});
$('reload-review').addEventListener('click',async()=>{if(!active||active.proposal)return;try{const latest=await request('/api/lineage/relations/'+active.id);active.latest=latest;renderHistory(latest.history);
  if(latest.edge.fingerprint!==active.values.edgeFingerprint){setMessage('review-message','原始证据已变化，填写继续保留，请重新选择并核对关系。',true);return;}
  setMessage('review-message','已读取最新版本 '+latest.edge.version+'。历史已更新，本次填写保持；核对后可按最新版本保存。');$('rebase-review').hidden=false;
  }catch(error){setMessage('review-message',error.message,true);}});
$('rebase-review').addEventListener('click',()=>{if(!active?.latest)return;capture();const draft=drafts.get(active.key);draft.expectedVersion=active.latest.edge.version;draft.basisDigest=active.latest.basisDigest;draft.submissionId=uuid();active.values=draft;$('rebase-review').hidden=true;setMessage('review-message','已采用最新版本作为保存基线，本次填写保持。');});
refresh().then(()=>{
  const id=new URLSearchParams(location.search).get('relation');
  if(id && trace?.edges.some(edge=>edge.id===id))openRelation(id);
}).catch(error=>setMessage('trace-message',error.message,true));
