import {intakeAction} from './intake.js';
import {mountInventoryOwners} from './inventory-owners.js';
import {mountRequestChoice} from './inventory-request-choice.js';
import {escape, array, choices, options, heading, button, empty, tag, field, dateTime, short, reviewIdentityName, dirtyDialogs, dialogOpen, openDialog, closeDialog} from './ui.js';
import {mountGraph, destroyGraph, wheelZoomSpeeds} from './graph.js';
import {mountPanelLayout} from './panel-layout.js';
import {classifyHandoffs} from './handoffs.js';
import {renderPage, renderFeedbackTasks, renderOpinionActions, renderOpinionConflict, renderWalkCoverage, renderWalkDetails, renderWalkDiscussion, renderWalkHistory, renderWalkOpinionEditor} from './views.js';
import {runAction} from './forms.js';
import {materialWalkEdits, projectWalkDocument, walkAnchor, walkElement, walkElementIndex, walkElementLabel, walkEndpoints, walkRelationPosition} from './walk-edits.js';
import {isCurrentMaterial} from './material-scope.js';
import {entryFields, entryPayload, opinionEntryLabel, quickOpinionTexts} from './opinion-entry.js';
import {listFeedback} from './feedback-tasks.js';
import {renderWalkArrangement,renderWalkVote} from './joint-review.js';
import {removalFor,activeBatchMaterialIds,activeBatchVersion,isBatchReviewMaterial,isPendingBatchVersion,pendingBatchVersions,walkBatchChoices} from './batch-versions.js';
import {currentBatchQuestions, questionStep, renderBatchQuestionList} from './step-questions.js';
import {openPmoArchive} from './pmo-archive.js';
import {planProcessNames} from './plan-departments.js';
import {initialSection,workspaceSection} from './workspace.js';

