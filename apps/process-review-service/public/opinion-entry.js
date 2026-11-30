import { escape as e, options, dateTime, array, reviewIdentityName } from './ui.js';

export {quickOpinionTexts} from './opinion-handling.js';

export const entryFields = opinion => ({ entryMode: opinion.attribution?.mode || 'legacy_unrecorded', proposerDepartment: opinion.attribution?.mode === 'pmo_recorded' ? opinion.attribution.proposer.department : '' });
export const entryPayload = buffer => ({ entryMode: buffer.entryMode || 'self', ...(buffer.entryMode === 'pmo_recorded' ? { proposerDepartment: buffer.proposerDepartment || '' } : {}) });
const recordedProposer = a => a?.mode === 'pmo_recorded' ? a.proposer.name : '';
export const hasOpinionHistory = opinion => Boolean(opinion.history?.length || recordedProposer(opinion.attribution));

export function opinionProposerLabel(opinion, { historical = false } = {}) {
  const a = opinion.attribution;
  if (!a) return '旧版未记录';
  const name = a.mode === 'self'
    ? reviewIdentityName({id: a.recordedBy.id, name: a.proposer.name})
    : historical ? a.proposer.name : '';
  return [a.proposer.department, name].filter(Boolean).join(' / ');
}

export function opinionEntryLabel(opinion, userName, options = {}) {
  const a = opinion.attribution;
  const source = opinionProposerLabel(opinion, options);
  if (!a) return `提出方：${source} · 录入人：${userName(opinion.authorId)}（原账号记录）`;
  return `${a.mode === 'pmo_recorded' ? 'PMO代录' : '本人意见'} · 提出方：${source} · 录入人：${reviewIdentityName(a.recordedBy)}`;
}
export function renderEntryEditor(c) {
  const b = c.opinionBuffer(), mode = b.entryMode || 'self';
  const modes = [{ value: 'self', label: '本人意见' }, ...(c.role('pmo') ? [{ value: 'pmo_recorded', label: 'PMO代录意见' }] : [])];
  if (mode === 'legacy_unrecorded') modes.unshift({ value: mode, label: '旧版记录 · 提出方未记录' });
  const departments = Object.keys(c.state.organizationCatalog?.roles_by_department || {})
    .sort((left, right) => left.localeCompare(right, 'zh-CN'))
    .map(value => ({ value, label: value }));
  const selected = b.proposerDepartment || '';
  const saved = c.state.opinions.find(item => item.id === b.opinionId)?.attribution;
  const previousDepartment = saved?.mode === 'pmo_recorded' ? saved.proposer.department : '';
  if (previousDepartment && !departments.some(item => item.value === previousDepartment)) {
    departments.push({ value: previousDepartment, label: `${previousDepartment}（历史记录）` });
  }
  if (selected && !departments.some(item => item.value === selected)) {
    departments.push({ value: selected, label: `${selected}（请重新选择）`, disabled: true });
  }
  return `<div class="opinion-entry-fields">
    <label>录入方式<select id="opinion-entry-mode" data-opinion-entry="entryMode">${options(modes, mode, null)}</select></label>
    <p class="editor-context">当前录入身份：${e(c.userName(c.user.id))}</p>
    <div id="opinion-proposer-fields" ${mode !== 'pmo_recorded' ? 'hidden' : ''}>
      <label for="opinion-proposer-department">意见提出部门</label>
      <select id="opinion-proposer-department" data-opinion-entry="proposerDepartment">${options(departments, selected, '请选择部门')}</select>
      <p class="editor-context">代录只记录意见来源，确认和表决由相应人员办理。</p>
    </div>
  </div>`;
}
export function opinionHistoryText(opinion, userName) {
  const describe = record => `${opinionEntryLabel({ ...record, authorId: record.authorId || opinion.authorId }, userName, { historical: true })}\n${record.text ?? '未记录文本'}`;
  const original = opinion.originalEntry
    ? `首次录入 · ${dateTime(opinion.originalEntry.createdAt)}\n${describe(opinion.originalEntry)}`
    : '旧版未单独保存首次录入快照。' + (recordedProposer(opinion.attribution) ? `\n现存记录\n${describe(opinion)}` : '');
  const historical = (entry, side) => typeof entry[side] === 'object' && entry[side] !== null ? entry[side] : { text: entry[`${side}Text`] ?? (typeof entry[side] === 'string' ? entry[side] : '未记录文本') };
  return [original, ...array(opinion.history).map((entry, index) => `${index + 1}. 修改人：${userName(entry.actorId || entry.authorId || entry.by)} · ${dateTime(entry.at || entry.createdAt)}\n修改前：\n${describe(historical(entry,'before'))}\n修改后：\n${describe(historical(entry,'after'))}`)].join('\n\n');
}
