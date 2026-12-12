import {activeBaselines,activeBatchVersion} from './batch-versions.js';
import {escape as e} from './ui.js';

export function planReviewTopic(plan,material) {
  const source = plan?.reviewTopicSource;
  if (!material || source?.materialId!==material.id || source.sha256!==material.sha256 ||
      source.lastWalkEditId!==(plan.departmentScope?.lastWalkEditId ?? null)) return '';
  return plan.reviewTopic || '';
}

// Old imports can carry the source filename in name when process_name was blank.
export function planProcessNames(state,documents) {
  const materials=new Map(state.materials.map(item=>[item.id,item]));
  const names=new Map();
  for(const batch of state.batches) {
    for(const base of activeBaselines(batch)) {
      const id=activeBatchVersion(batch,base);
      const material=materials.get(id);
      const snapshot=documents?.get(id);
      if(snapshot) {
        const name=snapshot.document?.process?.process_name;
        names.set(id,typeof name==='string'?name.trim():'');
      } else if(material) {
        const file=materials.get(base)?.sourcePath?.split(/[\\/]/).at(-1);
        const name=material.name?.trim();
        names.set(id,name&&name!==file?.trim()&&name!==material.batchVersion?.fileName?.trim()?name:null);
      }
    }
  }
  return names;
}

// A department can occur in both series for the same flow. Never add the two series together.
export function planDepartmentRows(state,names=planProcessNames(state)) {
  const batches = new Map(state.batches.map(batch => [batch.id, batch]));
  const materials = new Map(state.materials.map(material => [material.id, material]));
  const current = state.reviewRound && new Set(state.reviewRound.materialIds);
  const rows = [];
  for (const id of state.reviewPriorityPlan?.batchIds ?? []) {
    const batch = batches.get(id);
    if (!batch?.priorityPlan) continue;
    for (const base of activeBaselines(batch)) {
      if (current && !current.has(base)) continue;
      const plan = batch.priorityPlan;
      const material = materials.get(plan.departmentScope?.materialId ?? base);
      rows.push({batchId:id, base, name:names.get(activeBatchVersion(batch,base)) || '流程名称待核对',
        position:plan.position, group:plan.mainChainStageName || '未分组', topic:planReviewTopic(plan,material) || '议题待补充',
        owner:material?.declaredDepartment?.trim() || '', involved:batch.materialIds.length===1
          ? [...new Set((plan.departments ?? []).filter(name => typeof name==='string' && name.trim()))] : []});
    }
  }
  return rows;
}

const other = '@unlisted';
const series = {owner:'材料归口', involved:'办理或会签'};
export function renderPlanDepartments(state, filter = {}, names) {
  const rows = planDepartmentRows(state,names);
  if (!rows.length) return '';
  const roster = Object.keys(state.organizationCatalog?.roles_by_department ?? {});
  const catalog = new Set(roster.length ? roster : state.departments);
  const group = name => catalog.has(name) ? name : other;
  const groups = new Map([...catalog].map(name => [name,{owner:new Set(),involved:new Set()}]));
  for (const row of rows) {
    for (const [kind,names] of [['owner',[row.owner]], ['involved',row.involved.length ? row.involved : ['']]]) {
      for (const name of names) {
        const key = group(name);
        if (!groups.has(key)) groups.set(key,{owner:new Set(),involved:new Set()});
        groups.get(key)[kind].add(row.base);
      }
    }
  }
  const label = key => key===other ? '目录外／待核对' : key;
  const ordered = [...groups].sort(([a,x],[b,y]) => Number(a===other)-Number(b===other) ||
    y.involved.size-x.involved.size || y.owner.size-x.owner.size || a.localeCompare(b,'zh-CN'));
  const maximum = Math.max(1,...ordered.flatMap(([,v]) => [v.owner.size,v.involved.size]));
  const selected = groups.get(filter.department)?.[filter.kind];
  const matching = selected ? rows.filter(row => selected.has(row.base)) : rows;
  const total = new Set(rows.map(row => row.base)).size;
  function bar(key,kind,count) {
    const active = filter.department===key && filter.kind===kind;
    return `<button type="button" class="plan-bar ${kind}" data-action="plan-department" data-id="${e(key)}" data-kind="${kind}"
      aria-pressed="${active}" aria-label="${e(label(key))}，${series[kind]}，${count} 份流程"><span class="plan-bar-track"><i style="width:${count/maximum*100}%"></i></span><b>${count}</b></button>`;
  }
  const bars = ordered.map(([key,counts]) => `<div class="plan-chart-row"><span>${e(label(key))}</span>${bar(key,'owner',counts.owner.size)}${bar(key,'involved',counts.involved.size)}</div>`).join('');
  const table = matching.map(row => `<tr><td>${e(String(row.position).padStart(2,'0'))}</td>
    <td><button type="button" class="plan-flow-link" data-action="open-batch" data-id="${e(row.batchId)}" data-baseline-id="${e(row.base)}">${e(row.name)}</button><small class="plan-flow-group">${e(row.group)}</small></td>
    <td class="plan-review-topic">${e(row.topic)}</td>
    <td>${e(row.owner || '未填写')}</td><td>${e(row.involved.join('、') || '待核对')}</td></tr>`).join('');
  return `<section class="plan-explorer" aria-label="按部门查阅评审计划">
    <div class="panel plan-chart"><h2>部门相关性</h2><p>点选柱条，查看该部门对应的流程。</p>
    <div class="plan-chart-row plan-chart-key"><strong>部门</strong><strong>材料归口</strong><strong>办理或会签</strong></div>${bars}
    <p class="plan-note">单位为流程份数。两列分别计数，同一流程可涉及多个部门。</p></div>
    <div class="panel plan-flow-list"><header><div><h2>${selected?e(label(filter.department))+' · '+series[filter.kind]:'全量评审计划'}</h2>
    <p role="status">${selected?selected.size:total} 份流程 · 按计划顺序</p></div>
    <button type="button" data-action="plan-department" class="button small" ${selected?'':'disabled'}>查看全部</button></header>
    <div class="plan-table-scroll" role="region" aria-label="流程明细" tabindex="0"><table class="data-table"><thead><tr><th>序号</th><th>流程／评审组</th><th>主议题</th><th>材料归口</th><th>办理或会签涉及部门</th></tr></thead><tbody>${table}</tbody></table>
    ${matching.length?'':'<p class="plan-empty">该部门在这一栏没有对应流程。</p>'}</div>
    <p class="plan-note">归口取自计划所用版本；参与范围取自编排时点名的办理或会签部门。点流程名称进入该批次走查。</p></div></section>`;
}
