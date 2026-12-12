import {activeBatchMaterialIds} from './batch-versions.js';
import {materialSource} from './material-scope.js';

export function walkCoverageReadiness(batch, materialId) {
  const coverage = batch.coverage?.[materialId] || {};
  const required = batch.requiredDepartments || [];
  const missing = required.filter(department => !coverage.feedbackByDepartment?.[department]);
  const completionBlocker = batch.status !== 'frozen' ? '请先冻结批次。'
    : missing.length ? `等待 ${missing.length} 个指定部门反馈。` : '';
  return { coverage, required, missing, completionBlocker };
}

export function batchFreezeBlockers(batch, state) {
  const blockers = [];
  const materialIds = activeBatchMaterialIds(batch);
  if (!materialIds.length) blockers.push('选入评审材料');
  for (const id of materialIds) {
    const material = state.materials.find(item => item.id === id);
    if (!material) {
      blockers.push('批次中的材料快照无法读取');
      continue;
    }
    const label = `${material.name}（${materialSource(material)}）`;
    if (material.status !== 'confirmed' && !material.batchVersion?.selectedAt) blockers.push(`请${material.sourceDepartment || '来源部门'}代表确认 ${label}`);
    if (material.themeId !== batch.themeId) blockers.push(`${label}的主题与本批次不一致`);
  }
  return blockers;
}
