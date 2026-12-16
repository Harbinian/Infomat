import {renderIntake} from './intake.js';
import {escape as e,array,short,tag,button as b,empty,heading,options,choices,field,dateTime,statusNames} from './ui.js';
import {classifyHandoffs,describeActor,actorLane,actorDisplayName} from './handoffs.js';
import {inventoryExecutionSummary} from './inventory-actors.js';
import {confirmedHandoffReason,countersignHandoffReasons} from './walkthrough-findings.js';
import {wheelZoomSpeeds} from './graph.js';
import {walkEditFields, walkElementIndex} from './walk-edits.js';
import {batchFreezeBlockers, walkCoverageReadiness} from './review-status.js';
import {renderContextPage,renderMaterialContext} from './review-context.js';
import {scopedMaterials,materialSource,isCurrentMaterial} from './material-scope.js';
import {renderJointReviews,renderWalkArrangement,renderWalkVote,reviewForMaterial} from './joint-review.js';
import {renderEntryEditor, opinionEntryLabel, opinionProposerLabel, hasOpinionHistory, quickOpinionTexts} from './opinion-entry.js';
import {archivedOpinionVersions,isRoutineOpinion,opinionSourceVersion} from './opinion-handling.js';
import {canHandleFeedback,canReadAllLedgerReplies,createFeedbackReplyLookup,listFeedback,opinionFeedbackKey} from './feedback-tasks.js';
import {reviewSections,materialSections,workspaceSection,previousSnapshots,responsibilityLink} from './workspace.js';
import {renderBatchVersions} from './batch-version-ui.js';
import {hasCurrentPlan, removalFor, activeBatchMaterialIds, isBatchReviewMaterial, pendingBatchVersions, walkBatchChoices} from './batch-versions.js';
import {stepQuestionResponses} from './step-questions.js';
import {planProcessNames,planReviewTopic,renderPlanDepartments} from './plan-departments.js';

const materialOptions = c => c.state.materials.map(item=>({value:item.id,label:`${item.sourceDepartment||'待认领'} · ${short(item.name,52)} · ${materialSource(item).split(/[\\/]/).slice(-3).join('/')}`}));
const jsonMatrixLink = (material, pointer) => responsibilityLink({ material, pointer });
const auditLabels={'walk.questions.register':'登记步骤核对事项','walk.question.respond':'记录办理部门答复','review.scope_retain_only':'调整联合评审对象范围','walk.create':'新增走查元素','walk.remove':'移除走查元素','walk.edit':'保存走查修订','material.confirm':'确认材料版本','material.link_version':'关联后续版本','batch.create':'创建评审批次','batch.update':'调整批次计划','batch.freeze':'冻结批次','batch.version.submit':'提交批次新版','batch.version.select':'切换批次评审版','batch.feedback':'记录部门反馈','batch.coverage':'更新走查覆盖','batch.present':'更新投屏位置','opinion.save':'保存或提交意见','opinion.delete':'删除意见','opinion.restore':'恢复意见','opinion.handle':'标记意见已处理','feedback.comment':'添加 PMO 评论','issue.create':'形成评审问题','issue.assign':'分派跟进与复核','issue.respond':'提交跟进及证据','issue.review':'记录复核决定','issue.authority':'记录有权主体依据','issue.reopen':'重新打开问题','observation.save':'保存系统性观察','materials.import':'导入材料','import':'导入材料'};
function sections(c,title,items){
  return `<div class="workspace-sections ui-toolbar" role="group" aria-label="${title}">
    ${items.map(([id,label])=>`<button type="button" data-route="${id}" class="ui-button" aria-pressed="${id===c.view.route}">${label}</button>`).join('')}
  </div>`;
}
export function renderPage(c){
  const route=c.view.route;
  if(route==='intake')return renderIntake(c);
  const section=workspaceSection(route);
  if(section==='overview'){
    const content=route==='feedback'?feedbackPage(c):route==='opinions'?myOpinions(c):
      overview(c)+departmentCoverage({...c,state:{...c.state,materials:scopedMaterials(c.state)}});
    return sections(c,'评审首页',reviewSections)+content;
  }
  if(section==='materials')return sections(c,'材料与版本',materialSections)+materials(c);
  return ({joint:renderJointReviews,batches:batches,'batch-versions':renderBatchVersions,walk:walk,lineage:renderContextPage,issues:issues,observations:observations}[route]||overview)(c);
}
function departmentCoverage(c){
  const names=[...c.state.departments];
  if(c.state.materials.some(m=>!names.includes(m.sourceDepartment)))names.push('');
  return `<section class="panel section-spacer" aria-label="提交部门材料覆盖"><header class="panel-header"><h2>逐部门核对材料覆盖</h2><span class="subtle-text">按本轮共享目录材料统计</span></header><div class="table-wrap"><table class="data-table"><thead><tr><th>提交目录</th><th>候选材料</th><th>已确认版本</th></tr></thead><tbody>${names.map(name=>{const items=c.state.materials.filter(m=>name?m.sourceDepartment===name:!c.state.departments.includes(m.sourceDepartment));return `<tr><td>${e(name||'来源待明确')}</td><td>${items.length}</td><td>${items.filter(m=>m.status==='confirmed').length}</td></tr>`;}).join('')}</tbody></table></div></section>`;
}

function materialProvenance(material,c){
  return `<details class="disclosure"><summary>查看材料来源与版本说明</summary><dl class="record-detail">${material.currentSource?field('本轮共享目录位置',material.currentSource.sourcePath):''}${field(material.batchVersion?'提交文件':'导入时来源路径',material.batchVersion?.fileName||material.sourcePath)}${field('版本确认理由',material.confirmationNote||'尚未确认')}${material.predecessorId?field('关联前序材料',c.materialName(material.predecessorId))+field('变化与续评说明',material.changeNote):field('版本关联','尚未指定前序快照')}</dl>${array(material.impactedIssueIds).length?`<p>需核对影响的问题：${array(material.impactedIssueIds).map(id=>e(c.state.issues.find(issue=>issue.id===id)?.title||'待定位问题')).join('；')}</p>`:''}</details>`;
}
function renderOpinionPosition(opinion){
  if(!opinion?.nodeRef&&!opinion?.relationRef)return '<span>整份流程</span>';
  return `<span class="text-preserve" data-opinion-position="${e(opinion.id)}">正在读取位置…</span>`;
}
function feedbackReply(c,reply,title){
  if(!reply)return '';
  return `<div class="feedback-reply"><h3>${e(title)}</h3><p class="text-preserve">${e(reply.text)}</p>
    <div class="subtle-text">${e(reply.ownerDepartment)} · 回复人：${e(c.userName(reply.actorId))} · 回复时间：${dateTime(reply.at)}</div></div>`;
}
function feedbackCard(c,entry,ownerView,allowComment=false){
  const {reply,opinion}=entry;
  const proposer=opinion?opinionProposerLabel(opinion):entry.proposerDepartment;
  const type=opinion?.attribution?.mode==='pmo_recorded'?'PMO代录':opinion?'走查意见':'批次反馈';
  return `<article class="panel feedback-card">
    <div class="feedback-meta">
      <span>${type}${entry.batchTitle?` · ${e(entry.batchTitle)}`:''} · ${dateTime(entry.at)}${ownerView?'':` · 归口部门 ${e(entry.ownerDepartment||'待明确')}`}${opinion?.removal?.deleted?' · 意见已删除':''}</span>
      ${reply?tag('reviewed','已处理'):entry.requiresReply?tag('pending','待处理'):tag('','无需回复')}
    </div>
    <dl class="feedback-context">
      <div>${field('提出方',proposer||'未记录')}</div>
      <div>${field('反馈流程',c.materialName(entry.materialId))}</div>
      <div><dt>节点位置</dt><dd>${renderOpinionPosition(opinion)}</dd></div>
    </dl>
    <div class="feedback-body"><h3>反馈内容</h3><p class="text-preserve">${e(entry.text)}</p></div>
    ${feedbackReply(c,reply,'处理回复')}
    ${!opinion&&reply?commentThread(c,c.state.audit.filter(item=>item.operation==='feedback.comment'&&item.detail.replyId===reply.id)):''}
    <div class="button-row">
      ${allowComment&&reply?b('添加 PMO 评论','comment-feedback',reply.id,{small:true}):''}
      ${ownerView&&!reply&&entry.requiresReply?b('回复反馈','reply-feedback',entry.key,{small:true,primary:true}):''}
      ${opinion?b('定位意见来源','open-opinion-source',opinion.id,{small:true}):b('查看来源流程','open-batch-feedback-source',entry.key,{small:true})}
      ${ownerView&&entry.batchId?b('批次版本','open-batch-versions',entry.batchId,{small:true}):''}
    </div>
  </article>`;
}

function versionTaskCard(c,material,batch){
  const version=material.batchVersion;
  return `<article class="panel feedback-card version-task-card">
    <header class="feedback-meta"><h2>${e(material.name)} · 第 ${e(version.number)} 版</h2>${b('对照前版 JSON','open-version-task',material.id,{small:true,primary:true})}</header>
    <dl class="feedback-context">
      <div>${field('评审批次',batch.title)}</div><div>${field('提交文件',version.fileName)}</div>
      <div>${field('提交人',c.userName(version.submittedBy))}</div><div>${field('提交时间',dateTime(version.submittedAt))}</div>
    </dl>
    <div class="feedback-body"><h3>修订说明</h3><p class="text-preserve">${e(material.changeNote)}</p></div>
  </article>`;
}

