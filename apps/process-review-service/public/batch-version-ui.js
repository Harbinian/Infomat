import {button as b,dateTime,empty,escape as e,heading,openDialog,short,tag} from './ui.js';
import {activeBaselines,activeBatchVersion,batchVersions,isPendingBatchVersion} from './batch-versions.js';
import {canHandleFeedback,feedbackOwnerDepartments,listFeedback} from './feedback-tasks.js';

const label = material => `第 ${material.batchVersion?.number || 1} 版`;
const referenceValue = feedback => JSON.stringify([feedback.key,feedback.version]);
const feedbackChoices = (c,batch,baselineId,versions) => {
  const allowed = new Set([baselineId,...versions.filter(material=>material.batchVersion.selectedAt).map(material=>material.id)]);
  return listFeedback(c.state).filter(item => allowed.has(item.materialId) && (!item.batchId || item.batchId === batch.id))
    .map(item => ({value:referenceValue(item),label:`${item.proposerDepartment || '提出部门未记录'} · ${short(item.text,120)}`}));
};

export function renderBatchVersions(c) {
  const batch = c.state.batches.find(item => item.id === c.view.versionBatchId);
  const back = b('返回批次计划','go-batches');
  if (!batch) return heading('批次版本管理','',back)+empty('批次已不可用');
  const materials = new Map(c.state.materials.map(item=>[item.id,item]));
  const owners = feedbackOwnerDepartments(c.state);
  return heading('批次版本管理',batch.title,back)+`<div class="list-cards">${batch.materialIds.map(baselineId=>{
    const baseline = materials.get(baselineId);
    const currentId = activeBatchVersion(batch,baselineId);
    const current = materials.get(currentId);
    if (!baseline || !current) return empty('无法读取版本');
    const owner = owners.get(currentId);
    const removed = batch.reviewRemovals?.[baselineId];
    const actions = removed ? '' : c.role('pmo') ? b('从当前评审移除','remove-from-review',baselineId,{small:true})
      : canHandleFeedback(c.user,owner) ? b('提交新版','submit-batch-version',baselineId,{primary:true,small:true}) : '';
    const versions = batchVersions(c.state,batch,baselineId).sort((a,b)=>b.batchVersion.number-a.batchVersion.number);
    const frozenId = batch.status === 'frozen' ? (batch.frozenMaterialIds || batch.materialIds).find(id=>id===baselineId || materials.get(id)?.batchVersion?.baselineId===baselineId) : '';
    const rows = [...versions,baseline].map(material=>{
      const revision = material.batchVersion;
      const pending = isPendingBatchVersion(batch,material);
      const status = removed?tag('','已移入历史'):material.id===currentId?tag('reviewed','当前评审版'):pending?tag('pending','待 PMO 确认')
        :tag('',revision&&!revision.selectedAt?'基于历史版':'历史评审版');
      return `<tr><td><strong>${label(material)}</strong> ${status}${material.id===frozenId?' <span class="tag">冻结基线</span>':''}
        <div class="subtle-text">${e(revision?.fileName||baseline.name)}</div></td>
        <td>${revision?`<div class="text-preserve">${e(material.changeNote)}</div><div class="subtle-text">${e(c.userName(revision.submittedBy))} · ${dateTime(revision.submittedAt)}</div>
          ${revision.feedbackReferences?.length?`<details class="disclosure"><summary>关联反馈（${revision.feedbackReferences.length}）</summary>${revision.feedbackReferences.map(item=>`<p class="text-preserve">${e(item.proposerDepartment || '提出部门未记录')} · ${e(item.text)}</p>`).join('')}</details>`:''}
          ${revision.selectedAt?`<div class="subtle-text">PMO 确认 · ${e(c.userName(revision.selectedBy))} · ${dateTime(revision.selectedAt)}</div><div class="text-preserve">${e(revision.selectionNote)}</div>`:''}`:'批次选入的原始材料'}</td>
        <td><div class="table-actions">${removed?b('原意见与回复','archived-review-discussion',material.id,{small:true}):''}${b(revision?'对照前版 JSON':'查看 JSON','inspect-batch-version',material.id,{small:true})}${b('下载 JSON','download-batch-version',material.id,{small:true})}
          ${pending&&c.role('pmo')?b('确认并切换','select-batch-version',material.id,{small:true,primary:true}):''}</div></td></tr>`;
    }).join('');
    return `<section class="panel"><header class="panel-header"><div><h2>${e(current.name)}</h2><span class="subtle-text">归口部门 · ${e(owner||'待明确')}</span></div>${actions}</header>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>版本与状态</th><th>修订及确认记录</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }).join('')||empty('本批次尚未选入材料')}</div>`;
}

export async function runBatchVersionAction(action,id,c) {
  if (!['remove-from-review','submit-batch-version','select-batch-version','inspect-batch-version','download-batch-version'].includes(action)) return false;
  const batch = c.state.batches.find(item=>item.id===c.view.versionBatchId);
  const material = c.state.materials.find(item=>item.id===id);
  if (!batch || !material || !batch.materialIds.includes(material.batchVersion?.baselineId || id) ||
    (material.batchVersion && material.batchVersion.batchId!==batch.id)) return true;
  const open = config=>openDialog({...config,userId:c.user.id,baseRevision:c.state.revision,getRevision:()=>c.state.revision});
  if (action==='remove-from-review') {
    if (!c.role('pmo') || !activeBaselines(batch).includes(id)) return true;
    const sourceMaterialId=activeBatchVersion(batch,id);
    const choices=c.state.batches.filter(other=>other.id!==batch.id).flatMap(other=>activeBaselines(other).map(base=>{
      const versionId=activeBatchVersion(other,base);
      const version=c.state.materials.find(item=>item.id===versionId);
      return {value:JSON.stringify([other.id,versionId]),label:`${other.title} · 《${version.name}》第 ${version.batchVersion?.number||1} 版`};
    }));
    open({key:`remove-from-review:${batch.id}:${id}`,title:'从当前评审移除',
      description:`《${c.materialName(sourceMaterialId)}》将退出当前计划和待办。原 JSON、意见和回复可在历史快照中查阅。`,
      fields:[{name:'destination',label:'并入批次、流程与版本',type:'select',choices,required:true,full:true,blank:'请选择承接流程及版本'}],
      submit:'确认移除并保留历史',onSubmit:async({destination},revision)=>{
        const [targetBatchId,targetMaterialId]=JSON.parse(destination);
        await c.command('batch.review.remove',{batchId:batch.id,baselineId:id,sourceMaterialId,targetBatchId,targetMaterialId},revision);
        c.toast('已从当前评审移除，原记录可在历史快照中查阅。');
      }});
  } else if (action==='submit-batch-version') {
    const currentId = activeBatchVersion(batch,id);
    if (!canHandleFeedback(c.user,feedbackOwnerDepartments(c.state).get(currentId))) return true;
    const versions = batchVersions(c.state,batch,id);
    const choices = feedbackChoices(c,batch,id,versions);
    open({key:`batch-version:${batch.id}:${id}`,title:'提交批次材料新版',
      description:`以《${c.materialName(currentId)}》当前评审版为基准上传 JSON。PMO 确认后切换评审版。`,
      fields:[{name:'file',label:'新版 JSON',type:'file',multiple:false,full:true},
        {name:'changeNote',label:'修订说明',type:'textarea',required:true,full:true,rows:4},
        {name:'feedbackReferences',label:'关联本次修订依据的反馈（可选）',type:'checks',full:true,choices}],
      submit:'提交新版',
      onSubmit:async(values,revision)=>{
        const file = values.file?.[0];
        if (!file || !/\.json$/iu.test(file.name)) throw new Error('请选择一个 JSON 文件。');
        if (file.size > 8*1024*1024) throw new Error('JSON 文件不能超过 8 MB。');
        let content;
        try { content = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer()); }
        catch { throw new Error('无法读取该 UTF-8 JSON 文件，请核对文件后重试。'); }
        await c.command('batch.version.submit',{batchId:batch.id,baselineId:id,materialId:currentId,fileName:file.name,content,changeNote:values.changeNote,feedbackReferences:values.feedbackReferences},revision);
        c.toast('新版已提交，等待 PMO 确认。');
      }
    });
  } else if (action==='select-batch-version') {
    if(!c.role('pmo')||!isPendingBatchVersion(batch,material))return true;
    const previousId = activeBatchVersion(batch,material.batchVersion.baselineId);
    open({key:`select-batch-version:${id}`,title:'确认并切换评审版',
      description:`将《${material.name}》${label(material)}设为批次当前评审版。原版本和原反馈继续可查，新版从待走查开始。`,
      fields:[{name:'note',label:'确认说明',type:'textarea',required:true,full:true,rows:4}],
      submit:'确认并切换',
      onSubmit:async({note},revision)=>{
        await c.command('batch.version.select',{batchId:batch.id,materialId:id,previousId,note},revision);
        c.toast('已切换到新的批次评审版。');
      }
    });
  } else {
    const userId=c.user.id;
    const priorId=material.batchVersion&&material.predecessorId;
    const [snapshot,prior]=await Promise.all([c.material(id),action==='inspect-batch-version'&&priorId?c.material(priorId):null]);
    if(c.user?.id!==userId||c.view.versionBatchId!==batch.id||c.view.route!=='batch-versions')return true;
    if (action==='download-batch-version') {
      const url=URL.createObjectURL(new Blob([snapshot.rawText],{type:'application/json'}));
      const link=document.createElement('a');
      link.href=url;link.download=material.batchVersion?.fileName||material.sourcePath.split(/[\\/]/).at(-1)||'material.json';
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    } else {
      const field=(name,label,full)=>({name,label,type:'textarea',readOnly:true,rows:17,full});
      open({key:`inspect-batch-version:${id}`,title:`${material.name} · ${label(material)}`,transient:true,
        fields:[...(prior?[field('prior','前版 JSON',false)]:[]),field('current',prior?'修订版 JSON':'原始 JSON',!prior)],
        values:{prior:prior?.rawText,current:snapshot.rawText},submit:'关闭',onSubmit:async()=>{}});
    }
  }
  return true;
}