const routes = [['overview','◫','评审首页'],['intake','▧','流程收稿箱'],['joint','◉','联合评审事项'],['materials','▤','材料与版本'],['batches','▦','批次计划'],['lineage','▥','数据血缘评审'],['walk','◇','流程走查'],['issues','☷','问题台账'],['observations','◎','系统性问题观察']];
const emptyState = {revision:0,intakeTasks:[],users:[],themes:[],materials:[],batches:[],opinions:[],feedbackReplies:[],issueLedgerOpinionReplies:undefined,issueLedgerBatchReplies:undefined,issues:[],observations:[],jointReviews:[],audit:[],currentUser:null,organizationCatalog:null,reviewRound:null};
const state = {...emptyState};
let session;
let graph;
let toastTimer;
let renderGeneration = 0;
let comparisonGeneration = 0;
let identityGeneration = 0;
let mutationPending = false;
let identityChanging = false;
let identityUnavailable = false;
let renderedRevision;
const documents = new Map();
let displayedWalk;
const opinionBuffers = new Map();
let archivedOpinionPosition;
const loadedFrontendVersion = /^\/_frontend\/([^/]+)\/app\.js$/.exec(new URL(import.meta.url).pathname)?.[1] ?? null;
let latestFrontendVersion = null;
const filters = {intake:{query:'',department:'',status:''},materials:{query:'',theme:'',department:'',status:''},walk:{query:'',department:''},history:{query:'',theme:'',department:'',status:''},lineage:{query:'',department:''},opinions:{query:'',status:''},issues:{query:'',status:'',department:'',opinionDepartment:'',opinionQueue:'pending'}};
const wheelZoomStorageKey = 'infomat.processReview.wheelZoomSpeed';
function readWheelZoomSpeed() {
  try {
    const speed = window.localStorage.getItem(wheelZoomStorageKey);
    if (wheelZoomSpeeds.some(option => option.value === speed)) return speed;
  } catch {
    // Browser storage can be blocked for this address.
  }
  return 'standard';
}
const view = {route:initialSection(location),feedbackQueue:'pending',materialId:'',batchId:'',walkThemeId:'',materialScope:'current',selectedNode:null,selectedRelation:null,laneId:'',detailTab:'node',follow:false,issueId:'',compare:false,compareLeft:'',compareRight:'',projection:false,handoffFocus:false,wheelZoomSpeed:readWheelZoomSpeed()};
let lastFollowedPosition;
const main = document.querySelector('#main');
const frontendUpdate = document.querySelector('#frontend-update');
const archiveButton = document.querySelector('#archive-button');
const versionTaskAlert = document.querySelector('#version-task-alert');
let requestedArchive = new URLSearchParams(location.search).get('action')==='archive';
const panels=mountPanelLayout({captureViewport:()=>graph?.viewport(),restoreViewport:viewport=>{if(viewport)graph?.restoreViewport(viewport,{center:true});else graph?.resize();}});
const context = {
  state, view, filters, documents,
  get user(){return state.currentUser;},
  get intakeEnabled(){return session?.intakeContract==='department-facts-draft-1';},
  get archiveEnabled(){return session?.archiveMode==='rehearsal';},
  archiveRequest:(suffix,body)=>request('/api/approved-archive'+suffix,body?{method:'POST',body:JSON.stringify(body)}:{}),
  role: value=>array(state.currentUser?.roles).includes(value),
  userName:id=>id==='3090-governance-deploy'?'步骤治理部署':reviewIdentityName(state.users.find(user=>user.id===id)) || (id?'未知本地身份':'待指定'),
  themeName:id=>state.themes.find(theme=>theme.id===id)?.name || '待分组',
  materialName:id=>state.materials.find(material=>material.id===id)?.name || '未指定材料',
  async command(type,payload,expectedRevision){return command(type,payload,expectedRevision);},
  async downloadIntake(ids){
    const response=await fetch('/api/intake/download',{method:'POST',credentials:'same-origin',
      headers:{'Content-Type':'application/json','X-Review-CSRF':session.csrfToken},body:JSON.stringify({ids})});
    if(!response.ok)throw new Error((await response.json()).error);
    return response.blob();
  },
  async importFiles(files,expectedRevision){return mutate('/api/import',{files},expectedRevision);},
  async material(id){return loadMaterial(id);},
  walkDocument: () => displayedWalk?.id===view.materialId ? displayedWalk.document : null,
  walkEdits: (id=view.materialId) => materialWalkEdits(state.audit,id),
  canEditWalk:()=>!removalFor(state,view.materialId)&&(!view.batchId||state.batches.some(batch=>batch.id===view.batchId&&activeBatchMaterialIds(batch).includes(view.materialId))),
  hasPendingOpinion:id=>[...opinionBuffers.values()].some(buffer=>buffer.opinionId===id&&Boolean(buffer.dirty||buffer.saving)),
  focusWalkElement, focusWalkAction, focusIssue,
  navigate, render, toast,
  async setOpinion(opinion){
    if(!await openReviewSource(opinion,{forEdit:true}))return;
    const destination=opinionBuffer();
    if(destination.dirty||destination.saving){
      destination.parked=false;
      toast('这个位置已有未提交输入，已打开原输入，请先处理。');
    }else{
      opinionBuffers.set(bufferKey(),{...entryFields(opinion),text:opinion.text,opinionId:opinion.id,nodeRef:opinion.nodeRef||'',relationRef:opinion.relationRef||'',anchorLocked:true,baseRevision:state.revision,savedVersion:opinionVersion(opinion),dirty:false});
    }
    refreshOpinionEditor();
  }
};
function editorPosition(){
  if(archivedOpinionPosition)return archivedOpinionPosition;
  const {selectedNode:node,selectedRelation:relation}=view;
  const position={nodeRef:node?.behavior_ref||'',relationRef:relation?.relation_ref||''};
  const selected=node||relation;
  const document=context.walkDocument();
  if(selected&&walkAnchor(document,position)?.element!==selected){
    const kind=node?'step':'relation';
    position.unresolved=[kind,walkElementIndex(document,kind,selected)];
  }
  return position;
}
function bufferKey(position=editorPosition()){
  return JSON.stringify([state.currentUser?.id,view.materialId,view.batchId,position.nodeRef,position.relationRef,position.unresolved]);
}
const emptyOpinionBuffer=()=>({text:'',opinionId:'',nodeRef:'',relationRef:'',dirty:false});
function opinionBuffer(){
  const key=bufferKey();
  if(!opinionBuffers.has(key))opinionBuffers.set(key,emptyOpinionBuffer());
  return opinionBuffers.get(key);
}
context.opinionBuffer=opinionBuffer;
function parkOpinionBuffer(key){
  const buffer=opinionBuffers.get(key);
  if(buffer?.dirty||buffer?.saving)buffer.parked=true;
  else opinionBuffers.delete(key);
}
function draftStatus(){
  const count=[...opinionBuffers.values()].filter(item=>item.dirty).length+dirtyDialogs.size;
  document.querySelector('#draft-status').textContent=count?`${count} 处未提交输入已保留在本次页面会话`:'';
  if(frontendUpdate){
    frontendUpdate.hidden=!latestFrontendVersion||latestFrontendVersion===loadedFrontendVersion;
    frontendUpdate.disabled=Boolean(count);
    frontendUpdate.textContent=count?'有新版 · 保存后切换':'切换到新版';
  }
  return count;
}
function toast(message){
  const element=document.querySelector('#toast');element.textContent=message;element.hidden=false;
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>{element.hidden=true;},5000);
}
function notice(message,error=false){const element=document.querySelector('#notice');element.textContent=message;element.classList.toggle('error',error);element.hidden=!message;}
function syncVersionTaskAlert(){
  const count=context.role('pmo')?pendingBatchVersions(state).length:0;
  const label=count?`待确认换版申请（${count}）`:'';
  if(versionTaskAlert.textContent!==label)versionTaskAlert.textContent=label;
  versionTaskAlert.hidden=!count;
}
const reviewErrorMessages = new Map([
  ['演练身份不存在', '所选本地身份不存在'],
  ['本机演练会话过多', '本地身份会话过多'],
  ['请先选择本地演练身份', '请先选择本地身份'],
  ['当前演练身份无权执行此操作', '当前身份无权执行此操作']
]);
async function request(path,options={}){
  const response=await fetch(path,{credentials:'same-origin',...options,headers:{...(options.body?{'Content-Type':'application/json','X-Review-CSRF':session?.csrfToken||''}:{}),...options.headers}});
  const body=await response.json();
  if(!response.ok){
    const message=reviewErrorMessages.get(body.error) || body.error;
    const genericConflict=response.status===409&&!['FEEDBACK_CHANGED','FEEDBACK_ALREADY_REPLIED','BATCH_VERSION_CHANGED','BATCH_FEEDBACK_CHANGED','OPINION_VERSION_CHANGED','OPINION_REMOVED','ARCHIVE_CONFLICT'].includes(body.code);
    const error=new Error(genericConflict?'数据已被另一操作更新。你的输入已保留，请核对最新状态后再次提交。':message||'操作未完成，请稍后重试。');
    error.status=response.status;throw error;
  }
  return body;
}
function applySession(nextSession,{preserveWalk=false}={}){
  renderGeneration++;
  session=nextSession;
  latestFrontendVersion=nextSession.frontendVersion??null;
  if(dialogOpen())closeDialog();
  Object.assign(state,emptyState,{users:session.users,currentUser:session.currentUser});
  view.feedbackQueue='pending';
  view.intakeId='';
  Object.assign(filters.intake,{query:'',department:'',status:''});
  if(!preserveWalk){view.selectedNode=null;view.selectedRelation=null;view.laneId='';archivedOpinionPosition=undefined;}
  view.follow=false;lastFollowedPosition=undefined;
  document.querySelector('#identity-select').value=session.currentUser?.id||'';
  document.querySelector('#sync-status').textContent='';
}
async function refresh({display=false}={}){
  const generation=identityGeneration;
  let next;
  try{next=await request('/api/bootstrap');}
  catch(error){if(error.status!==401)throw error;}
  if(generation!==identityGeneration)return;
  if(!next||next.currentUser?.id!==session?.currentUser?.id){
    const actual=await request('/api/session');
    if(generation!==identityGeneration)return;
    identityGeneration++;
    const preserveWalk=Boolean(actual.currentUser&&session?.currentUser&&view.route==='walk'&&!view.compare);
    applySession(actual,{preserveWalk});
    if(actual.currentUser&&actual.currentUser.id===next?.currentUser?.id)Object.assign(state,next);
    notice('其他窗口已切换本地身份。原身份的未提交输入已保留，请核对当前身份。');
    await render({preserveWalk});return;
  }
  if(next.revision<state.revision)return;
  Object.assign(state,next);
  syncVersionTaskAlert();
  latestFrontendVersion=next.frontendVersion??null;
  draftStatus();
  document.querySelector('#sync-status').textContent=`已同步 · ${new Date().toLocaleTimeString('zh-CN',{hour12:false})}`;
  if(display) await render();
}
async function mutate(path,payload,expectedRevision=state.revision,{renderResult=true,updateView}={}){
  if(identityChanging||identityUnavailable)throw new Error('本地身份尚未同步，输入已保留，请完成身份切换后再提交。');
  if(mutationPending)throw new Error('上一项保存正在进行，输入已保留，请稍后再提交。');
  mutationPending=true;document.querySelector('#identity-select').disabled=true;
  try{
    const result=await request(path,{method:'POST',body:JSON.stringify({...payload,expectedRevision})});
    Object.assign(state,result.state);updateView?.();notice('');if(renderResult)await render();return result;
  }catch(error){
    if(error.status===409) await refresh().catch(()=>{});
    notice(error.message,true);throw error;
  }finally{
    mutationPending=false;document.querySelector('#identity-select').disabled=false;
  }
}
async function command(type,payload,expectedRevision){
  const issueId=type.startsWith('issue.')&&payload.issueId;
  const updateView=type==='opinion.delete'?()=>{
    for(const [key,buffer] of opinionBuffers){
      if(buffer.opinionId===payload.opinionId&&!buffer.dirty&&!buffer.saving)opinionBuffers.delete(key);
    }
  }:issueId?()=>{
    if(view.route!=='issues'||view.issueId!==issueId||!filters.issues.status)return;
    const issue=state.issues.find(item=>item.id===issueId);
    if(issue&&issue.status!==filters.issues.status)filters.issues.status='';
  }:undefined;
  const fromWalkReview=view.route==='walk'&&type.startsWith('joint.');
  const result=await mutate('/api/commands',{type,payload},expectedRevision,{updateView,renderResult:!fromWalkReview});
  if(fromWalkReview){syncWalkArrangement();syncWalkVote(true);}
  return result;
}
async function loadMaterial(id){
  if(!id)return null;
  if(!documents.has(id)) documents.set(id,await request(`/api/materials/${encodeURIComponent(id)}`));
  return documents.get(id);
}
function setWalkScope({materialId='',batchId='',themeId='',materialScope='current'}){
  const previousKey=bufferKey();
  if(view.batchId!==batchId){view.questionFilter='all';view.returnQuestionId='';}
  view.materialId=materialId;view.batchId=batchId;view.walkThemeId=themeId;view.follow=false;
  view.materialScope=materialId?(isCurrentMaterial(state,materialId)?'current':'history'):materialScope;
  filters.walk={query:'',department:''};
  lastFollowedPosition=undefined;
  view.selectedNode=null;view.selectedRelation=null;view.laneId='';archivedOpinionPosition=undefined;
  if(previousKey!==bufferKey())parkOpinionBuffer(previousKey);
}
function openPlannedWalk(){
  const batches=walkBatchChoices(state.batches);
  const selected=batches.find(item=>item.value===view.batchId)||batches[0];
  setWalkScope({batchId:selected?.value});
  return navigate('walk');
}
async function navigate(route){
  view.route=route;view.compare=false;if(route!=='walk')view.projection=false;
  const rendering=render();
  main.scrollTop=0;
  await rendering;
  if(!state.currentUser||identityChanging||identityUnavailable||view.route!==route)return;
  const section=workspaceSection(route);
  if(!['overview','materials','intake'].includes(section)){
    if(location.pathname==='/intake')history.replaceState(history.state,'','/review-home'+location.search+location.hash);
    return;
  }
  const url=new URL(location.href);
  url.pathname=section==='overview'?'/review-home':'/'+section;
  if(route===section)url.searchParams.delete('view');
  else url.searchParams.set('view',route);
  if(url.href!==location.href)history.replaceState(history.state,'',url);
}
function focusIssue(id){
  if(view.route!=='issues'||view.issueId!==id)return;
  main.querySelector('.issue-select[aria-pressed="true"]')?.focus({preventScroll:true});
}
async function render({preserveWalk=false}={}){
  const pendingOpinionsOpen=main.querySelector('.opinion-queue')?.open;
  const openThreads=openedWalkThreads(main);
  const retain=preserveWalk&&graph&&view.route==='walk'&&!view.compare&&displayedWalk?.id===view.materialId&&state.materials.some(item=>item.id===view.materialId)&&displayedWalk.editId===context.walkEdits().at(-1)?.id;
  const retained=retain?{canvas:document.querySelector('#graph'),viewport:graph.viewport(),scroll:main.scrollTop,detailScroll:document.querySelector('#walk-detail')?.scrollTop||0}:null;
  const generation=++renderGeneration;
  renderedRevision=state.revision;
  if(view.route==='batches'&&state.currentUser){
    const ambiguous=[...planProcessNames(state,documents)].filter(([,name])=>name===null);
    if(ambiguous.length){
      await Promise.allSettled(ambiguous.map(([id])=>loadMaterial(id)));
      if(generation!==renderGeneration)return;
    }
  }
  syncVersionTaskAlert();
  const availableRoutes=routes.filter(([id])=>id==='intake'?context.intakeEnabled:id!=='joint'||array(state.jointReviews).length);
  const section=workspaceSection(view.route);
  document.querySelector('#navigation').innerHTML=availableRoutes.map(([id,symbol,label])=>{
    const group=({materials:'会前准备',walk:'会议进行',issues:'会后跟进'})[id];
    return `${group?`<span class="nav-group">${group}</span>`:''}<button class="nav-button ${section===id?'active':''}" data-route="${id}" ${section===id?'aria-current="page"':''}><span class="nav-symbol" aria-hidden="true">${symbol}</span>${label}</button>`;
  }).join('');
  if(!retained){destroyGraph();graph=null;}
  document.body.classList.toggle('meeting-mode',Boolean(state.currentUser&&view.projection&&view.route==='walk'&&!view.compare));
  document.querySelector('#export-button').disabled=!state.currentUser;
  if(!state.currentUser){main.innerHTML=empty('请选择本地身份','选择右上角的身份后进入评审工作区。');panels.sync();draftStatus();return;}
  if(retained){
    const template=document.createElement('template');template.innerHTML=renderPage(context);
    const canvas=template.content.querySelector('#graph');
    if(canvas)canvas.replaceWith(retained.canvas);
    else{destroyGraph();graph=null;}
    main.replaceChildren(template.content);
  }else main.innerHTML=renderPage(context);
  restoreWalkThreads(main,openThreads);
  const pendingOpinions=main.querySelector('.opinion-queue');
  if(pendingOpinions&&pendingOpinionsOpen!==undefined)pendingOpinions.open=pendingOpinionsOpen;
  if(view.route==='feedback')loadOpinionPositions(main.querySelector('#feedback-panels'));
  panels.sync();
  draftStatus();
  if(view.route==='walk'&&view.materialId){
    try{
      const material=await loadMaterial(view.materialId);if(generation!==renderGeneration)return;
      if(view.compare){await renderComparison();return;}
      const canvas=document.querySelector('#graph');if(!canvas)return;
      const previous=context.walkDocument(),edits=context.walkEdits();
      const previousPosition=editorPosition(),previousKey=bufferKey(previousPosition);
      const nodeIndex=walkElementIndex(previous,'step',view.selectedNode);
      const relationIndex=walkElementIndex(previous,'relation',view.selectedRelation);
      const walkDocument=retained?displayedWalk.document:projectWalkDocument(material.document,edits);
      displayedWalk={id:material.id,document:walkDocument,editId:edits.at(-1)?.id};
      loadOpinionPositions(main.querySelector('#walk-discussion'));
      const history=document.querySelector('#walk-revision-history');
      if(history)history.innerHTML=renderWalkHistory(context,edits);
      view.selectedNode=walkElement(walkDocument,'step',nodeIndex)||null;
      view.selectedRelation=walkElement(walkDocument,'relation',relationIndex)||null;
      if(previousKey!==bufferKey()){
        const previousBuffer=opinionBuffers.get(previousKey);
        if((previousBuffer?.dirty||previousBuffer?.saving)&&!view.selectedNode&&!view.selectedRelation){
          archivedOpinionPosition=previousPosition;
        }else{
          parkOpinionBuffer(previousKey);
          refreshOpinionEditor();
        }
      }
      if(retained)graph.refreshControls();
      else graph=mountGraph(canvas,walkDocument,{departments:state.departments,actorRoles:state.organizationCatalog?.roles_by_department,wheelZoomSpeed:view.wheelZoomSpeed,onNode:node=>selectNode(node),onEdge:relation=>selectRelation(relation)});
      graph.handoffFocus(Boolean(view.handoffFocus));
      const warnings=[...array(material.warnings),...graph.warnings];
      const warningElement=document.querySelector('#graph-warning');
      warningElement.hidden=!warnings.length;warningElement.textContent=warnings.map(item=>typeof item==='string'?item:(item.message||item.code||'材料存在待核对项')).join('；');
      renderDetails();
      if(retained){graph.restoreViewport(retained.viewport);main.scrollTop=retained.scroll;document.querySelector('#walk-detail').scrollTop=retained.detailScroll;}
      else if(view.selectedNode)graph.focusStep?.(walkDocument.behaviors.indexOf(view.selectedNode));
      else if(view.selectedRelation)graph.focusRelation(walkDocument.flow_relations.indexOf(view.selectedRelation));
      else if(view.laneId)graph.focusLane(view.laneId);
    }catch(error){
      if(generation===renderGeneration){
        loadOpinionPositions(main.querySelector('#walk-discussion'));
        notice(error.message,true);
      }
    }
  }
}
function selectWalkPosition(node=null,relation=null,laneId=''){
  const previousKey=bufferKey();
  view.selectedNode=node;view.selectedRelation=relation;view.laneId=laneId;archivedOpinionPosition=undefined;
  if(previousKey===bufferKey())return;
  parkOpinionBuffer(previousKey);
  refreshOpinionEditor();
}
function selectNode(node){selectWalkPosition(node);if(view.detailTab!=='data')view.detailTab='node';renderDetails({resetScroll:true});}
function selectRelation(relation){selectWalkPosition(null,relation);view.detailTab='node';renderDetails({resetScroll:true});}
function focusWalkStep(index){
  const node=context.walkDocument()?.behaviors?.[index];
  if(!node)return;
  selectNode(node);
  graph?.focusStep?.(index);
}
async function syncBatchQuestionList({restore=false}={}){
  const list=main.querySelector('[data-question-list]');
  if(!list)return;
  const batch=state.batches.find(item=>item.id===view.batchId);
  const revision=String(state.revision);
  list.dataset.revision=revision;
  const ids=new Set(currentBatchQuestions(state,batch).map(q=>q.materialId));
  const missing=[...ids].filter(id=>!documents.has(id));
  if(missing.length)await Promise.allSettled(missing.map(loadMaterial));
  if(!list.isConnected||list.dataset.revision!==revision||batch?.id!==(view.batchId||undefined))return;
  const active=document.activeElement?.dataset;
  const previousId=active?.questionJump,previousFilter=active?.questionFilter;
  list.innerHTML=renderBatchQuestionList(context,batch);
  const targetId=restore?view.returnQuestionId:previousId;
  const item=targetId&&list.querySelector(`[data-question-jump="${CSS.escape(targetId)}"]:not(:disabled)`);
  if(item){item.focus({preventScroll:true});if(restore)item.scrollIntoView({block:'nearest'});}
  else if(previousFilter)list.querySelector(`[data-question-filter="${CSS.escape(previousFilter)}"]`)?.focus({preventScroll:true});
}
async function openQuestionStep(id){
  const batch=state.batches.find(item=>item.id===view.batchId);
  const question=currentBatchQuestions(state,batch).find(item=>item.id===id);
  if(!question){toast('该事项已不在批次当前评审版中。');return;}
  if(view.materialId!==question.materialId){
    setWalkScope({materialId:question.materialId,batchId:batch.id});
    const rendering=render(),generation=renderGeneration;
    await rendering;
    if(generation!==renderGeneration||view.detailTab!=='questions')return;
  }
  const material=state.materials.find(item=>item.id===question.materialId);
  const doc=context.walkDocument(),node=questionStep(question,material,doc);
  if(!node||!graph){toast('原步骤位置已变化，请核对当前材料。');return;}
  view.returnQuestionId=id;
  view.follow=false;lastFollowedPosition=undefined;
  const follow=main.querySelector('#follow-presenter');if(follow)follow.checked=false;
  view.detailTab='node';
  focusWalkStep(doc.behaviors.indexOf(node));
  const panel=main.querySelector(`[data-step-question="${CSS.escape(id)}"]`);
  panel?.focus({preventScroll:true});
  panel?.scrollIntoView({block:'nearest'});
}
function focusWalkRelation(index){
  const relation=context.walkDocument()?.flow_relations?.[index];
  if(!relation)return;
  selectRelation(relation);
  graph?.focusRelation(index);
}
async function openReviewSource(source,{forEdit=false}={}){
  const generation=identityGeneration;
  const material=state.materials.find(item=>item.id===source.materialId);
  const batch=state.batches.find(item=>item.id===source.batchId&&isBatchReviewMaterial(item,material));
  const batchId=(forEdit?source.batchId:batch?.id)||'';
  const current=()=>view.route==='walk'&&!view.compare&&view.materialId===source.materialId&&view.batchId===batchId;
  if(!current()||!graph){
    setWalkScope({materialId:source.materialId,batchId});
    const rendering=navigate('walk'),rendered=renderGeneration;
    await rendering;
    if(rendered!==renderGeneration)return false;
  }
  if(generation!==identityGeneration||!current()||!graph)return false;
  view.follow=false;lastFollowedPosition=undefined;
  const follow=main.querySelector('#follow-presenter');
  if(follow)follow.checked=false;
  view.detailTab='node';
  main.scrollTop=0;
  const anchor=walkAnchor(context.walkDocument(),source);
  if(anchor){
    if(anchor.kind==='step')focusWalkStep(anchor.index);
    else focusWalkRelation(anchor.index);
    return true;
  }
  if(source.nodeRef||source.relationRef){
    toast('已打开来源材料，原意见的位置在当前图中已无法唯一定位。');
    if(forEdit){
      const previousKey=bufferKey();
      view.selectedNode=null;view.selectedRelation=null;view.laneId='';
      archivedOpinionPosition={nodeRef:source.nodeRef||'',relationRef:source.relationRef||''};
      if(previousKey!==bufferKey())parkOpinionBuffer(previousKey);
    }else selectWalkPosition();
    graph.fit();renderDetails({resetScroll:true});
    return forEdit;
  }
  selectWalkPosition();graph.fit();renderDetails({resetScroll:true});
  return true;
}
function locateWalkEntry(){
  const displayed=context.walkDocument(),steps=array(displayed?.behaviors);
  const info=graph?.entryInfo;
  if(!info||!steps.length)return;
  if(info.entry){focusWalkStep(steps.indexOf(info.entry));return;}
  const candidates=new Set(info.candidates);
  const choices=steps.flatMap((node,index)=>info.reason==='multiple'&&!candidates.has(node)?[]:
    [{value:String(index),label:`${index+1}. ${candidates.has(node)?'候选入口 · ':''}${node.behavior_name||'未命名步骤'}`}]);
  const descriptions={
    multiple:'图上有多个没有入线的步骤，请选择要定位的候选入口。',
    cycle:'图上每个步骤都有入线，无法从连线确定入口。请选择要定位的步骤。',
    references:'部分节点标识或连线端点需要核对，无法从连线确定入口。请选择要定位的步骤。',
    disconnected:'候选入口无法沿连线到达全部步骤。请选择要定位的步骤。'
  };
  openDialog({
    key:`locate-entry:${view.materialId}`,userId:state.currentUser.id,transient:true,
    title:'定位入口',description:descriptions[info.reason],submit:'定位所选步骤',
    fields:[{name:'stepIndex',label:'要定位的步骤',type:'select',choices,blank:'请选择步骤',required:true,full:true}],
    onSubmit:({stepIndex})=>{
      if(context.walkDocument()!==displayed)throw new Error('当前流程图已更新，请关闭窗口后重新选择。');
      focusWalkStep(Number(stepIndex));
    }
  });
}
function focusWalkElement(kind,index,materialId){
  if(view.route!=='walk'||view.compare||view.materialId!==materialId)return;
  const document=context.walkDocument(),element=walkElement(document,kind,index);
  if(!element)return;
  if(kind==='step')focusWalkStep(document.behaviors.indexOf(element));
  else{selectRelation(element);graph?.focusRelation(document.flow_relations.indexOf(element));}
}
function focusWalkAction(kind,operation,materialId){
  if(view.route!=='walk'||view.compare||view.materialId!==materialId)return;
  const action=operation==='remove'?`create-walk-${kind}`:`edit-walk-${kind}`;
  main.querySelector(`[data-action="${action}"]`)?.focus({preventScroll:true});
}
function toggleProjection(){
  view.projection=!view.projection;
  if(view.projection){view.preProjectionHandoffFocus=view.handoffFocus;view.handoffFocus=true;if(!['data','vote'].includes(view.detailTab)&&!view.selectedNode&&!view.selectedRelation&&!view.laneId)view.detailTab='handoffs';}
  else view.handoffFocus=Boolean(view.preProjectionHandoffFocus);
  document.body.classList.toggle('meeting-mode',view.projection);
  const toggle=document.querySelector('[data-action="projection"]');if(toggle)toggle.textContent=view.projection?'退出投屏':'会议投屏';
  const focus=document.querySelector('#handoff-focus');if(focus)focus.checked=view.handoffFocus;
  graph?.handoffFocus(view.handoffFocus);renderDetails();main.scrollTop=0;
  requestAnimationFrame(()=>graph?.resize());
}
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&view.projection&&!dialogOpen()){event.preventDefault();toggleProjection();}});
function syncPresenterControl(document){
  const button=main.querySelector('[data-action="present"]');
  if(!button)return;
  const batch=state.batches.find(item=>item.id===view.batchId);
  const canPublish=batch?.status==='frozen'&&context.canEditWalk()&&[batch.leadId,batch.recorderId].includes(state.currentUser?.id);
  const currentGraph=displayedWalk?.id===view.materialId&&displayedWalk.editId===context.walkEdits().at(-1)?.id;
  const unresolved=view.selectedRelation?walkRelationPosition(document,view.selectedRelation)<0:
    view.selectedNode&&!walkEndpoints(document).some(item=>item.value===view.selectedNode.behavior_ref);
  button.disabled=!canPublish||!currentGraph||Boolean(view.laneId||unresolved);
  button.title=!currentGraph?'请等走查图同步后再发布。':
    view.laneId?'请先选择具体步骤或交接，或返回全图。':
    unresolved?'当前位置待核对，请选择可明确定位的步骤或交接。':
    view.selectedRelation?'同步当前交接给跟随主持的参会者':'同步给跟随主持的参会者';
}
function renderDetails({resetScroll=false}={}){
  const element=document.querySelector('#walk-detail');if(!element)return;
  const previousDataTab=document.querySelector('[data-detail-tab="data"]').getAttribute('aria-pressed')==='true';
  if(view.laneId&&!graph?.lanes.some(lane=>lane.id===view.laneId))view.laneId='';
  const materialDocument=context.walkDocument();
  element.innerHTML=renderWalkDetails(context,materialDocument);
  mountInventoryOwners(element,materialDocument,view);
  mountRequestChoice(element,materialDocument,view,state.currentUser?.id);
  if(resetScroll||previousDataTab||view.detailTab==='data')element.scrollTop=0;
  if(view.detailTab==='questions')syncBatchQuestionList({restore:resetScroll});
  const steps=array(materialDocument?.behaviors),relations=array(materialDocument?.flow_relations);
  const info=graph?.entryInfo,entryButton=document.querySelector('[data-action="graph-entry"]');
  if(entryButton){
    entryButton.disabled=!info||!steps.length;
    entryButton.title=entryButton.disabled?'当前没有可定位的步骤':info.entry?'放大并居中显示入口':'查看候选入口或选择要定位的步骤';
  }
  const addRelation=document.querySelector('[data-action="create-walk-relation"]');
  if(addRelation){
    addRelation.disabled=!walkEndpoints(materialDocument).length;
    addRelation.title=addRelation.disabled?'请先新增可定位的步骤':'选择起点、终点和流转条件';
  }
  const handoffs=classifyHandoffs(materialDocument,state.departments,state.organizationCatalog?.roles_by_department),cross=handoffs.filter(item=>item.kind==='cross').length,pending=handoffs.filter(item=>item.kind==='pending').length,scoped=handoffs.filter(item=>item.kind==='scope').length,controls=handoffs.filter(item=>item.kind==='control').length;
  const counts=document.querySelector('#handoff-count');if(counts)counts.textContent=`跨部门 ${cross}${scoped?` · 按事项衔接 ${scoped}`:""}${controls?` · 流程控制衔接 ${controls}`:""} · 部门待核对 ${pending}`;
  const laneSelect=document.querySelector('#walk-lane');if(laneSelect)laneSelect.innerHTML=options((graph?.lanes||[]).map(lane=>({value:lane.id,label:`${lane.label} · ${lane.nodeIds.length}步`})),view.laneId||'','全部部门泳道');
  const jump=document.querySelector('#walk-step');
  const candidates=new Set(info?.candidates);
  const selectedStep=view.selectedNode?String(steps.indexOf(view.selectedNode)):'';
  if(jump)jump.innerHTML=options(steps.map((node,index)=>({value:String(index),label:`${index+1}. ${node===info?.entry?'入口 · ':candidates.has(node)?'候选入口 · ':''}${node.behavior_name}`})),selectedStep,'整份流程 · 选择步骤定位');
  const sectionSelect=document.querySelector('#walk-section'),sections=graph?.sections||[];
  sectionSelect.closest('label').hidden=sections.length<2;
  sectionSelect.innerHTML=options(sections,selectedStep,'选择一段定位');
  const position=document.querySelector('#graph-position');
  const lane=graph?.lanes.find(item=>item.id===view.laneId);
  if(position)position.textContent=view.selectedNode?`当前：${view.selectedNode.behavior_name} · 已突出相邻交接`:view.selectedRelation?'当前：选中交接关系 · 完整条件见右侧':lane?`当前：${lane.label} · ${lane.nodeIds.length} 个步骤 · 点击步骤或交接查看详情`:`${steps.length} 个步骤 · ${relations.length} 条关系 · 点击节点开始走查`;
  syncPresenterControl(materialDocument);
  document.querySelectorAll('[data-detail-tab]').forEach(item=>{
    const selected=item.dataset.detailTab===view.detailTab;
    item.classList.toggle('active',selected);
    item.setAttribute('aria-pressed',String(selected));
  });
  renderOpinionContext();
}
function renderOpinionContext(){
  const label=document.querySelector('#editor-context');
  if(label){
    const buffer=opinionBuffer();
    const materialDocument=context.walkDocument();
    const steps=array(materialDocument?.behaviors),relations=array(materialDocument?.flow_relations);
    const anchoredNode=steps.find(node=>node.behavior_ref===buffer.nodeRef);
    const anchoredRelation=relations.find(item=>item.relation_ref===buffer.relationRef),describeRelation=relation=>relation?`${steps.find(n=>n.behavior_ref===relation.from_behavior_ref)?.behavior_name||'起点待核对'} → ${steps.find(n=>n.behavior_ref===relation.to_behavior_ref)?.behavior_name||'终点待核对'}`:'原选中关系';
    const anchor=buffer.anchorLocked?(buffer.nodeRef?`已固定定位：${anchoredNode?.behavior_name||'原步骤'}`:buffer.relationRef?`已固定交接：${describeRelation(anchoredRelation)}`:'已固定定位：整份流程材料'):(view.selectedNode?`将定位步骤：${view.selectedNode.behavior_name}`:view.selectedRelation?`将定位交接：${describeRelation(view.selectedRelation)}`:'将定位：整份流程材料');
    label.textContent=anchor+(buffer.opinionId?' · 更正保留历史':'');
  }
}
async function renderComparison(){
  const generation=++comparisonGeneration;
  await Promise.all(['Left','Right'].map(async side=>{
    const id=view[`compare${side}`],element=document.querySelector(`#compare-${side.toLowerCase()}`);
    if(!element)return;
    if(!id){element.innerHTML=empty('选择需要对照的材料');return;}
    const current=()=>generation===comparisonGeneration&&view.compare&&view[`compare${side}`]===id&&element.isConnected;
    element.innerHTML=empty('正在载入所选材料');
    try{
      const material=await loadMaterial(id);if(!current())return;
      const document=material.document;const process=document.process||{};
      element.innerHTML=`<h3>${escape(material.name)}</h3><p class="subtle-text">${escape(material.sourcePath)}</p><dl class="record-detail">${field('材料所述归属',material.declaredDepartment)}${field('目的',process.purpose)}${field('范围',process.scope)}</dl><div class="muted-block">${array(document.behaviors).length} 个步骤 · ${array(document.data_objects).length} 个数据对象 · ${array(document.forms).length} 个表单</div>${array(document.behaviors).map((node,index)=>`<div class="step-item"><strong>${index+1}. ${escape(node.behavior_name)}</strong><p>办理角色：${escape(node.current_actor_role||(node.walkthrough_actor_kind==='process_control'?'无需办理人':'未填写'))}</p><p>${escape(node.behavior_description||'')}</p><p>完成标准：${escape(node.completion_standard||'未填写')}</p></div>`).join('')}`;
    }catch(error){if(current())element.innerHTML=empty('无法读取材料',error.message);}
  }));
}
function opinionVersion(opinion){
  return opinion?JSON.stringify([opinion.status,opinion.text,opinion.attribution,opinion.updatedAt,opinion.history?.length,opinion.removal?.revision]):null;
}
function loadOpinionPositions(panel){
  const labels=panel?.querySelectorAll('[data-opinion-position]');
  if(!labels?.length)return;
  const opinions=new Map(state.opinions.map(opinion=>[opinion.id,opinion]));
  const materials=new Map();
  for(const label of labels){
    const opinion=opinions.get(label.dataset.opinionPosition);
    const fallback=opinion?.nodeRef?'步骤位置待核对':'连线位置待核对';
    if(!opinion){label.textContent='位置待核对';continue;}
    const {materialId}=opinion;
    if(!materials.has(materialId)){
      materials.set(materialId,loadMaterial(materialId).then(({document:original})=>{
        const edits=context.walkEdits(materialId);
        const displayed=displayedWalk?.id===materialId&&displayedWalk.editId===edits.at(-1)?.id;
        return {original,current:displayed?displayedWalk.document:projectWalkDocument(original,edits)};
      }).catch(()=>null));
    }
    materials.get(materialId).then(material=>{
      if(!label.isConnected)return;
      const current=material?.current;
      const anchor=current&&walkAnchor(current,opinion);
      const original=!anchor&&material?.original;
      const position=anchor||(original&&walkAnchor(original,opinion));
      if(!position){label.textContent=fallback;return;}
      const title=walkElementLabel(anchor?current:original,position.kind,position.element,{numberEndpoints:true});
      const location=position.kind==='step'?`步骤 ${position.index+1} · ${title}`:`连线 · ${title}`;
      label.textContent=anchor?location:`原图 · ${location}`;
    });
  }
}
function syncFeedbackTasks({changeQueue=false}={}){
  const panel=document.querySelector('#feedback-panels');
  if(!panel||dialogOpen()||(!changeQueue&&panel.dataset.revision===String(state.revision)))return;
  const focused=panel.contains(document.activeElement)?document.activeElement.dataset:null;
  panel.innerHTML=renderFeedbackTasks(context);
  panel.dataset.revision=state.revision;
  if(changeQueue||focused){
    const selected=panel.querySelector('[data-action="feedback-queue"][aria-pressed="true"]');
    const previous=!changeQueue&&[...panel.querySelectorAll('[data-action]')].find(button=>button.dataset.action===focused.action&&button.dataset.id===focused.id);
    (previous||selected)?.focus({preventScroll:true});
  }
  loadOpinionPositions(panel);
}
function openedWalkThreads(root){
  return new Set([...root.querySelectorAll('details[data-walk-thread][open]')].map(item=>item.dataset.walkThread));
}
function restoreWalkThreads(root,open){
  if(!open.size)return;
  for(const item of root.querySelectorAll('details[data-walk-thread]')){
    if(open.has(item.dataset.walkThread))item.open=true;
  }
}
function syncWalkDiscussion(){
  const discussion=document.querySelector('#walk-discussion');
  if(!discussion||discussion.dataset.revision===String(state.revision)||dialogOpen())return;
  const focus=document.activeElement;
  const focusedThread=focus?.matches('details[data-walk-thread] > summary')?focus.parentElement.dataset.walkThread:null;
  if(discussion.contains(focus)&&!focusedThread)return;
  const openThreads=openedWalkThreads(discussion);
  discussion.innerHTML=renderWalkDiscussion(context);
  restoreWalkThreads(discussion,openThreads);
  if(focusedThread){
    const item=[...discussion.querySelectorAll('details[data-walk-thread]')].find(item=>item.dataset.walkThread===focusedThread);
    item?.querySelector('summary').focus({preventScroll:true});
  }
  discussion.dataset.revision=state.revision;
  loadOpinionPositions(discussion);
}
function syncWalkBatchPicker(){
  const select=document.querySelector('#walk-batch');
  if(!select||select===document.activeElement)return;
  const batches=walkBatchChoices(state.batches);
  const unchanged=select.options.length===batches.length+1&&batches.every(({value,label},index)=>{
    const option=select.options[index+1];
    return option.value===value&&option.text===label;
  });
  if(unchanged)return;
  select.innerHTML=options(batches,view.batchId,'独立浏览');
  select.closest('label').hidden=!batches.length;
}
function syncWalkArrangement(){
  const arrangement=document.getElementById('walk-arrangement');
  if(!arrangement||arrangement.dataset.revision===String(state.revision))return;
  const focused=arrangement.contains(document.activeElement);
  arrangement.innerHTML=renderWalkArrangement(context);
  arrangement.dataset.revision=state.revision;
  if(focused)arrangement.querySelector('#walk-arrangement-status')?.focus({preventScroll:true});
}
function syncWalkVote(force=false){
  const vote=document.getElementById('walk-vote');
  if(!vote||(!force&&(dialogOpen()||vote.dataset.revision===String(state.revision))))return;
  const detail=vote.parentElement,scroll=detail.scrollTop;
  const focused=vote.contains(document.activeElement)?document.activeElement.dataset:null;
  detail.innerHTML=renderWalkVote(context,context.walkDocument());
  detail.scrollTop=scroll;
  if(focused){
    const button=[...detail.querySelectorAll('[data-action]')].find(el=>el.dataset.action===focused.action&&el.dataset.id===focused.id);
    (button||detail).focus({preventScroll:true});
  }
}
function refreshOpinionEditor(){
  const editor=main.querySelector('.opinion-editor');
  if(editor){
    editor.innerHTML=renderWalkOpinionEditor(context);
    editor.scrollTop=0;
    renderOpinionContext();
  }
  draftStatus();
}
function resumeOpinionInput(){
  const buffer=opinionBuffer();
  if(!buffer.parked)return;
  buffer.parked=false;
  refreshOpinionEditor();
  main.querySelector('#opinion-text')?.focus();
}
function updateOpinionEditor(buffer){
  if(view.route!=='walk'||view.compare||opinionBuffer()!==buffer||buffer.parked)return;
  renderOpinionContext();draftStatus();
  for(const [id,content] of [['opinion-actions',renderOpinionActions(context)],['opinion-conflict',renderOpinionConflict(context)]]){
    const element=document.getElementById(id);
    if(element)element.innerHTML=content;
  }
  syncWalkDiscussion();
}
function checkOpinionConflict(buffer){
  if(!buffer.opinionId)return false;
  const latest=state.opinions.find(item=>item.id===buffer.opinionId);
  const version=opinionVersion(latest);
  if(version!==buffer.savedVersion){
    buffer.conflict={version,text:latest?.text,attribution:latest?opinionEntryLabel(latest,context.userName):'',removed:Boolean(latest?.removal?.deleted)};
    notice('');updateOpinionEditor(buffer);
    return true;
  }
  return Boolean(buffer.conflict);
}
function acknowledgeOpinionConflict(){
  const buffer=opinionBuffer();
  const latest=state.opinions.find(item=>item.id===buffer.opinionId);
  if(!buffer.conflict||!latest||latest.removal?.deleted)return;
  const version=opinionVersion(latest);
  if(version!==buffer.conflict.version){checkOpinionConflict(buffer);return;}
  buffer.savedVersion=version;buffer.baseRevision=state.revision;buffer.conflict=null;
  updateOpinionEditor(buffer);
  document.querySelector('#opinion-text')?.focus();
}
function syncWalkOpinionRemoval(){
  if(!main.querySelector('#opinion-text'))return;
  const buffer=opinionBuffer();
  if(!buffer.opinionId)return;
  const latest=state.opinions.find(item=>item.id===buffer.opinionId);
  if(latest?.removal?.deleted&&!buffer.dirty&&!buffer.saving){
    opinionBuffers.delete(bufferKey());
    refreshOpinionEditor();
  }else if((latest?.removal?.deleted||buffer.conflict?.removed)&&buffer.conflict?.version!==opinionVersion(latest)){
    checkOpinionConflict(buffer);
  }
}
function fillQuickOpinion(id){
  const input=document.querySelector('#opinion-text');
  if(!input||!context.role('participant')||!context.canEditWalk()||!Object.hasOwn(quickOpinionTexts,id))return;
  const buffer=opinionBuffer();
  if(buffer.parked)return;
  if(state.opinions.some(item=>item.id===buffer.opinionId&&item.status==='submitted')){
    toast('当前正在更正已提交的意见。如需填写另一条意见，请先点击「另写一条」。');return;
  }
  if(input.value.trim()&&!Object.values(quickOpinionTexts).includes(input.value)){
    toast('意见栏已有正文，原输入已保留。清空后可使用快捷选项。');input.focus();return;
  }
  input.value=quickOpinionTexts[id];
  input.dispatchEvent(new Event('input',{bubbles:true}));
  input.focus();
}
async function saveOpinion(submit){
  const key=bufferKey(),buffer=opinionBuffer();
  if(buffer.parked||buffer.saving)return;
  if(!buffer.text.trim()){toast('请先填写意见内容。');return;}
  if(!buffer.opinionId&&editorPosition().unresolved){toast('当前位置无法唯一定位，请核对步骤或连线后再提交。');return;}
  if(buffer.entryMode==='pmo_recorded'&&!buffer.proposerDepartment){toast('请选择意见提出部门。');return;}
  if(checkOpinionConflict(buffer))return;
  if(!submit&&state.opinions.some(item=>item.id===buffer.opinionId&&item.status==='submitted')){toast('已提交意见请使用“提交更正”，原意见与更正历史会继续保留。');return;}
  const inputVersion=()=>JSON.stringify([buffer.text,buffer.entryMode,buffer.proposerDepartment]);
  const savingVersion=inputVersion();
  const payload={materialId:view.materialId,batchId:view.batchId||undefined,text:buffer.text,submit,...entryPayload(buffer)};
  if(buffer.opinionId)payload.opinionId=buffer.opinionId;
  payload.nodeRef=buffer.nodeRef||'';payload.relationRef=buffer.relationRef||'';
  const expectedRevision=buffer.baseRevision??state.revision,auditIndex=state.audit.length;
  let saved;
  buffer.saving=true;
  try{saved=(await mutate('/api/commands',{type:'opinion.save',payload},expectedRevision,{renderResult:false})).state;}
  catch(error){
    if(error.status===409){if(checkOpinionConflict(buffer))return;buffer.baseRevision=state.revision;}
    throw error;
  }finally{buffer.saving=false;}
  buffer.dirty=inputVersion()!==savingVersion;
  buffer.baseRevision=saved.revision;
  if(saved.revision===expectedRevision+1){
    // A successful save from this page leaves its other opinion buffers current.
    for(const other of opinionBuffers.values()){
      if(other.baseRevision===expectedRevision)other.baseRevision=saved.revision;
    }
  }
  const savedEntry=saved.audit[auditIndex];
  if(!buffer.opinionId&&savedEntry?.operation==='opinion.save')buffer.opinionId=savedEntry.detail.targetId;
  buffer.savedVersion=opinionVersion(saved.opinions.find(item=>item.id===buffer.opinionId));
  if(buffer.parked&&!buffer.dirty){
    opinionBuffers.delete(key);
    if(bufferKey()===key)refreshOpinionEditor();
  }else updateOpinionEditor(buffer);
  draftStatus();syncWalkDiscussion();
  if(['opinions','issues'].includes(view.route))await render();
  toast(buffer.dirty?'提交前的内容已保存，保存期间补充的输入仍待提交。':submit?'意见已提交，可在「我的意见」查看，记录员可在问题台账整理。':'草稿已保存，可在「我的意见」继续编辑。');
}
document.addEventListener('click',async event=>{
  const route=event.target.closest('[data-route]');
  if(route){
    if(route.dataset.route==='walk')return openPlannedWalk();
    const subview=route.closest('.workspace-sections');
    await navigate(route.dataset.route);
    if(subview)main.querySelector('.workspace-sections [aria-pressed="true"]')?.focus({preventScroll:true});
    return;
  }
  const tab=event.target.closest('[data-detail-tab]');if(tab){const changed=view.detailTab!==tab.dataset.detailTab;view.detailTab=tab.dataset.detailTab;renderDetails({resetScroll:changed});return;}
  const filter=event.target.closest('[data-question-filter]');
  if(filter){view.questionFilter=filter.dataset.questionFilter;await syncBatchQuestionList();main.querySelector('#walk-detail').scrollTop=0;return;}
  const question=event.target.closest('[data-question-jump]');
  if(question&&!question.disabled){try{await openQuestionStep(question.dataset.questionJump);}catch(error){notice(error.message,true);}return;}
  const dataSection=event.target.closest('[data-walk-data-section]');
  if(dataSection){
    const panel=document.querySelector('#walk-detail'),heading=document.getElementById(`walk-${dataSection.dataset.walkDataSection}`);
    const inset=parseFloat(getComputedStyle(panel).paddingTop)+dataSection.closest('.walk-data-navigation').offsetHeight+8;
    heading.focus({preventScroll:true});
    panel.scrollTop+=heading.getBoundingClientRect().top-panel.getBoundingClientRect().top-inset;
    return;
  }
  const detailJump=event.target.closest('[data-node-index], [data-relation-index]');
  if(detailJump){
    if(Object.hasOwn(detailJump.dataset,'nodeIndex'))focusWalkStep(Number(detailJump.dataset.nodeIndex));
    else focusWalkRelation(Number(detailJump.dataset.relationIndex));
    document.querySelector('#walk-detail').focus({preventScroll:true});
    return;
  }
  const target=event.target.closest('[data-action]');if(!target||target.disabled)return;
  const {action,id}=target.dataset;
  try{
    if(action.startsWith('intake-'))await intakeAction(action.slice(7),id,context);
    else if(action==='back-to-question-list'){view.detailTab='questions';renderDetails({resetScroll:true});}
    else if(action==='retry-question-list')await syncBatchQuestionList();
    else if(action==='plan-department'){
      view.planDepartment=id?{department:id,kind:target.dataset.kind}:undefined;
      await render();
      main.querySelector(id?'.plan-bar[aria-pressed="true"]':'.plan-table-scroll')?.focus({preventScroll:true});
    }
    else if(action==='archive-lookup')openPmoArchive(context,true);
    else if(action==='open-lineage-material'){setWalkScope({materialId:id});view.detailTab='lineage';navigate('walk');}
    else if(action==='open-material'){setWalkScope({materialId:id});navigate('walk');}
    else if(action==='open-batch'){
      const base=target.dataset.baselineId;
      const batch=state.batches.find(item=>item.id===id);
      setWalkScope({batchId:id,materialId:base&&batch?activeBatchVersion(batch,base):''});
      navigate('walk');
    }
    else if(action==='archived-review-discussion'){
      await openReviewSource({materialId:id,batchId:view.versionBatchId});
    }
    else if(action==='open-batch-versions'){view.versionBatchId=id;navigate('batch-versions');}
    else if(action==='open-version-queue'&&context.role('pmo')&&!identityChanging&&!identityUnavailable){
      view.feedbackQueue='versions';
      await navigate('feedback');
      main.querySelector('#feedback-tasks-title')?.focus({preventScroll:true});
    }
    else if(action==='open-version-task'&&context.role('pmo')){
      const material=state.materials.find(item=>item.id===id);
      const batch=state.batches.find(item=>item.id===material?.batchVersion?.batchId);
      if(!isPendingBatchVersion(batch,material)){syncFeedbackTasks();toast('该版本的待办状态已更新。');return;}
      view.versionBatchId=batch.id;
      await navigate('batch-versions');
      main.querySelector(`[data-action="inspect-batch-version"][data-id="${CSS.escape(id)}"]`)?.focus();
      await runAction('inspect-batch-version',id,context);
    }
    else if(action==='open-current-batch-version'){
      const batch=state.batches.find(item=>item.id===view.batchId);
      const material=state.materials.find(item=>item.id===id);
      if(batch&&material){setWalkScope({batchId:batch.id,materialId:activeBatchVersion(batch,material.batchVersion?.baselineId||id)});navigate('walk');}
    }
    else if(action==='browse-theme'){setWalkScope({themeId:id});navigate('walk');}
    else if(action==='browse-all-materials'){setWalkScope({materialId:view.route==='walk'?view.materialId:'',materialScope:view.route==='walk'?view.materialScope:'current'});navigate('walk');}
    else if(action==='graph-fit'){selectWalkPosition();graph?.fit();renderDetails({resetScroll:true});}
    else if(action==='graph-entry')locateWalkEntry();
    else if(action==='graph-readable'){
      const steps=array(context.walkDocument()?.behaviors);
      focusWalkStep(view.selectedNode?steps.indexOf(view.selectedNode):0);
    }
    else if(action==='graph-in')graph?.zoom(1.2);
    else if(action==='graph-out')graph?.zoom(1/1.2);
    else if(action==='projection')toggleProjection();
    else if(action==='record-handoff'){
      const buffer=opinionBuffer(),reference=view.selectedRelation?.relation_ref||'';
      const matches=array(context.walkDocument()?.flow_relations).filter(item=>item.relation_ref===reference);
      if(!reference||matches.length!==1){toast('本交接的连线标识待核对，暂不能定位意见。');return;}
      if(buffer.parked){main.querySelector('[data-action="resume-opinion-input"]')?.focus();return;}
      buffer.nodeRef='';buffer.relationRef=reference;buffer.anchorLocked=true;
      renderDetails();
      const input=document.querySelector('#opinion-text');input?.scrollIntoView({block:'nearest'});input?.focus();
    }
    else if(action==='fill-quick-opinion')fillQuickOpinion(id);
    else if(action==='resume-opinion-input')resumeOpinionInput();
    else if(action==='save-opinion'||action==='submit-opinion')await saveOpinion(action==='submit-opinion');
    else if(action==='acknowledge-opinion-conflict')acknowledgeOpinionConflict();
    else if(action==='new-opinion'){
      const buffer=opinionBuffer();
      if(buffer.dirty||buffer.saving){toast('请先保存或提交当前意见，输入已保留。');return;}
      if(archivedOpinionPosition)selectWalkPosition();
      else{opinionBuffers.delete(bufferKey());refreshOpinionEditor();}
    }
    else if(action==='select-issue'){
      const restoreFocus=target.classList.contains('issue-select')&&document.activeElement===target;
      view.issueId=id;await render();
      if(restoreFocus)focusIssue(id);
    }
    else if(action==='open-linked-issue'){view.issueId=id;Object.assign(filters.issues,{query:'',status:'',department:''});navigate('issues');}
    else if(action==='open-opinion-source'){const opinion=state.opinions.find(item=>item.id===id);if(opinion)await openReviewSource(opinion);}
    else if(action==='open-batch-feedback-source'){const feedback=listFeedback(state).find(entry=>entry.key===id);if(feedback)await openReviewSource(feedback);}
    else if(action==='compare'){view.compare=!view.compare;view.compareLeft=view.materialId;view.compareRight=state.materials.find(item=>item.id===view.materialId)?.predecessorId||state.materials.find(item=>item.id!==view.materialId&&!item.batchVersion)?.id||'';render();}
    else if(action==='present'){
      const payload={batchId:view.batchId,materialId:view.materialId,nodeRef:view.selectedNode?.behavior_ref||''};
      if(view.selectedRelation)payload.relationIndex=walkRelationPosition(context.walkDocument(),view.selectedRelation);
      await mutate('/api/commands',{type:'batch.present',payload},state.revision,{renderResult:false});
      toast('主持投屏位置已更新，跟随主持的参会者将同步。');
    }
    else if(action==='theme-materials'){filters.materials={query:'',department:'',status:'',theme:id};navigate('materials');}
    else if(action==='pending-materials'){filters.materials={query:'',theme:'',status:'pending',department:context.role('representative')?state.currentUser.department:''};navigate('materials');}
    else if(action==='clear-walk-filters'){
      filters.walk={query:'',department:''};
      for(const input of main.querySelectorAll('[data-filter^="walk."]'))input.value='';
      refreshListFilterRegions();
    }
    else if(action==='browse-flow'){openPlannedWalk();}
    else if(action==='go-page'){if(id==='walk')setWalkScope({});navigate(id);}
    else if(action==='feedback-queue'){view.feedbackQueue=id;syncFeedbackTasks({changeQueue:true});}
    else if(action==='issue-status'){filters.issues.status=id;navigate('issues');}
    else if(action==='opinion-queue-view'&&['pending','handled'].includes(id)){
      filters.issues.opinionQueue=id;
      const queue=target.closest('.opinion-queue');
      refreshListFilterRegions(queue.querySelectorAll('[data-filter-region]'));
      queue.querySelector('[data-action="opinion-queue-view"][aria-pressed="true"]')?.focus({preventScroll:true});
    }
    else await runAction(action,id,context);
  }catch(error){notice(error.message,true);}
});
function applyListFilter(input){
  const [page,key]=input.dataset.filter.split('.');
  if(page!==view.route||filters[page][key]===input.value)return;
  filters[page][key]=input.value;
  const regions=main.querySelectorAll('[data-filter-region]');
  refreshListFilterRegions(page==='issues'?[...regions].filter(region=>
    Boolean(region.closest('.opinion-queue'))===(key==='opinionDepartment')):regions);
}
function refreshListFilterRegions(regions=main.querySelectorAll('[data-filter-region]')){
  const markup=document.createElement('template');
  markup.innerHTML=renderPage(context);
  for(const region of regions){
    const next=markup.content.querySelector(`[data-filter-region="${region.dataset.filterRegion}"]`);
    if(next){
      const selectedValue=next.value;
      region.replaceChildren(...next.childNodes);
      if(region instanceof HTMLSelectElement)region.value=selectedValue;
    }
  }
}
document.addEventListener('input',event=>{
  if(event.target.id==='opinion-text'||event.target.dataset.opinionEntry){
    const buffer=opinionBuffer();
    if(buffer.parked)return;
    if(!buffer.dirty&&!buffer.opinionId)buffer.baseRevision=state.revision;
    if(!buffer.anchorLocked){
      const {nodeRef,relationRef}=editorPosition();
      Object.assign(buffer,{nodeRef,relationRef,anchorLocked:true});
    }
    if(event.target.id==='opinion-text')buffer.text=event.target.value;
    else buffer[event.target.dataset.opinionEntry]=event.target.value;
    buffer.dirty=true;draftStatus();renderOpinionContext();
    if(event.target.id==='opinion-entry-mode')document.querySelector('#opinion-proposer-fields').hidden=buffer.entryMode!=='pmo_recorded';
    const actions=document.querySelector('#opinion-actions');if(actions)actions.innerHTML=renderOpinionActions(context);
  }
  if(event.target.matches('input[type="search"][data-filter]')&&!event.isComposing)applyListFilter(event.target);
});
document.addEventListener('compositionend',event=>{
  if(event.target.matches('input[type="search"][data-filter]'))applyListFilter(event.target);
});
document.addEventListener('change',async event=>{
  const target=event.target;
  if(target.matches('select[data-filter]'))applyListFilter(target);
  if(target.id==='walk-material'&&target.value){
    const previousKey=bufferKey();
    view.materialId=target.value;view.materialScope=isCurrentMaterial(state,target.value)?'current':'history';
    view.selectedNode=null;view.selectedRelation=null;view.laneId='';archivedOpinionPosition=undefined;
    if(previousKey!==bufferKey())parkOpinionBuffer(previousKey);
    render();
  }
  if(target.id==='walk-scope'){setWalkScope({materialScope:target.value});render();}
  if(target.id==='walk-batch'){setWalkScope({batchId:target.value});render();}
  if(target.id==='follow-presenter'){
    view.follow=target.checked;lastFollowedPosition=undefined;
    if(view.follow)await followPresenter();
  }
  if(target.id==='handoff-focus'){view.handoffFocus=target.checked;graph?.handoffFocus(view.handoffFocus);}
  if(target.id==='walk-wheel-speed'){
    const speed = target.value;
    if (!wheelZoomSpeeds.some(option => option.value === speed)) return;
    view.wheelZoomSpeed = speed;
    graph?.setWheelZoomSpeed?.(speed);
    try {
      window.localStorage.setItem(wheelZoomStorageKey, speed);
    } catch {
      // The selection stays active in this page when browser storage is unavailable.
    }
  }
  if(target.id==='walk-step'){
    if(target.value===''){selectWalkPosition();graph?.reset();renderDetails({resetScroll:true});}
    else focusWalkStep(Number(target.value));
  }
  if(target.id==='walk-section'&&target.value!=='')focusWalkStep(Number(target.value));
  if(target.id==='walk-lane'){
    selectWalkPosition(null,null,target.value);view.detailTab='list';
    if(view.laneId)graph?.focusLane(view.laneId);else graph?.fit();renderDetails({resetScroll:true});
  }
  if(target.dataset.compare){view[target.dataset.compare]=target.value;await renderComparison();}
});
function presenterTarget(){
  if(!view.follow||view.route!=='walk'||view.compare)return null;
  const batch=state.batches.find(item=>item.id===view.batchId);
  const presenter=batch?.presenter;
  if(!presenter?.materialId||!activeBatchMaterialIds(batch).includes(presenter.materialId))return null;
  const {materialId,nodeRef,relationIndex,actorId,updatedAt}=presenter;
  return {materialId,nodeRef,relationIndex,key:JSON.stringify([batch.id,materialId,nodeRef,relationIndex,actorId,updatedAt])};
}
async function followPresenter(){
  const target=presenterTarget();
  if(!target||target.key===lastFollowedPosition)return;
  if(view.materialId!==target.materialId){
    const previousKey=bufferKey();
    view.materialId=target.materialId;view.selectedNode=null;view.selectedRelation=null;view.laneId='';
    archivedOpinionPosition=undefined;parkOpinionBuffer(previousKey);
    view.materialScope=isCurrentMaterial(state,target.materialId)?'current':'history';
    const rendering=render(), generation=renderGeneration;
    await rendering;
    if(generation!==renderGeneration||presenterTarget()?.key!==target.key)return;
  }
  const document=context.walkDocument();
  if(!document||!graph)return;
  lastFollowedPosition=target.key;
  if(target.relationIndex!==undefined){
    const relation=walkElement(document,'relation',target.relationIndex);
    if(relation&&walkRelationPosition(document,relation)===target.relationIndex){
      focusWalkRelation(array(document.flow_relations).indexOf(relation));
      return;
    }
    toast('主持发布的交接位置待核对，请主持人重新发布。');
    return;
  }
  if(target.nodeRef){
    const steps=array(document.behaviors),matches=steps.filter(node=>node.behavior_ref===target.nodeRef);
    if(matches.length===1){focusWalkStep(steps.indexOf(matches[0]));return;}
    toast('主持发布的步骤位置待核对，请主持人重新发布。');
    return;
  }
  selectWalkPosition();
  renderDetails({resetScroll:true});graph.fit();
}
function enterArchive(){
  if(identityUnavailable || dialogOpen())return;
  if(!context.role('pmo')){
    requestedArchive=true;
    notice('固化通过流程由 PMO 办理。请在右上角「本地身份」选择「PMO协调员」。');
    document.querySelector('#identity-select').focus();
    return;
  }
  requestedArchive=false;
  notice('');
  openPmoArchive(context);
}
archiveButton.addEventListener('click',enterArchive);
document.querySelector('#identity-select').addEventListener('change',async event=>{
  const select=event.currentTarget;
  if(identityChanging||mutationPending)return;
  identityChanging=true;select.disabled=true;archiveButton.disabled=true;main.inert=true;main.setAttribute('aria-busy','true');
  document.querySelector('#export-button').disabled=true;
  const preserveWalk=Boolean(session?.currentUser&&select.value&&view.route==='walk'&&!view.compare);
  let next;
  try{
    identityGeneration++;
    next=await request('/api/session',{method:'POST',body:JSON.stringify({userId:select.value})});
    const fresh=next.currentUser?await request('/api/bootstrap'):null;
    if(fresh&&fresh.currentUser?.id!==next.currentUser.id)throw new Error('其他窗口已切换本地身份，请重新选择。');
    applySession(next,{preserveWalk});if(fresh)Object.assign(state,fresh);
    identityUnavailable=false;notice('');
    await render({preserveWalk});
    if(requestedArchive && context.role('pmo'))enterArchive();
    toast(next.currentUser?'已切换本地身份，走查位置及各身份未提交输入已保留。':'已退出当前本地身份，未提交输入仍保留在本页。');
  }catch(error){
    if(next){session=next;identityUnavailable=true;notice(`身份工作区尚未同步，原位置和输入已保留，请重新选择本地身份。${error.message}`,true);}
    else{select.value=session?.currentUser?.id||'';notice(error.message,true);}
  }
  finally{identityChanging=false;select.disabled=false;archiveButton.disabled=identityUnavailable;main.inert=identityUnavailable;main.removeAttribute('aria-busy');document.querySelector('#export-button').disabled=identityUnavailable||!state.currentUser;}
});
document.querySelector('#export-button').addEventListener('click',()=>{window.location.assign('/api/export');});
frontendUpdate?.addEventListener('click',()=>{
  if(draftStatus()||dialogOpen()||mutationPending||identityChanging){toast('请先处理当前填写内容，再切换新版。');return;}
  window.location.assign('/');
});
window.addEventListener('draftstatechange',draftStatus);
window.addEventListener('beforeunload',event=>{if(draftStatus()){event.preventDefault();event.returnValue='';}});
async function start(){
  try{
    session=await request('/api/session');
    latestFrontendVersion=session.frontendVersion??null;
    if(session.network==='lan'){
      document.querySelector('#review-network').textContent='局域网访问';
    }
    const select=document.querySelector('#identity-select');
    select.innerHTML=options(session.users.map(user=>({value:user.id,label:`${reviewIdentityName(user)} · ${user.department||'公共角色'}`})),session.currentUser?.id||'','请选择本地身份');
    if(session.currentUser)await refresh();else Object.assign(state,{users:session.users,currentUser:null});
    await render();
    archiveButton.disabled=false;
    if(requestedArchive)enterArchive();
    setInterval(async()=>{
      if(!state.currentUser||mutationPending||identityChanging||identityUnavailable)return;
      try{
        const previous=state.revision;
        await refresh();
        const inWalk=view.route==='walk'&&!view.compare;
        const newEdit=inWalk&&displayedWalk?.id===view.materialId&&displayedWalk.editId!==context.walkEdits().at(-1)?.id;
        const batch=inWalk&&state.batches.find(item=>item.id===view.batchId);
        const batchVersionChanged=batch&&document.querySelector('.walk-toolbar')?.dataset.activeVersions!==activeBatchMaterialIds(batch).join(',');
        const editing=dialogOpen()||document.activeElement?.matches('#opinion-text, [data-opinion-entry]');
        if(newEdit&&!editing)await render();
        else if(batchVersionChanged&&!editing)await render({preserveWalk:true});
        if(inWalk&&previous!==state.revision){
          const coverage=document.querySelector('#walk-coverage');
          if(coverage)coverage.innerHTML=renderWalkCoverage(context);
          syncPresenterControl(context.walkDocument());
        }
        if(inWalk){syncWalkBatchPicker();syncWalkArrangement();syncWalkVote();syncWalkDiscussion();if(!dialogOpen())syncWalkOpinionRemoval();}
        const questionList=inWalk&&main.querySelector('[data-question-list]');
        if(questionList&&questionList.dataset.revision!==String(state.revision))await syncBatchQuestionList();
        if(view.route==='feedback')syncFeedbackTasks();
        if(['intake','joint','opinions','issues','batches','batch-versions','materials','history'].includes(view.route)&&renderedRevision!==state.revision&&!editing&&!document.activeElement?.matches('input, select'))await render();
        const pendingPresenter=presenterTarget();
        const presenterWaiting=pendingPresenter&&pendingPresenter.key!==lastFollowedPosition;
        if(presenterWaiting&&!editing)await followPresenter();
        if(newEdit&&editing)document.querySelector('#sync-status').textContent='有新的走查修订 · 结束当前输入后同步';
        else if(presenterWaiting&&editing)document.querySelector('#sync-status').textContent='主持人已发布新位置 · 结束当前输入后同步';
        else if(previous!==state.revision&&!inWalk&&view.route!=='feedback')document.querySelector('#sync-status').textContent='有最新状态 · 切换视图即可查看';
      }
      catch{document.querySelector('#sync-status').textContent='同步暂不可用 · 输入已保留';}
    },6000);
  }catch(error){main.innerHTML=empty('本地服务暂不可用',error.message);}
}
start();