export function renderFeedbackTasks(c){
  const entries=listFeedback(c.state,{includeDeletedReplies:true}).sort((a,b)=>(b.at||'').localeCompare(a.at||''));
  const assigned=entries.filter(entry=>canHandleFeedback(c.user,entry.ownerDepartment));
  const pending=assigned.filter(entry=>entry.requiresReply&&!entry.reply&&!removalFor(c.state,entry.materialId));
  const handled=assigned.filter(entry=>entry.reply).sort((a,b)=>b.reply.at.localeCompare(a.reply.at));
  const mine=entries.filter(entry=>!removalFor(c.state,entry.materialId)&&entry.proposerDepartment&&entry.proposerDepartment===c.user.department);
  const queues=[
    ...(c.role('pmo')?[['versions','待确认换版申请',pendingBatchVersions(c.state),'暂无待确认的换版申请']]:[]),
    ...(c.role('representative')?[['pending','待处理',pending,'暂无待处理反馈'],['handled','已处理',handled,'暂无已处理反馈']]:[]),
    ['submitted','我提出的反馈',mine,'本部门暂无已提交反馈']
  ];
  const [active,label,items,emptyMessage]=queues.find(([id])=>id===c.view.feedbackQueue)||queues[0];
  const batches=new Map(c.state.batches.map(batch=>[batch.id,batch]));
  const cards=items.map(entry=>active==='versions'?versionTaskCard(c,entry,batches.get(entry.batchVersion.batchId)):feedbackCard(c,entry,active!=='submitted'));
  return `<div class="feedback-queues" role="group" aria-label="待办范围">${queues.map(([id,title,rows])=>
    `<button type="button" class="button" data-action="feedback-queue" data-id="${id}" aria-pressed="${id===active}">${title}<span>${rows.length}</span></button>`).join('')}</div>
    <section class="list-cards" aria-label="${label}">${cards.join('')||`<div class="panel">${empty(emptyMessage)}</div>`}</section>`;
}

function feedbackPage(c){
  return `<div class="page-heading"><h1 id="feedback-tasks-title" tabindex="-1">待办事项</h1></div>
    <div id="feedback-panels" data-revision="${c.state.revision}">${renderFeedbackTasks(c)}</div>`;
}

