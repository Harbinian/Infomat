import {activeBatchMaterialIds} from './batch-versions.js';
import {materialWalkEdits, projectWalkDocument, walkElement} from './walk-edits.js';
import {empty, escape as e} from './ui.js';

export function currentBatchQuestions(state, batch) {
  if (!batch) return [];
  const active = new Set(activeBatchMaterialIds(batch));
  return (state.stepReviewQuestions || []).filter(q => q.batchId === batch.id && active.has(q.materialId));
}

export function stepQuestionResponses(question, audit) {
  const answers = audit.filter(item => item.operation === 'walk.question.respond' && item.detail.questionId === question.id);
  const edit = audit.findLast(item => ['walk.edit','walk.create','walk.remove'].includes(item.operation) &&
    item.detail.materialId === question.materialId && item.detail.kind === 'step' && item.detail.index === question.index);
  const revision = edit?.id || '';
  const latest = new Map();
  for (const {detail} of answers) latest.set(detail.department, detail);
  const departments = [...latest.values()].map(d => {
    const stale = d.stepRevision !== revision;
    const pending = stale || d.outcome !== 'confirmed';
    return {name:d.department, pending, label:stale ? '步骤已修订，待复核' : pending ? '仍待核对' : '本部门已确认'};
  });
  return {answers, departments, pending:!departments.length || departments.some(d => d.pending)};
}

export function questionStep(question, material, document) {
  if (!document || question.sha256 !== material?.sha256) return;
  const node = walkElement(document, 'step', question.index);
  return node?.behavior_ref === question.elementRef ? node : undefined;
}

export function renderBatchQuestionList(c, batch) {
  if (!batch) return empty('请先选择评审批次');
  const questions = currentBatchQuestions(c.state, batch);
  if (!questions.length) return empty('本批次当前评审版没有登记待核对事项');
  const rows = [];
  for (const materialId of activeBatchMaterialIds(batch)) {
    const items = questions.filter(q => q.materialId === materialId).sort((a,b) => a.index - b.index);
    if (!items.length) continue;
    const material = c.state.materials.find(item => item.id === materialId);
    const original = c.documents.get(materialId)?.document;
    const document = original && projectWalkDocument(original, materialWalkEdits(c.state.audit, materialId));
    for (const q of items) {
      const node = questionStep(q, material, document);
      const responses = stepQuestionResponses(q, c.state.audit);
      const position = node ? document.behaviors.indexOf(node) + 1 : undefined;
      rows.push({q, material, node, position, responses, pending:!node || responses.pending, unavailable:!original});
    }
  }
  const filters = [
    {id:'all', label:'全部', rows},
    {id:'pending', label:'待核对', rows:rows.filter(row => row.pending)},
    {id:'answered', label:'已有答复', rows:rows.filter(row => row.responses.answers.length)}
  ];
  const selected = filters.find(f => f.id === c.view.questionFilter) || filters[0];
  const controls = filters.map(f => `<button type="button" data-question-filter="${f.id}" aria-pressed="${selected === f}">${f.label} ${f.rows.length}</button>`).join('');
  let materialId;
  const cards = selected.rows.map(({q, material, node, position, responses, unavailable}) => {
    const heading = q.materialId !== materialId ? `<h3 class="question-material">${e(material?.name || '材料待核对')}</h3>` : '';
    materialId = q.materialId;
    const step = node ? `第 ${position} 步 · ${e(node.behavior_name)}` : unavailable ? '材料暂未载入' : '原步骤已变更，位置待核对';
    const status = responses.departments.length
      ? responses.departments.map(d => `<span class="question-dept ${d.pending?'pending':'confirmed'}">${e(d.name)} · ${e(d.label)}</span>`).join('')
      : '<span class="question-dept pending">待核对 · 暂无部门答复</span>';
    return `${heading}<button type="button" class="question-row" data-question-jump="${e(q.id)}" ${node?'':'disabled'}><span class="question-step">${step}</span><strong>${e(q.prompt)}</strong><span class="question-status">${status}</span></button>`;
  }).join('');
  return `<div class="question-filters" role="group" aria-label="筛选批次核对事项">${controls}</div>${cards || empty(selected.id==='answered'?'本批次暂无部门答复':'当前答复中没有待核对项')}${rows.some(row=>row.unavailable)?'<button class="button small" data-action="retry-question-list">重新载入材料</button>':''}`;
}