function overview(c){
  const s=c.state,materials=scopedMaterials(s),confirmed=materials.filter(item=>item.status==='confirmed').length;
  return heading('评审总览','打开材料核对流程、职责和交接，必要时记录意见。',b('开始走查','browse-flow','',{primary:true}))+`<div class="overview-grid"><section class="panel"><header class="panel-header"><h2>按业务主题进入</h2><span class="subtle-text">${materials.length} 份第19周待联合评审材料</span></header><div class="panel-body"><div class="theme-tiles">${s.themes.map(theme=>{
    const items=materials.filter(item=>item.themeId===theme.id),done=items.filter(item=>item.status==='confirmed').length;
    const sources=[...new Set(items.map(item=>item.sourceDepartment).filter(Boolean))];
    return `<button class="theme-tile" data-action="theme-materials" data-id="${e(theme.id)}"><span class="theme-tile-heading"><span class="theme-code">${e(theme.id)}</span><strong>${e(theme.name)}</strong><span>↗</span></span><span class="theme-tile-count"><b>${items.length}</b> 份材料 <span>${items.length-done} 份待确认</span></span><span class="theme-sources">材料来自：${e(sources.slice(0,2).join('、')||'尚无材料')}${sources.length>2?` 等${sources.length}个目录`:''}</span></button>`;
  }).join('')}</div></div></section><aside class="list-cards"><section class="panel"><header class="panel-header"><h2>本轮材料</h2></header><div class="panel-body coverage-key"><strong>${confirmed}<span> / ${materials.length}</span></strong><p>份材料版本已确认</p><div class="progress"><span style="width:${materials.length?confirmed/materials.length*100:0}%"></span></div></div></section><section class="panel"><header class="panel-header"><h2>最近活动</h2></header><div class="panel-body activity-list">${s.audit.slice(-3).reverse().map(item=>`<div class="activity">${e(auditLabels[item.operation||item.type]||'评审记录更新')}<small>${e(c.userName(item.actorId||item.userId))} · ${dateTime(item.time||item.at||item.createdAt||item.timestamp)}</small></div>`).join('')||'<span class="subtle-text">尚无操作记录</span>'}</div></section></aside></div>`;
}
function removalSummary(c,material) {
  const removal=removalFor(c.state,material.id);
  if(!removal)return '';
  const target=c.state.batches.find(batch=>batch.id===removal.targetBatchId);
  return `<p>已并入 ${e(target?.title)} · 《${e(c.materialName(removal.targetMaterialId))}》第 ${e(removal.targetVersion)} 版</p>
    <small>${e(c.userName(removal.actorId))} · ${dateTime(removal.at)}</small>
    ${b('查阅原批次版本','open-batch-versions',removal.batchId,{small:true})}`;
}
function versionTrail(c,item,byId){
  if(!item.predecessorId)return '';
  const {snapshots,incomplete}=previousSnapshots(item,byId);
  const rows=snapshots.map((snapshot,index)=>{
    const batch=snapshot.batchVersion;
    const change=index===0?item.changeNote:snapshots[index-1].changeNote;
    const scope=batch?'批次版本':isCurrentMaterial(c.state,snapshot.id)?'本轮材料':'历史快照';
    const action=batch?b('查阅批次版本','open-batch-versions',batch.batchId,{small:true}):
      b('查看快照','open-material',snapshot.id,{small:true});
    return `<div class="history-item">
      ${change?`<p class="text-preserve">修订说明 · ${e(change)}</p>`:''}
      <strong>前版 · ${e(snapshot.name)}</strong> ${tag('',scope)}
      <span class="file-path">${e(materialSource(snapshot))}</span>
      ${action}
    </div>`;
  }).join('');
  return `<details class="disclosure version-trail">
    <summary>版本链 · 前序快照（${snapshots.length}）</summary>
    ${rows}${incomplete?'<p class="ui-error">前序关联缺失或重复，后续版本待核对。</p>':''}
  </details>`;
}
function materials(c){
  const page=c.view.route==='history'?'history':'materials',f=c.filters[page];
  const available=scopedMaterials(c.state,page==='history'?'history':'current');
  const byId=new Map(c.state.materials.map(material=>[material.id,material]));
  const departments=[...new Set(available.map(item=>item.sourceDepartment).filter(Boolean))];
  const rows=available.filter(item=>(!f.query||`${item.name} ${materialSource(item)} ${item.sourcePath}`.toLowerCase().includes(f.query.toLowerCase()))&&(!f.theme||(f.theme==='unassigned'?!item.themeId:item.themeId===f.theme))&&(!f.department||item.sourceDepartment===f.department)&&(!f.status||item.status===f.status));
  return heading(page==='history'?'历史快照':'材料与版本',page==='history'?'可查阅历史快照、已移除流程的原始材料和合并去向。':'按本轮范围查阅材料。展开版本链可逐份核对已关联的前序快照。',page==='materials'&&c.role('pmo')&&!c.state.reviewRound?.retainOnly?b('导入 JSON 材料','import','',{primary:true}):'')+`<div class="toolbar ui-toolbar"><input type="search" placeholder="搜索流程名称或来源路径" value="${e(f.query)}" data-filter="${page}.query" aria-label="搜索材料"><select data-filter="${page}.theme" aria-label="筛选主题">${options([...choices(c.state.themes),{value:'unassigned',label:'待分组'}],f.theme,'全部主题')}</select><select data-filter="${page}.department" aria-label="筛选提交部门">${options(departments.map(value=>({value,label:value})),f.department,'全部提交目录')}</select><select data-filter="${page}.status" aria-label="筛选材料状态">${options([{value:'pending',label:'待代表确认'},{value:'confirmed',label:'已确认版本'}],f.status,'全部确认状态')}</select><span class="spacer"></span><span class="subtle-text" data-filter-region="count">${rows.length} 份材料快照</span></div><section class="panel" data-filter-region="results"><div class="table-wrap"><table class="data-table ui-list"><thead><tr><th>流程材料 / 来源</th><th>提交目录 / 材料所述归属</th><th>候选主题</th><th>版本状态</th><th>操作</th></tr></thead><tbody>${rows.map(item=>`<tr><td><div class="material-title">${e(item.name)}</div><span class="file-path">${e(materialSource(item))}</span>${removalSummary(c,item)}${array(item.warnings).length?`<span class="tag amber">${item.warnings.length} 项待核对</span>`:''}</td><td>${e(item.sourceDepartment||'待认领')}<br><span class="subtle-text">材料所述：${e(item.declaredDepartment||'未填写')}</span></td><td>${e(c.themeName(item.themeId))}</td><td>${tag(item.status)}${versionTrail(c,item,byId)}</td><td><div class="table-actions">${b('查看','open-material',item.id,{small:true})}${!removalFor(c.state,item.id)&&c.role('representative')&&(!item.sourceDepartment||item.sourceDepartment===c.user.department)?b('确认版本','confirm-material',item.id,{small:true}):''}${!removalFor(c.state,item.id)&&c.role('pmo')?b('关联版本','link-version',item.id,{small:true}):''}</div></td></tr>`).join('')}</tbody></table></div>${rows.length?'':empty('没有符合条件的材料','调整筛选，或由 PMO 导入本地 JSON 材料。')}<div class="table-footnote">确认版本须由提交部门代表明确操作。文件名、修改日期和“最新”字样不自动赋予有效性。</div></section>`;
}
function batches(c){
  const names=planProcessNames(c.state,c.documents);
  const explorer = renderPlanDepartments(c.state,c.view.planDepartment,names);
  const materialById = new Map(c.state.materials.map(item=>[item.id,item]));
  const actions = c.role('pmo') ? (c.archiveEnabled?b('查阅固化回执','archive-lookup'):'')+b('新建批次','create-batch','',{primary:true}) : '';
  return heading('批次计划','按计划顺序核对各部门的流程和参与范围。',actions)+explorer+
    (explorer?'<h2 class="plan-management-title">批次办理与模板</h2>':'')+`<div class="list-cards">${c.state.batches.filter(hasCurrentPlan).map(batch=>{
    const assigned=activeBatchMaterialIds(batch);
    const topic = planReviewTopic(batch.priorityPlan,materialById.get(batch.priorityPlan?.departmentScope?.materialId));
    const count=assigned.filter(id=>batch.coverage?.[id]?.status==='reviewed').length;
    const candidates=scopedMaterials(c.state).filter(item=>item.themeId===batch.themeId).length;
    const entry=assigned.length?b('进入走查','open-batch',batch.id,{small:true,primary:true})+b('版本管理','open-batch-versions',batch.id,{small:true})
      :candidates?b('浏览主题候选','browse-theme',batch.themeId,{small:true,primary:true})
        :b('浏览材料库','browse-all-materials','',{small:true});
    const canPlan=c.role('pmo')&&batch.status==='planned';
    const blockers=canPlan?batchFreezeBlockers(batch,c.state):[];
    const planning=canPlan
      ?b(assigned.length?'编辑计划':'选入材料','edit-batch',batch.id,{small:true})+b('冻结批次','freeze-batch',batch.id,{small:true,disabled:blockers.length>0}):'';
    const readiness=assigned.length&&blockers.length?`<div class="batch-blockers"><strong>冻结前需核对的材料</strong><ul>${blockers.map(item=>`<li>${e(item)}</li>`).join('')}</ul></div>`:'';
    return `<article class="batch-card"><div class="batch-top"><div><h3>${assigned.length===1?e(names.get(assigned[0])||'流程名称待核对'):e(batch.title)}</h3>${assigned.length===1?`<div class="subtle-text">批次名称　${e(batch.title)}</div>`:''}<span class="subtle-text">${e(c.themeName(batch.themeId))}</span>${topic?`<p class="batch-review-topic"><strong>主议题</strong>${e(topic)}</p>`: ''}</div><div class="button-row">${tag(batch.status)}${entry}${planning}</div></div><div class="batch-meta">${batch.leadId?`<span>主讲 / 主持：${e(c.userName(batch.leadId))}</span>`:''}${batch.recorderId?`<span>记录员：${e(c.userName(batch.recorderId))}</span>`:''}${array(batch.memberIds).length?`<span>参与者 ${batch.memberIds.length} 人</span>`:''}<span>批次材料 ${assigned.length} 份</span><span>已走查 ${count} 份</span></div>${array(batch.requiredDepartments).length?`<div class="batch-materials">${batch.requiredDepartments.map(dept=>`<span class="tag blue">${e(dept)}</span>`).join('')}</div>`:''}${assigned.length===1?'':`<div class="subtle-text">${assigned.map(id=>e(names.get(id)||'流程名称待核对')).join('；')||`本批次待选材 · 本主题有 ${candidates} 份候选材料` }</div>`}${readiness}</article>`;
  }).join('')||empty('尚无评审批次')}</div>`;
}
function walk(c){
  const s=c.state,v=c.view;
  const batch=s.batches.find(item=>item.id===v.batchId);
  const theme=v.walkThemeId?s.themes.find(item=>item.id===v.walkThemeId):null;
  const browsing=scopedMaterials(s,v.materialScope);
  const activeIds=batch?activeBatchMaterialIds(batch):[];
  const requested=s.materials.find(item=>item.id===v.materialId);
  const archival=batch&&isBatchReviewMaterial(batch,requested)&&!activeIds.includes(v.materialId);
  const available=batch?[...activeIds,...(archival?[v.materialId]:[])].map(id=>s.materials.find(item=>item.id===id)).filter(Boolean)
    :theme?browsing.filter(item=>item.themeId===theme.id):browsing;
  const browseAll=b(v.materialScope==='history'?'全部历史快照':'本轮全部材料','browse-all-materials','',{small:true});
  if(!v.materialId){v.materialId=available[0]?.id||'';if(v.materialId)v.materialScope=isCurrentMaterial(s,v.materialId)?'current':'history';}
  const material=available.find(item=>item.id===v.materialId);
  if(!material){
    const recovery=b('返回批次计划','go-batches')+(batch?b('浏览主题候选','browse-theme',batch.themeId):browseAll);
    const message=batch?'批次材料清单已变化，可返回批次计划或独立浏览主题候选。'
      :theme?'当前主题没有可浏览的候选材料。':'可从「材料与版本」导入或选择走查材料。';
    return heading('流程走查',message,recovery)+empty('当前没有可显示的走查材料');
  }
  const f=c.filters.walk;
  const departments=[...new Set(available.map(item=>item.sourceDepartment||'待认领'))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
  const words=f.query.trim().toLocaleLowerCase('zh-CN').split(/\s+/).filter(Boolean);
  const matches=available.filter(item=>(!f.department||(item.sourceDepartment||'待认领')===f.department)&&words.every(word=>`${item.name} ${materialSource(item)} ${item.sourcePath} ${item.sourceDepartment||''}`.toLocaleLowerCase('zh-CN').includes(word)));
  const materialChoices=materialOptions({...c,state:{...s,materials:matches}});
  const includesCurrent=matches.some(item=>item.id===material.id);
  const materialPrompt=matches.length?(includesCurrent?null:'请选择匹配流程 · 当前流程仍保持打开'):'没有匹配的流程 · 请调整筛选';
  const picker=`<div class="walk-material-picker" aria-label="筛选走查材料"><label>提交部门<select data-filter="walk.department" aria-label="筛选走查提交部门">${options(departments.map(value=>({value,label:value})),f.department,'全部提交部门')}</select></label><label>搜索流程<input type="search" data-filter="walk.query" aria-label="搜索走查流程" placeholder="流程名称、来源文件或路径" value="${e(f.query)}"></label><label>走查材料<select id="walk-material" aria-label="当前走查材料" aria-describedby="walk-material-count" data-filter-region="walk-material-options">${materialPrompt===null?'':`<option value="" selected>${e(materialPrompt)}</option>`}${options(materialChoices,material.id,null)}</select></label>${b('清除筛选','clear-walk-filters','',{small:true})}<div class="walk-picker-summary"><span id="walk-material-count" class="walk-material-count" data-filter-region="walk-material-count" role="status">匹配 ${matches.length} / ${available.length} 份${includesCurrent?'':' · 当前流程不在筛选结果中，仍保持打开'}</span>${batch?'<span id="walk-batch-help">按当前批次的材料范围浏览。</span>':''}</div></div>`;
  const edits=c.walkEdits(material.id);
  const detailTabs=[['node','步骤 / 关系'],['questions','待核对事项'],['data','数据与表单'],['lineage','数据血缘'],['list','步骤列表'],['handoffs','交接清单']];
  if(reviewForMaterial(c,material.id))detailTabs.push(['vote','表决']);
  else if(v.detailTab==='vote')v.detailTab='node';
  const batchChoices=walkBatchChoices(s.batches);
  const batchPicker=`<label class="walk-batch-field" ${batchChoices.length?'':'hidden'}>评审批次<select id="walk-batch" aria-label="当前评审批次">${options(batchChoices,v.batchId,'独立浏览')}</select></label>`;
  const presenterControls=batch?`<label class="checkbox-label"><input type="checkbox" id="follow-presenter" ${v.follow?'checked':''}>跟随主持投屏</label>${b('发布投屏位置','present','',{small:true,disabled:true})}`:'';
  const coverageNames={pending:'待走查',needs_followup:'待续议',reviewed:'已完成走查'};
  const batchSummary=batch?`<span><strong>批次</strong>${e(statusNames[batch.status])}</span><span><strong>本快照走查</strong>${e(coverageNames[batch.coverage?.[material.id]?.status]||coverageNames.pending)}</span>`:'';
  const versionLabel=batch?`${!material.batchVersion && material.predecessorId ? '材料修订版' : `第 ${material.batchVersion?.number||1} 版`} · ${archival?'历史评审版':'当前评审版'}`:statusNames[material.status];
  const roundLabel=s.reviewRound&&!batch?(material.currentSource?'本轮材料 · ':'历史快照 · '):'';
  const versionNotice=removalFor(s,material.id)?`<div class="form-callout">${removalSummary(c,material)}</div>`:archival?`<div class="form-callout">正在查看历史评审版，原意见和走查记录保留。${b('打开当前评审版','open-current-batch-version',material.id,{small:true})}</div>`:'';
  if(v.compare)return heading('并排材料对照','对照目的、边界、步骤和完成标准；此处不合并、不改写材料。',b('返回走查','compare'))+`<div class="comparison">${['Left','Right'].map(side=>`<section class="panel"><div class="panel-header"><select data-compare="compare${side}" aria-label="${side==='Left'?'左':'右'}侧对照材料">${options(materialOptions({...c,state:{...s,materials:s.materials.filter(item=>[v.compareLeft,v.compareRight].includes(item.id)||scopedMaterials(s,v.materialScope).includes(item))}}),v[`compare${side}`],'选择对照材料')}</select></div><div class="panel-body" id="compare-${side.toLowerCase()}">${empty('正在载入材料')}</div></section>`).join('')}</div>`;
  return versionNotice+`<div class="walk-toolbar" data-active-versions="${e(activeIds.join(','))}" aria-label="流程走查工具"><h1>流程走查</h1>${batch?tag(archival?'pending':'reviewed',versionLabel):removalFor(s,material.id)?'<span class="tag">已移入历史</span>':s.reviewRound?.retainOnly?'<span class="tag">第19周待联合评审材料</span>':`<label class="walk-batch-field">材料范围<select id="walk-scope" aria-label="选择走查材料范围">${options([{value:'current',label:'本轮材料 · 第19周'},{value:'history',label:'历史快照'}],v.materialScope,null)}</select></label>`}${batchPicker}<div class="button-row">${presenterControls}${b('并排对照','compare','',{small:true})}${theme?browseAll:''}</div></div>${picker}<div class="walk-layout"><section class="panel graph-panel"><header class="panel-header"><div><h3>${e(material.name)}</h3><span class="subtle-text">${roundLabel}${e(material.sourceDepartment||'待认领')} · ${e(c.themeName(material.themeId))} · ${e(versionLabel)}${edits.length?` · 共享走查修订 ${edits.length} 次`:''}</span></div><div class="graph-actions">${c.role('participant')&&c.canEditWalk()?b('新增步骤','create-walk-step','',{small:true,primary:true})+b('新增连线','create-walk-relation','',{small:true,disabled:true}):''}${b('−','graph-out','',{small:true})}${b('+','graph-in','',{small:true})}${b('定位入口','graph-entry','',{small:true,teal:true,disabled:true})}${b('清晰阅读','graph-readable','',{small:true})}${b('全图','graph-fit','',{small:true})}${b(v.projection?'退出投屏':'会议投屏','projection','',{small:true,teal:true})}</div></header><div class="graph-navigator"><label>定位步骤<select id="walk-step" aria-label="定位流程步骤"><option value="">正在载入步骤</option></select></label><label class="section-select-label" hidden title="按画布从左到右定位一段的首个步骤">图面分段<select id="walk-section" aria-label="定位图面分段"></select></label><label class="lane-select-label">查看部门<select id="walk-lane" aria-label="定位部门泳道"><option value="">全部部门泳道</option></select></label><label class="wheel-speed-label">滚轮缩放<select id="walk-wheel-speed" aria-label="滚轮缩放速度">${options(wheelZoomSpeeds,v.wheelZoomSpeed,null)}</select></label><div class="handoff-toolbar"><label class="checkbox-label"><input type="checkbox" id="handoff-focus" ${v.handoffFocus?'checked':''}>突出跨部门交接</label><span id="handoff-count"></span><span class="line-legend"><i class="outgoing"></i>引出 <i class="incoming"></i>引入 <i class="cross"></i>跨部门 <i class="pending"></i>待核对</span></div></div><div id="graph" class="graph-container" aria-label="可缩放部门泳道流程图"></div><div id="graph-position" class="graph-position" role="status"></div><div id="graph-warning" class="graph-warning" hidden></div><div class="graph-caption">按部门泳道查看分工，归属不明的步骤列入“待核对”；箭头指向接收步骤，连线交会处的留白表示线路跨过。点击连线查看两端职责并记录意见。</div>${materialProvenance(material,c)}${batch?b('批次版本','open-batch-versions',batch.id,{small:true}):''}${edits.length?`<details class="disclosure walk-history"><summary>共享走查修订（${edits.length} 次）</summary><div id="walk-revision-history"></div></details>`:""}<div class="scope-summary"><span><strong>版本</strong>${e(versionLabel)}</span>${batchSummary}</div></section><aside class="panel details-panel"><section id="walk-arrangement" class="walk-arrangement" aria-label="联合评审安排" data-revision="${s.revision}">${renderWalkArrangement(c)}</section><section id="walk-coverage" class="walk-coverage" aria-label="当前材料走查状态">${renderWalkCoverage(c)}</section><div class="detail-tabs">${detailTabs.map(([key,label])=>`<button class="detail-tab ${v.detailTab===key?'active':''}" data-detail-tab="${key}" aria-pressed="${v.detailTab===key}">${label}</button>`).join('')}</div><div id="walk-detail" class="detail-content" role="region" aria-label="走查详情" tabindex="-1">${empty('选择节点查看详情')}</div><section class="opinion-editor">${renderWalkOpinionEditor(c)}</section></aside></div><section id="walk-discussion" class="panel section-spacer" data-revision="${s.revision}">${renderWalkDiscussion(c)}</section>`;
}
export function renderWalkOpinionEditor(c){
  const buffer=c.opinionBuffer();
  if(removalFor(c.state,c.view.materialId)&&!buffer.text?.trim())return '<p>已移入历史，可在下方查看原意见和回复。</p>';
  const quick=!buffer.parked&&c.role('participant')&&c.canEditWalk()?`<div class="button-row" role="group" aria-label="快捷填写意见">${Object.entries(quickOpinionTexts).map(([id,label])=>b(label,'fill-quick-opinion',id,{small:true,primary:true})).join('')}</div>`:'';
  const title=!buffer.parked&&buffer.opinionId?'更正 / 续写已录入意见':'记录意见';
  const input=`<textarea id="opinion-text" aria-labelledby="opinion-editor-title" aria-describedby="editor-context" ${buffer.parked?'disabled':''} placeholder="记录事实、分歧、影响或需补充的证据；不确定内容请明确说明。">${buffer.parked?'':e(buffer.text)}</textarea>`;
  const editor=buffer.parked
    ? `<div class="button-row"><span class="editor-context">此位置有未提交输入</span>${b('继续填写','resume-opinion-input','',{small:true})}</div>${input}`
    : `${renderEntryEditor(c)}${input}<div id="opinion-conflict">${renderOpinionConflict(c)}</div><div id="opinion-actions" class="button-row" style="margin-top:9px">${renderOpinionActions(c)}</div><div class="editor-context">草稿仅录入人可见；提交后原文及更正历史均保留。</div>`;
  return `<div class="opinion-editor-heading"><h3 id="opinion-editor-title">${title}</h3>${quick}</div><div id="editor-context" class="editor-context"></div>${editor}`;
}
export function renderOpinionActions(c){
  const buffer=c.opinionBuffer(),submitted=c.state.opinions.some(item=>item.id===buffer.opinionId&&item.status==='submitted');
  const blocked=Boolean(buffer.conflict)||(!buffer.opinionId&&!c.canEditWalk());
  return b('保存草稿','save-opinion','',{small:true,disabled:submitted||blocked})+
    b(submitted?'提交更正':'提交意见','submit-opinion','',{primary:true,small:true,disabled:blocked})+
    (buffer.opinionId?b('另写一条','new-opinion','',{small:true,disabled:buffer.dirty,title:'有未保存输入时，请先保存或提交。'}):'');
}
export function renderOpinionConflict(c){
  const {conflict}=c.opinionBuffer();
  if(!conflict)return '';
  if(conflict.removed)return '<div class="opinion-conflict" role="alert"><strong>这条意见已删除</strong><p>当前输入已保留。可在「我的意见」筛选「已删除」，恢复后继续更正。</p></div>';
  return `<div class="opinion-conflict" role="alert"><strong>这条意见已有更新</strong><p>当前输入已保留。核对服务端最新内容及提出方后，可继续编辑并提交。</p>${conflict.text===undefined?'<p>当前无法读取该意见。</p>':`<p>${e(conflict.attribution)}</p><p class="text-preserve">${e(conflict.text)}</p>${b('核对后继续编辑','acknowledge-opinion-conflict','',{small:true})}`}</div>`;
}
export function renderWalkDiscussion(c){
  const v=c.view;
  const removed=removalFor(c.state,v.materialId);
  const opinions=c.state.opinions.filter(item=>!item.removal?.deleted&&item.materialId===v.materialId&&
    (removed||!v.batchId||item.batchId===v.batchId));
  const threadFor=walkOpinionThreads(c);
  const cards=opinions.map(item=>`<article class="opinion-card">
    <div class="meta"><span>${e(opinionEntryLabel(item,c.userName))} · ${dateTime(item.createdAt)}</span>${tag(item.status)}</div>
    <p class="discussion-position"><strong>意见位置</strong>${renderOpinionPosition(item)}</p>
    <p class="text-preserve">${e(item.text)}</p>
    ${item.status==='submitted'?threadFor(item):''}
    <div class="button-row">
      ${b(item.nodeRef?'定位节点':item.relationRef?'定位连线':'查看全图','open-opinion-source',item.id,{small:true})}
      ${!removalFor(c.state,item.materialId)&&item.authorId===c.user.id?b(item.status==='draft'?'继续编辑':'更正意见','edit-opinion',item.id,{small:true})+b('删除意见','delete-opinion',item.id,{small:true,danger:true}):''}
      ${!removed&&c.role('recorder')&&item.status==='submitted'&&!isRoutineOpinion(item)?b('据此形成问题','issue-from-opinion',item.id,{small:true}):''}
      ${hasOpinionHistory(item)?b('查看录入历史','opinion-history',item.id,{small:true}):''}
    </div>
  </article>`).join('');
  return `<header class="panel-header"><h3>当前材料的讨论记录 <span class="count">${opinions.length} 条</span></h3><span class="subtle-text">已提交意见供参与者查看</span></header><div class="panel-body opinion-list">${cards||empty('暂时没有讨论记录','可先保存个人草稿，再决定是否提交。')}</div>`;
}
export function renderWalkCoverage(c){
  const material=c.state.materials.find(item=>item.id===c.view.materialId);
  const batch=c.state.batches.find(item=>item.id===c.view.batchId&&isBatchReviewMaterial(item,material));
  if(!batch)return '';
  const {coverage,required,missing,completionBlocker}=walkCoverageReadiness(batch,c.view.materialId);
  if(!activeBatchMaterialIds(batch).includes(material.id)){
    return `<div class="walk-coverage-title"><strong>历史版走查状态</strong>${tag(coverage.status||'pending',coverage.status==='reviewed'?'已完成走查':coverage.status==='needs_followup'?'待续议':'待走查')}</div>${coverage.note?`<p class="text-preserve">${e(coverage.note)}</p>`:''}`;
  }
  const isLead=[batch.leadId,batch.recorderId].includes(c.user.id);
  const canRespond=batch.status==='frozen'&&array(batch.memberIds).includes(c.user.id)&&c.role('representative');
  const status=coverage.status||'pending';
  const next=completionBlocker||(status==='reviewed'?'本材料已完成走查。':'指定部门反馈齐全，主持人或记录员可填写结论并标记完成。');
  return `<div class="walk-coverage-title"><strong>走查状态</strong>${tag(status,status==='pending'?'待走查':undefined)}</div><p>${e(next)}</p><div class="button-row">${canRespond?b('提交本部门反馈','batch-feedback',batch.id,{small:true}):''}${isLead?b('记录走查覆盖','batch-coverage',batch.id,{small:true,primary:batch.status==='frozen'&&!missing.length&&status!=='reviewed'}):''}</div>
    <details class="walk-coverage-help"><summary>查看完成条件</summary><ol><li>PMO 冻结批次。当前${batch.status==='frozen'?'已冻结':'未冻结'}。</li><li>指定部门对本材料提交反馈。${missing.length?`待反馈：${e(missing.join('、'))}。`:required.length?'已全部反馈。':'当前尚未指定反馈部门。'}</li><li>主持人或本批次记录员填写结论，选择“已完成走查”并保存。</li></ol><p>已登记的问题可继续跟进。</p>${coverage.note?`<p class="text-preserve">走查记录：${e(coverage.note)}</p>`:''}</details>`;
}
function walkEditControls(c,kind,index){
  if(index<0)return '';
  const edits=c.walkEdits().filter(({detail})=>detail.kind===kind&&detail.index===index);
  const target=kind==='step'?'步骤':'连线';
  const actions=c.role('participant')&&c.canEditWalk()?`<div class="button-row">${b(`编辑${target}`,`edit-walk-${kind}`,'',{small:true})}${b(`移除${target}`,`remove-walk-${kind}`,'',{small:true,danger:true})}</div>`:'';
  const history=edits.length?`<details class="disclosure"><summary>修订记录（${edits.length}）</summary>${renderWalkHistory(c,edits)}</details>`:'';
  return `<div class="walk-edit-controls">${actions}${history}</div>`;
}

export function renderWalkHistory(c,edits){
  const document=c.walkDocument();
  return edits.slice().reverse().map(({actorId,time,operation,detail})=>{
    const before=detail.before||{},after=detail.after||{};
    const display=(field,value)=>{
      if(field.endpoint)return array(document?.behaviors).find(node=>node.behavior_ref===value)?.behavior_name||value||'未填写';
      return field.choices?.find(choice=>choice.value===value)?.label||value||'未填写';
    };
    const changes=walkEditFields[detail.kind].filter(({name})=>Object.hasOwn(before,name)||Object.hasOwn(after,name)).map(field=>
      `<div class="text-preserve"><strong>${field.label}</strong><br>修改前：${e(display(field,before[field.name]))}<br>修改后：${e(display(field,after[field.name]))}</div>`).join('');
    return `<div class="history-item"><strong>${e(auditLabels[operation])}</strong> · ${e(c.userName(actorId))} · ${dateTime(time)}<p class="text-preserve">${e(detail.reason)}</p>${changes}</div>`;
  }).join('');
}
function walkFieldTable({name,columns,rows,emptyMessage,form=false,fieldLinks=[]}){
  if(!rows.length)return `<p class="subtle-text">${e(emptyMessage)}</p>`;
  return `<table class="walk-field-table ${form?'form-fields':''}" aria-label="${e(name)}"><thead><tr>${columns.map(column=>`<th scope="col">${column}</th>`).join('')}</tr></thead><tbody>${rows.map(([name,...values],index)=>`<tr><th scope="row">${fieldLinks[index]?`<a href="${e(fieldLinks[index])}" target="_blank" rel="noopener" title="在数据矩阵中评审此项">${e(name)} ↗</a>`:e(name)}</th>${values.map(value=>`<td>${e(value)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
function walkDataObject(item,expanded,materialId,objectIndex){
  const name=item.data_name||'未命名对象',fields=array(item.fields).filter(Boolean);
  const rows=fields.map(value=>[value.field_name||'未命名字段',value.field_type||'未填写',value.definition||value.description||value.field_description||'定义待补充']);
  const fieldLinks=fields.map(value=>jsonMatrixLink(materialId,`/data_objects/${objectIndex}/fields/${array(item.fields).indexOf(value)}`));
  return `<details class="walk-data-record" ${expanded?'open':''}><summary>${e(name)} <span class="count">${fields.length} 个字段</span></summary><div class="walk-data-record-body">${item.description?`<p>${e(item.description)}</p>`:''}${walkFieldTable({name:`${name}字段`,columns:['字段名称','类型','定义 / 说明'],rows,fieldLinks,emptyMessage:'材料未列出字段。'})}</div></details>`;
}
function walkForm(item,expanded,materialId,formIndex){
  const name=item.form_name||'未命名表单',areas=array(item.areas).filter(Boolean);
  const designState=({current_state:'现状材料',proposed_design:'拟议设计',to_be:'拟议设计'})[item.form_design_state]||'现状或设计属性待核对';
  const sections=areas.map(area=>{
    const title=area.area_title||area.area_name||'未命名表单区域';
    const rows=array(area.items).filter(Boolean).map(value=>[value.item_name||'未命名字段',value.item_type||'未填写',value.required===true?'必填':value.required===false?'非必填':'待核对',value.instructions||'未填写']);
    const fieldLinks=array(area.items).filter(Boolean).map(value=>jsonMatrixLink(materialId,`/forms/${formIndex}/areas/${array(item.areas).indexOf(area)}/items/${array(area.items).indexOf(value)}`));
    return `<section class="walk-form-area"><h4>${e(title)}</h4>${walkFieldTable({name:`${name} · ${title}`,columns:['字段名称','类型','必填','填写说明'],rows,fieldLinks,emptyMessage:'材料未列出区域字段。',form:true})}</section>`;
  });
  return `<details class="walk-data-record" ${expanded?'open':''}><summary>${e(name)} <span class="count">${areas.length} 个区域</span></summary><div class="walk-data-record-body"><p class="subtle-text">表单编号：${e(item.form_no||'未填写')} · ${e(designState)}</p>${sections.join('')||'<p class="subtle-text">材料未列出表单区域。</p>'}</div></details>`;
}
function renderDataAndForms(c,document){
  const node=c.view.selectedNode,nodeRef=node?.behavior_ref;
  const linked=item=>!nodeRef||array(item.behavior_links).some(link=>link?.behavior_ref===nodeRef);
  const data=array(document.data_objects).filter(Boolean),forms=array(document.forms).filter(Boolean);
  const renderObject=(item,expanded)=>walkDataObject(item,expanded,c.view.materialId,array(document.data_objects).indexOf(item));
  const renderForm=(item,expanded)=>walkForm(item,expanded,c.view.materialId,array(document.forms).indexOf(item));
  const primaryData=data.filter(linked),primaryForms=forms.filter(linked);
  const otherData=data.filter(item=>!linked(item)),otherForms=forms.filter(item=>!linked(item));
  const section=(key,title,items,render,emptyMessage)=>`<section class="walk-data-section"><h3 id="walk-${key}" tabindex="-1">${title} <span class="count">${items.length}</span></h3>${items.map((item,index)=>render(item,index===0)).join('')||`<p class="subtle-text">${emptyMessage}</p>`}</section>`;
  const dataEmpty=nodeRef?'材料未列出与当前步骤关联的数据对象。':'材料未列出数据对象。';
  const formsEmpty=nodeRef?'材料未列出与当前步骤关联的表单。':'材料未列出表单。';
  const other=otherData.length+otherForms.length;
  return `<div class="walk-data-navigation"><span>${nodeRef?`当前步骤：${e(node.behavior_name||'未命名步骤')}`:'整份流程'}</span><div class="button-row" aria-label="定位表格分组"><button type="button" class="button small" data-walk-data-section="data-objects">数据对象 ${primaryData.length}</button><button type="button" class="button small" data-walk-data-section="forms">表单 ${primaryForms.length}</button></div></div><p class="subtle-text">点击字段或表单项名称，可在数据矩阵中逐项评审；原始快照与共享走查修订分别保留。</p>${section('data-objects','数据对象',primaryData,renderObject,dataEmpty)}${section('forms','表单',primaryForms,renderForm,formsEmpty)}${other?`<details class="walk-data-record other-walk-data"><summary>查看其余数据与表单（${other}）</summary><div class="walk-data-record-body">${otherData.map(item=>renderObject(item,false)).join('')}${otherForms.map(item=>renderForm(item,false)).join('')}</div></details>`:''}`;
}
function stepQuestionPanel(c, document, node, compact=false){
  const index=walkElementIndex(document,'step',node);
  const questions=(c.state.stepReviewQuestions||[]).filter(item=>item.materialId===c.view.materialId &&
    (!c.view.batchId||item.batchId===c.view.batchId) && item.index===index && item.elementRef===node.behavior_ref);
  if(!questions.length)return '';
  return questions.map(question=>{
    const {answers,departments}=stepQuestionResponses(question,array(c.state.audit));
    const status=departments.length?departments.map(d=>`${d.name} · ${d.label}`).join(' / '):'待办理部门核对';
    if(compact)return `<p class="subtle-text">${e(status)}</p>`;
    const canAnswer=c.state.batches.some(batch=>batch.id===question.batchId&&activeBatchMaterialIds(batch).includes(question.materialId)) &&
      (c.role('representative')||c.role('pmo')||c.role('recorder'));
    return `<section class="step-review-question" data-step-question="${e(question.id)}" tabindex="-1"><h3>步骤核对事项</h3><p><strong>${e(question.prompt)}</strong></p><p>${e(status)}</p>${answers.length?`<details class="disclosure"><summary>查看部门答复（${answers.length}）</summary>${answers.map(({detail:d,time,actorId})=>`<p><strong>${e(d.department)} · ${e(d.speaker)}</strong> · ${d.outcome==='confirmed'?'本部门已确认':'仍待核对'}<br>${e(d.response)}<br><small>${e(dateTime(time))} · ${d.entryMode==='self'?'部门身份登记':'会议代录'} · ${e(c.userName(actorId))}</small></p>`).join('')}</details>`:''}${canAnswer?b(c.role('representative')?'记录本部门核对结果':'代录现场部门答复','respond-step-question',question.id,{small:true}):''}${c.view.returnQuestionId===question.id?b('返回待核对事项','back-to-question-list','',{small:true}):''}</section>`;
  }).join('');
}

export function renderWalkDetails(c,document){
  if(c.view.detailTab==='questions')return '<section aria-label="当前批次待核对事项" data-question-list>正在载入批次事项…</section>';
  if(!document)return empty('正在载入材料');
  if(c.view.detailTab==='vote')return renderWalkVote(c,document);
  if(c.view.detailTab==='lineage')return renderMaterialContext(c);
  const handoffs=classifyHandoffs(document,c.state.departments,c.state.organizationCatalog?.roles_by_department);
  if(c.view.detailTab==='handoffs'){
    const cross=handoffs.filter(item=>item.kind==='cross'),pending=handoffs.filter(item=>item.kind==='pending'),internal=handoffs.filter(item=>item.kind==='internal'),scoped=handoffs.filter(item=>item.kind==='scope'),control=handoffs.filter(item=>item.kind==='control');
    const cards=items=>items.map(item=>`<button class="handoff-card ${item.kind}" data-relation-index="${item.index}"><strong>${e(item.label)}</strong><span>${e(item.source?.node.behavior_name||'起点待核对')} → ${e(item.target?.node.behavior_name||'终点待核对')}</span>${item.relation.condition?`<small>${e(item.relation.condition)}</small>`:''}</button>`).join('');
    return `<div class="handoff-intro">按当前走查内容中的办理角色与分配规则提示交接。全公司适用按事项确定具体办理部门；缺少办理角色或规则的步骤保留待核对，不按目录归属推定。</div><h3>跨部门交接 <span class="count">${cross.length}</span></h3>${cards(cross)||'<p class="subtle-text">当前材料尚无两端均明确到固定部门的交接。</p>'}<details class="disclosure" ${scoped.length?'open':''}><summary>按事项衔接（${scoped.length}）</summary>${cards(scoped)}</details><details class="disclosure" ${!cross.length&&!scoped.length?'open':''}><summary>交接部门待核对（${pending.length}）</summary>${cards(pending)}</details><details class="disclosure"><summary>流程控制衔接（${control.length}）</summary>${cards(control)}</details><details class="disclosure"><summary>同部门流转（${internal.length}）</summary>${cards(internal)}</details>`;
  }
  if(c.view.detailTab==='list'){
    const groups=new Map();
    array(document.behaviors).forEach((node,index)=>{const actor=describeActor(node,c.state.departments,c.state.organizationCatalog?.roles_by_department,document),key=actorLane(actor).id;if(!groups.has(key))groups.set(key,{label:actorLane(actor).label,items:[]});groups.get(key).items.push({node,index,actor});});
    const keys=[...groups.keys()].filter(key=>key!=='pending');if(groups.has('pending'))keys.push('pending');
    return keys.filter(key=>!c.view.laneId||c.view.laneId===key).map(key=>{const group=groups.get(key);return `<section class="lane-step-group ${key==='pending'?'pending':''}"><h3>${e(group.label)} <span class="count">${group.items.length}步</span></h3>${group.items.map(({node,index,actor})=>`<div class="step-item"><button class="button subtle small" data-node-index="${index}">${index+1}. ${e(node.behavior_name)}</button><p>${e(actorDisplayName(actor))}</p>${stepQuestionPanel(c,document,node,true)}${key==='pending'?`<p>${e(actor.reason)}</p>`:''}</div>`).join('')}</section>`;}).join('');
  }
  if(c.view.detailTab==='data')return renderDataAndForms(c,document);
  const node=c.view.selectedNode,relation=c.view.selectedRelation;
  if(relation){
    const item=handoffs.find(h=>h.relation===relation),source=item?.source,target=item?.target;
    const material=c.state.materials.find(value=>value.id===c.view.materialId);
    const finding=confirmedHandoffReason(material?.sha256,document,relation);
    const kindLabel=({cross:'跨部门交接',internal:'同部门流转',scope:'全公司适用范围衔接',control:'流程控制衔接'})[item?.kind]||'交接部门待核对';
    const countersignReasons=countersignHandoffReasons(item);
    const reasons=[...array(item?.reasons),...countersignReasons];
    const detailTitle=finding||reasons.join(' · ')||item?.label||'流程关系';
    const reviewLabel=finding?'待核对':countersignReasons.length?'会签步骤待核对':'';
    const detailSubtitle=reviewLabel?`${reviewLabel} · ${item?.label||'流程关系'}`:kindLabel;
    return `<div class="handoff-banner ${reviewLabel?'pending':item?.kind||'pending'}"><span>${e(detailSubtitle)}</span><h3>${e(detailTitle)}</h3></div><div class="handoff-endpoints"><div class="handoff-fact"><strong>交出方</strong>${source?`<p>${e(actorDisplayName(source.actor))}</p><button class="neighbor-step" data-node-index="${source.index}">${e(source.node.behavior_name)}</button>${source.actor.status==='pending'?`<small>${e(source.actor.reason)}</small>`:''}`:'起点待核对'}</div><div class="handoff-fact"><strong>接收方</strong>${target?`<p>${e(actorDisplayName(target.actor))}</p><button class="neighbor-step" data-node-index="${target.index}">${e(target.node.behavior_name)}</button>${target.actor.status==='pending'?`<small>${e(target.actor.reason)}</small>`:''}`:'终点待核对'}</div></div>${walkEditControls(c,'relation',walkElementIndex(document,'relation',relation))}${b('记录本交接意见','record-handoff','',{small:true,primary:true})}<p class="handoff-record-help">提交意见后，由记录员确认需要核实或处理，再整理为问题。</p><dl>${field('交出内容',source?.node.output_description)}${field('接收要求',target?.node.input_description)}${field('流转条件',relation.condition||'材料未填写条件')}${field('接收方完成标准',target?.node.completion_standard)}</dl><details class="disclosure"><summary>查看两端部门分配依据</summary><dl>${field('交出方分配规则',source?.node.actor_position_rule)}${field('接收方分配规则',target?.node.actor_position_rule)}</dl></details>`;
  }
  if(node){
    const steps=array(document.behaviors),relations=array(document.flow_relations);
    const neighbors=(direction)=>relations.filter(r=>r[direction==='before'?'to_behavior_ref':'from_behavior_ref']===node.behavior_ref).map(r=>{
      const ref=r[direction==='before'?'from_behavior_ref':'to_behavior_ref'],matches=steps.map((n,i)=>({n,i})).filter(({n})=>n.behavior_ref===ref);
      return matches.length===1?`<button class="neighbor-step" data-node-index="${matches[0].i}" title="${e(r.condition||'材料未列流转条件')}">${direction==='before'?'←':'→'} ${e(matches[0].n.behavior_name)}${r.condition?`<small>${e(r.condition)}</small>`:''}</button>`:`<span class="subtle-text">关联步骤待核对</span>`;
    }).join('');
    const actor=describeActor(node,c.state.departments,c.state.organizationCatalog?.roles_by_department,document);
    const countersign=array(node.countersign_target_departments).filter(name=>typeof name==='string'&&name.trim());
    const executionSummary = inventoryExecutionSummary(node, document);
    const inventoryStep = ['main', 'reuse', 'catalog', 'enums', 'dqn'].some(key => document.process?.process_ref === 'process_erp_inventory_' + key + '_v9');
    const guidance = inventoryStep && node.behavior_description
      ? `<section class="inventory-step-guidance" aria-label="办理说明"><strong>办理说明</strong>${executionSummary ? `<div class="subtle-text inventory-execution-mode">${e(executionSummary)}</div>` : ''}<p>${e(node.behavior_description)}</p></section>`
      : '';
    return `<div class="step-heading"><span class="step-number">${steps.indexOf(node)+1}</span><div><h3>${e(node.behavior_name)}</h3><span class="actor-chip">${e(actorDisplayName(actor))}</span></div></div>${guidance}${stepQuestionPanel(c,document,node)}${walkEditControls(c,'step',walkElementIndex(document,'step',node))}<div class="lane-membership">泳道：${e(actorLane(actor).label)}<small>${e(actor.reason)}</small>${countersign.length?`<small>会签对象：${e(countersign.join('、'))}</small>`:''}</div><div class="handoff-neighbors"><div><strong>从哪里来</strong>${neighbors('before')||'<span class="subtle-text">材料未列前置关系</span>'}</div><div><strong>交给谁 / 下一步</strong>${neighbors('after')||'<span class="subtle-text">材料未列后续关系</span>'}</div></div><dl>${guidance?'':field('办理说明',node.behavior_description)}${field('输入',node.input_description)}${field('完成标准',node.completion_standard)}${field('输出',node.output_description)}</dl><details class="disclosure"><summary>查看触发、前置条件与时限</summary><dl>${field('触发条件',node.trigger)}${field('前置条件',node.precondition)}${field('时限',node.timing)}</dl></details>`;
  }
  return `<h3>流程范围</h3><dl>${field('目的',document.process?.purpose)}${field('范围',document.process?.scope)}</dl><div class="muted-block">点击流程节点或连线，查看本步骤的角色、输入输出和完成标准。</div>`;
}
function opinionSource(c,item){
  const material=c.state.materials.find(value=>value.id===item.materialId);
  const batch=c.state.batches.find(value=>value.id===item.batchId);
  const position=item.nodeRef?'流程步骤':item.relationRef?'连线':'整份材料';
  return `<strong>${e(material?.name||'来源材料')}</strong><span class="subtle-text">${e(batch?.title||(item.batchId?'原批次':'独立浏览'))} · ${position}${material?.sourcePath?` · ${e(material.sourcePath)}`:''}</span>`;
}
function myOpinions(c){
  const {query,status}=c.filters.opinions;
  const deleted=status==='deleted';
  const mine=c.state.opinions.filter(item=>item.authorId===c.user.id&&Boolean(item.removal?.deleted)===deleted);
  const listedAt=item=>deleted?item.removal.at:(item.updatedAt||item.createdAt);
  const rows=mine.filter(item=>(deleted||!status||item.status===status)&&(!query||`${item.text} ${opinionEntryLabel(item,c.userName)} ${c.materialName(item.materialId)}`.toLowerCase().includes(query.trim().toLowerCase())))
    .sort((a,b)=>listedAt(b).localeCompare(listedAt(a)));
  return heading('我的意见','查看当前身份录入的意见，包括本人意见及PMO代录；草稿仅录入人可见。',b('返回流程走查','browse-flow'))+
    `<div class="toolbar"><input type="search" placeholder="搜索意见、提出方或流程名称" value="${e(query)}" data-filter="opinions.query" aria-label="搜索我的意见"><select data-filter="opinions.status" aria-label="筛选意见状态">${options([{value:'draft',label:'草稿'},{value:'submitted',label:'已提交'},{value:'deleted',label:'已删除'}],status,'未删除意见')}</select><span class="subtle-text" data-filter-region="count">显示 ${rows.length} / ${mine.length} 条</span></div>
    <section class="panel personal-opinions" data-filter-region="results">${rows.map(item=>{
      const linked=c.state.issues.filter(issue=>array(issue.opinionIds).includes(item.id));
      const editable=!item.batchId||c.state.batches.some(batch=>batch.id===item.batchId&&isBatchReviewMaterial(batch,c.state.materials.find(material=>material.id===item.materialId)));
      const outcome=linked.length?tag('reviewed','已关联问题')
        :isRoutineOpinion(item)?tag('reviewed','已归档'):tag('pending','待记录员整理');
      const edit=editable&&!deleted?b(item.status==='draft'?'继续编辑':'更正意见','edit-opinion',item.id,{small:true}):'';
      const removal=deleted?b('恢复意见','restore-opinion',item.id,{small:true}):b('删除意见','delete-opinion',item.id,{small:true,danger:true});
      return `<article class="opinion-card"><div class="meta"><span class="opinion-attribution">${e(opinionEntryLabel(item,c.userName))} · ${dateTime(listedAt(item))}</span>${deleted?tag('','已删除'):tag(item.status)}${!deleted&&item.status==='submitted'?outcome:''}</div><div class="opinion-source">${opinionSource(c,item)}</div><p class="text-preserve">${e(item.text)}</p><div class="button-row">${b('定位来源','open-opinion-source',item.id,{small:true})}${edit}${removal}${hasOpinionHistory(item)?b('查看录入历史','opinion-history',item.id,{small:true}):''}${linked.map(issue=>b(`查看问题 · ${short(issue.title,30)}`,'open-linked-issue',issue.id,{small:true})).join('')}</div></article>`;
    }).join('')||empty(mine.length?'没有匹配的意见':deleted?'暂无已删除意见':'还没有保存的意见',mine.length?'调整搜索词或状态后再查看。':deleted?'':'在流程走查中保存草稿或提交后，可在这里查找。')}</section>`;
}
function publicComment(c,comment){
  return `<div class="pmo-comment"><p class="text-preserve">${e(comment.detail.text)}</p>
    <div class="subtle-text">${e(c.userName(comment.actorId))} · ${dateTime(comment.time)}</div></div>`;
}
function commentThread(c,comments){
  return comments.length?`<section class="pmo-thread"><h3>PMO 评论</h3>${comments.map(comment=>publicComment(c,comment)).join('')}</section>`:'';
}
function visibleOpinionReplies(c){
  return (canReadAllLedgerReplies(c.user) ? c.state.issueLedgerOpinionReplies ?? c.state.feedbackReplies : c.state.feedbackReplies) ?? [];
}
function walkOpinionThreads(c){
  const threads=new Map();
  function group(key,version){
    if(!threads.has(key))threads.set(key,new Map());
    const versions=threads.get(key);
    if(!versions.has(version))versions.set(version,{replies:[],comments:[]});
    return versions.get(version);
  }
  for(const reply of visibleOpinionReplies(c))group(reply.key,reply.version).replies.push(reply);
  for(const event of array(c.state.audit)){
    if(event.operation==='feedback.comment' && event.detail.opinionId){
      group(opinionFeedbackKey(event.detail.opinionId),event.detail.version).comments.push(event);
    }
  }
  return opinion=>{
    const versions=threads.get(opinionFeedbackKey(opinion.id)) ?? new Map();
    const current=opinionSourceVersion(opinion);
    const sources=new Map([[current,opinion]]);
    for(const change of array(opinion.history).slice().reverse()){
      const snapshot=change.before;
      if(snapshot?.status==='submitted')sources.set(opinionSourceVersion(snapshot),snapshot);
    }
    let replies=0,comments=0;
    const sections=[];
    for(const version of new Set([...sources.keys(),...versions.keys()])){
      const thread=versions.get(version);
      if(!thread)continue;
      replies+=thread.replies.length;
      comments+=thread.comments.length;
      const source=sources.get(version);
      const header=version===current?'本版意见':source?'更正前的意见 · '+dateTime(source.updatedAt||source.createdAt):'历史意见版本 · '+e(version);
      sections.push(`<section class="walk-thread-version"><strong>${header}</strong>
        ${source&&version!==current?`<p class="text-preserve">${e(source.text)}</p>`:''}
        ${thread.replies.map(reply=>feedbackReply(c,reply,'归口部门回复')).join('')}${commentThread(c,thread.comments)}</section>`);
    }
    const key=JSON.stringify([c.user.id,c.view.batchId||'',opinion.id]);
    return `<details class="walk-opinion-thread" data-walk-thread="${e(key)}">
      <summary>回复（${replies}）和 PMO 评论（${comments}）</summary>
      ${sections.join('')||'<p class="subtle-text">当前身份暂无可查看的回复或 PMO 评论。</p>'}</details>`;
  };
}
function batchLedgerFeedback(c,comments){
  const pmo=c.role('pmo');
  const replies=canReadAllLedgerReplies(c.user) ? c.state.issueLedgerBatchReplies ?? c.state.feedbackReplies : c.state.feedbackReplies;
  const findReply=createFeedbackReplyLookup(replies);
  const batchComments=comments.filter(item=>item.detail.batchId);
  const cards=[];
  for(const entry of listFeedback(c.state).filter(item=>!item.opinion).sort((a,b)=>(b.at||'').localeCompare(a.at||''))){
    const reply=findReply(entry.key,entry.version);
    if(reply){
      cards.push(feedbackCard(c,{...entry,reply},false,pmo));
      continue;
    }
    const thread=batchComments.filter(({detail})=>detail.batchId===entry.batchId&&detail.materialId===entry.materialId&&
      detail.proposerDepartment===entry.proposerDepartment&&detail.version===entry.version);
    if(thread.length)cards.push(`<article class="panel feedback-card"><strong>${e(entry.batchTitle)} · ${e(c.materialName(entry.materialId))}</strong>
      <div class="subtle-text">${e(entry.proposerDepartment)}提出 · ${dateTime(entry.at)}</div>${commentThread(c,thread)}</article>`);
  }
  const emptyText=pmo?'归口部门回复后，可在这里添加 PMO 评论。':'暂无可查看的批次回复或 PMO 评论。';
  return `<details class="panel pmo-comment-history batch-ledger-feedback"><summary>批次反馈（${cards.length} 条）</summary><div class="panel-body list-cards">
    ${cards.join('')||`<p class="subtle-text">${emptyText}</p>`}</div></details>`;
}
function ledgerFeedbackRenderer(c,comments){
  const findReply=createFeedbackReplyLookup(visibleOpinionReplies(c));
  const byOpinion=new Map();
  for(const comment of comments){
    const id=comment.detail.opinionId;
    if(!id)continue;
    if(!byOpinion.has(id))byOpinion.set(id,[]);
    byOpinion.get(id).push(comment);
  }
  return (opinion,version)=>{
    const reply=findReply(opinionFeedbackKey(opinion.id),version);
    const thread=(byOpinion.get(opinion.id)||[]).filter(comment=>comment.detail.version===version);
    return feedbackReply(c,reply,'归口部门回复')
      +commentThread(c,thread)
      +(reply&&c.role('pmo')?b('添加 PMO 评论','comment-feedback',reply.id,{small:true}):'');
  };
}
function ledgerCommentHistory(c,comments){
  if(!comments.length)return '';
  const opinions=new Map(c.state.opinions.map(opinion=>[opinion.id,opinion]));
  const cards=comments.slice().reverse().map(comment=>{
    const {opinionId,materialId,version,batchId,proposerDepartment,feedbackAt}=comment.detail;
    if(batchId){
      const batch=c.state.batches.find(item=>item.id===batchId);
      return `<article class="pmo-comment-entry"><strong>批次反馈 · ${e(batch?.title||'原批次')}</strong>
        <p>${e(c.materialName(materialId))} · ${e(proposerDepartment)}提出${feedbackAt?` · 反馈时间：${dateTime(feedbackAt)}`:''}</p>${publicComment(c,comment)}</article>`;
    }
    const opinion=opinions.get(opinionId);
    const source=opinion&&[opinion,...array(opinion.history).map(change=>change.before)].find(item=>item?.status==='submitted'&&opinionSourceVersion(item)===version);
    return `<article class="pmo-comment-entry"><strong>${e(c.materialName(materialId))}</strong>
      ${source?`<p class="text-preserve">原意见：${e(source.text)}</p>`:''}${publicComment(c,comment)}</article>`;
  });
  return `<details class="panel pmo-comment-history"><summary>PMO 评论记录（${comments.length}）</summary><div class="panel-body">${cards.join('')}</div></details>`;
}
function ledgerOpinionCard(c,{opinion,handling,archivedAt,version=opinionSourceVersion(opinion)},renderFeedback,allowCreate=false){
  const archived=archivedAt!==undefined;
  const action=allowCreate&&!archived&&c.role('recorder')?b('据此形成问题','issue-from-opinion',opinion.id,{small:true,primary:true}):'';
  return `<article class="opinion-card">
    <div class="meta"><span>${e(opinionEntryLabel(opinion,c.userName))} · ${dateTime(opinion.updatedAt||opinion.createdAt)}</span>${opinion.removal?.deleted?tag('','意见已删除'):''}${archived?tag('reviewed',handling?'已处理':'自动归档'):''}</div>
    <div class="opinion-source">${opinionSource(c,opinion)}</div><p class="text-preserve">${e(opinion.text)}</p>
    ${renderFeedback(opinion,version)}
    ${handling?`<p class="subtle-text">处理人 · ${e(c.userName(handling.handledBy))} · ${dateTime(handling.handledAt)}</p>`:''}
    <div class="button-row">${b('定位来源','open-opinion-source',opinion.id,{small:true})}${archived&&hasOpinionHistory(opinion)?b('查看录入历史','opinion-history',opinion.id,{small:true}):''}${action}</div>
  </article>`;
}

function pendingOpinions(c,renderFeedback){
  const linked=new Set(c.state.issues.flatMap(issue=>array(issue.opinionIds)));
  const submitted=c.state.opinions.filter(opinion=>opinion.status==='submitted');
  const pending=submitted.filter(opinion=>!removalFor(c.state,opinion.materialId)&&!opinion.removal?.deleted&&!linked.has(opinion.id)&&!isRoutineOpinion(opinion)).map(opinion=>({opinion}));
  const handled=submitted.flatMap(opinion=>archivedOpinionVersions(opinion,!opinion.removal?.deleted&&!linked.has(opinion.id)))
    .sort((left,right)=>right.archivedAt.localeCompare(left.archivedAt));
  const {opinionDepartment:department,opinionQueue}=c.filters.issues;
  const showingHandled=opinionQueue==='handled';
  const heading=showingHandled?'已处理意见':'待整理意见';
  const unrecorded='unrecorded';
  const proposerDepartment=entry=>entry.opinion.attribution?.proposer.department||unrecorded;
  const values=[...new Set([...array(c.state.departments),...[...pending,...handled].map(proposerDepartment),department])];
  const departments=values.filter(value=>value&&value!==unrecorded).sort((a,b)=>a.localeCompare(b,'zh-CN')).map(value=>({value,label:value}));
  if(values.includes(unrecorded))departments.push({value:unrecorded,label:'未记录提出部门'});
  const rows=(showingHandled?handled:pending).filter(entry=>!department||proposerDepartment(entry)===department);
  const guidance=showingHandled?'「无保留意见」和「部门不涉及」提交后自动归档，可按提出部门查询。'
    :'需要记录员整理的意见显示在这里。';
  const emptyMessage=showingHandled?'当前没有符合条件的已处理意见。':department?'该筛选条件下暂无待整理意见。':'当前没有待整理的已提交意见。';
  return `<details class="panel opinion-queue" ${department||showingHandled||((pending.length||handled.length)&&!c.state.issues.length)?'open':''}>
    <summary><span data-filter-region="pending-opinions-heading">${heading} <span class="count">${rows.length} 条</span></span></summary>
    <div class="panel-body">
      <div class="toolbar">
        <div class="button-row" role="group" aria-label="意见整理状态" data-filter-region="pending-opinions-tabs">
          ${[['pending','待整理意见'],['handled','已处理意见']].map(([value,label])=>`<button type="button" class="button small ${value===opinionQueue?'primary':''}" data-action="opinion-queue-view" data-id="${value}" aria-pressed="${value===opinionQueue}">${label}</button>`).join('')}
        </div>
        <label>提出部门 <select data-filter="issues.opinionDepartment">${options(departments,department,'全部提出部门')}</select></label>
      </div>
      <p class="subtle-text" data-filter-region="pending-opinions-guidance">${guidance}</p>
      <div data-filter-region="pending-opinions-results">${rows.map(entry=>ledgerOpinionCard(c,entry,renderFeedback,true)).join('')||`<p class="subtle-text">${emptyMessage}</p>`}</div>
    </div>
  </details>`;
}
function issues(c){
  const comments=array(c.state.audit).filter(item=>item.operation==='feedback.comment');
  const renderFeedback=ledgerFeedbackRenderer(c,comments);
  const f=c.filters.issues;
  const departments=[...new Set([...array(c.state.departments),...c.state.issues.flatMap(item=>array(item.affectedDepartments))])]
    .filter(Boolean).sort((a,b)=>a.localeCompare(b,'zh-CN'));
  const matching=c.state.issues.filter(item=>(!f.department||array(item.affectedDepartments).includes(f.department))&&
    (!f.query||`${item.title} ${item.description}`.includes(f.query)));
  const rows=matching.filter(item=>!f.status||item.status===f.status);
  const current=rows.find(item=>item.id===c.view.issueId)||rows[0];
  if(current)c.view.issueId=current.id;
  return heading('问题台账','由意见形成可跟进的问题；分派、答复、证据和指定复核各自留痕。',c.role('recorder')?b('新建问题','create-issue','',{primary:true}):'')+batchLedgerFeedback(c,comments)+pendingOpinions(c,renderFeedback)+ledgerCommentHistory(c,comments)+`<div class="toolbar"><input type="search" placeholder="搜索问题或描述" value="${e(f.query)}" data-filter="issues.query" aria-label="搜索问题"><select data-filter="issues.department" aria-label="筛选受影响部门">${options(departments.map(value=>({value,label:value})),f.department,'全部受影响部门')}</select><select data-filter="issues.status" aria-label="筛选问题状态">${options(['open','in_progress','awaiting_review','closed'].map(value=>({value,label:statusNames[value]})),f.status,'全部状态')}</select><span class="subtle-text" data-filter-region="count">${rows.length} 项问题</span></div><div class="issue-stages" data-filter-region="stages" aria-label="按处理阶段筛选">${[['open','待跟进'],['in_progress','跟进中'],['awaiting_review','待复核'],['closed','已关闭']].map(([status,label])=>`<button class="issue-stage ${f.status===status?'active':''}" data-action="issue-status" data-id="${status}"><span>${label}</span><strong>${matching.filter(item=>item.status===status).length}</strong></button>`).join('')}</div><div class="issue-grid" data-filter-region="results"><section class="panel"><table class="data-table"><thead><tr><th>问题与影响范围</th><th>跟进 / 截止</th><th>状态</th></tr></thead><tbody>${rows.map(item=>`<tr class="issue-list-item ${current?.id===item.id?'selected':''}" data-action="select-issue" data-id="${e(item.id)}"><td><button type="button" class="issue-title issue-select" data-action="select-issue" data-id="${e(item.id)}" aria-pressed="${current?.id===item.id}">${e(item.title)}</button><span class="subtle-text">${e(array(item.affectedDepartments).join('、')||'待明确影响部门')}</span></td><td>${e(c.userName(item.assigneeId))}<br><span class="subtle-text">${e(item.dueDate||'期限待定')}</span></td><td>${tag(item.status)}</td></tr>`).join('')}</tbody></table>${rows.length?'':f.query||f.status||f.department?empty('没有符合筛选条件的问题','可调整搜索词、部门或状态。'):empty('尚无问题','记录员可以从已提交意见创建问题。')}</section><section class="panel issue-detail-panel">${current?issueDetail(current,c,renderFeedback):empty('选择问题查看详情')}</section></div>`;
}
function issueSourceOpinions(item,c,renderFeedback){
  const ids=array(item.opinionIds);
  if(!ids.length)return '';
  const byId=new Map(c.state.opinions.filter(opinion=>opinion.status==='submitted').map(opinion=>[opinion.id,opinion]));
  return `<section><h3 class="section-spacer">关联的原意见</h3>${ids.map(id=>{
    const opinion=byId.get(id);
    return opinion?ledgerOpinionCard(c,{opinion},renderFeedback):'<p class="subtle-text">关联意见暂不可查看。</p>';
  }).join('')}</section>`;
}
function issueDetail(item,c,renderFeedback){
  const reviewer=array(item.reviewerIds).includes(c.user.id),authority=item.authorityId===c.user.id;
  return `<header class="panel-header"><h3>${e(item.title)}</h3>${tag(item.status)}</header><div class="panel-body record-detail"><div class="tag-list">${tag(item.scope)}${array(item.materialIds).map(id=>`<span class="tag">${e(short(c.materialName(id),30))}</span>`).join('')}</div><dl>${field('问题描述',item.description)}${field('影响',item.impact)}${field('跟进人 / 期限',`${c.userName(item.assigneeId)} / ${item.dueDate||'待定'}`)}${field('指定复核人',array(item.reviewerIds).map(c.userName).join('、')||'待指定')}${item.scope==='policy'?field('有权主体',c.userName(item.authorityId)):''}</dl><div class="button-row section-spacer">${c.role('recorder')&&item.status!=='closed'?b('分派 / 调整','assign-issue',item.id,{small:true}):''}${item.assigneeId===c.user.id&&item.status!=='closed'?b('答复与证据','respond-issue',item.id,{small:true,primary:true}):''}${reviewer&&item.status==='awaiting_review'?b('复核决定','review-issue',item.id,{small:true,primary:true}):''}${authority&&item.status==='awaiting_review'?b('记录决定依据','authority-issue',item.id,{small:true}):''}${(reviewer||authority)&&item.status==='closed'?b('重新打开','reopen-issue',item.id,{small:true}):''}</div>${issueSourceOpinions(item,c,renderFeedback)}<h3 class="section-spacer">跟进答复与证据</h3>${array(item.responses).map(response=>`<div class="response-card"><p>${e(response.text)}</p><p><strong>证据：</strong>${e(response.evidence)}</p><small>${e(c.userName(response.authorId||response.actorId||response.by))} · ${dateTime(response.at||response.createdAt)}</small></div>`).join('')||'<p class="subtle-text">尚未提交跟进答复。</p>'}<h3 class="section-spacer">本轮复核</h3>${renderReviews(item,c)}${item.authorityEvidence?`<div class="muted-block">有权主体依据：${e(typeof item.authorityEvidence==='string'?item.authorityEvidence:item.authorityEvidence.evidence)}</div>`:''}<details class="disclosure"><summary>查看处理历史（${array(item.history).length}）</summary>${renderHistory(item.history,c)}</details></div>`;
}
function renderReviews(item,c){
  const reviews=Array.isArray(item.reviews)?item.reviews:Object.entries(item.reviews||{}).map(([userId,value])=>({...value,userId}));
  return reviews.map(review=>`<div class="response-card"><p>${e(c.userName(review.reviewerId||review.userId||review.actorId))} · ${e(statusNames[review.decision]||'已记录')}</p><p>${e(review.note)}</p></div>`).join('')||'<p class="subtle-text">尚无本轮复核意见。新答复或退回后需要重新复核。</p>';
}
export function renderHistory(history,c){
  const labels={text:'意见内容',status:'处理状态',title:'标题',description:'问题描述',impact:'影响',assigneeId:'跟进人',dueDate:'期限',reviewerIds:'指定复核人',authorityId:'有权主体',phenomenon:'观察现象',timePattern:'时间变化',variables:'变量与度量',hypotheses:'解释假设',feedback:'反馈关系',delays:'时滞',evidence:'支持证据',counterEvidence:'反例与反证',nextEvidence:'下一步取证'};
  const display=(key,value)=>key==='status'?(statusNames[value]||value||'未填写'):['assigneeId','authorityId'].includes(key)?c.userName(value):key==='reviewerIds'?array(value).map(c.userName).join('、')||'未指定':String(value??'未填写');
  return array(history).map(item=>{
    const before=item.before||{},after=item.after||{};
    const changes=Object.entries(labels).filter(([key])=>JSON.stringify(before[key])!==JSON.stringify(after[key])&&key in after).map(([key,label])=>`<div class="text-preserve"><strong>${label}</strong><br>原：${e(display(key,before[key]))}<br>新：${e(display(key,after[key]))}</div>`).join('');
    const response=array(after.responses).length>array(before.responses).length?array(after.responses).at(-1):null;
    return `<div class="history-item"><strong>${e(auditLabels[item.operation||item.type]||'记录更新')}</strong> · ${e(c.userName(item.actorId||item.authorId||item.by))} · ${dateTime(item.at||item.createdAt)}${changes}${item.decision?`<p>复核：${e(statusNames[item.decision.decision]||'已记录')} · ${e(item.decision.note)}</p>`:''}${response?`<p>答复：${e(response.text)}</p><p>证据：${e(response.evidence)}</p>`:''}${after.authorityEvidence&&JSON.stringify(after.authorityEvidence)!==JSON.stringify(before.authorityEvidence)?`<p>决定依据：${e(after.authorityEvidence.evidence)}</p>`:''}${item.note||item.reason?`<p>${e(item.note||item.reason)}</p>`:''}</div>`;
  }).join('')||'<p class="subtle-text">暂无历史变更。</p>';
}
function observations(c){
  return heading('系统性问题观察','记录跨流程现象、时间变化、反馈与反例，为后续系统动力学建模准备证据。',b('新增观察','create-observation','',{primary:true}))+`<div class="form-callout">这里记录待验证的解释与证据，不自动判定因果，不生成仿真结论。流程走向、相关性和因果反馈需要分别核对。</div><div class="observation-grid">${c.state.observations.map(item=>`<article class="panel observation-card"><div class="batch-top"><h3>${e(item.title)}</h3>${item.createdBy===c.user.id?b('编辑观察','edit-observation',item.id,{small:true}):''}</div><div class="tag-list">${array(item.materialIds).map(id=>`<span class="tag">${e(short(c.materialName(id),24))}</span>`).join('')}</div><dl class="record-detail">${[['观察到的现象','phenomenon'],['随时间的变化','timePattern'],['变量与度量','variables'],['解释假设','hypotheses'],['反馈关系','feedback'],['时滞','delays'],['支持证据','evidence'],['反例与反证','counterEvidence'],['下一步取证','nextEvidence']].map(([label,key])=>field(label,item[key]||'待补充')).join('')}</dl><div class="subtle-text section-spacer">关联 ${array(item.issueIds).length} 项问题 · ${e(c.userName(item.createdBy))}</div><details class="disclosure"><summary>修订历史（${array(item.history).length}）</summary>${renderHistory(item.history,c)}</details></article>`).join('')||empty('尚无系统性观察','先从跨流程反复出现的现象开始，明确证据和反例。')}</div>`;
}
