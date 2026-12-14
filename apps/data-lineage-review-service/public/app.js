import { bindCandidateBrowser } from '/candidates.js';
import { bindComparison } from '/comparison.js';
import { bindAuditViews } from '/audit-ui.js';
import { fieldLabel, tableLabel, referenceLabel, jsonReviewLabels, fieldSourceLocation, snapshotLink,
  reviewReferencePresentation } from '/field-presentation.js';
import { actions, roles, lineageInputs, recordState, noteComplete, notesComplete, createSubmissionId, selectionLabels,
  mergeReview, reviewPayload, matrixMatchesBase, onlyMasterDataChanged, masterDataSavedMessage, mapLink } from '/review-model.js';

const byId = id => document.getElementById(id);
const systemSelect = byId('system');
const tableSelect = byId('table');
const tableSearch = byId('table-search');
const editor = byId('editor');
const status = byId('status');
const save = byId('save');
const completion = byId('review-completed');
const masterDataControl = byId('review-master-data');
const catalogDialog = byId('catalog-dialog');
const catalogApply = byId('catalog-apply');
const reviewListToggle = byId('toggle-review-list');
const reviewListDialog = byId('review-list-dialog');
const tableFieldList = byId('table-field-list');
const tableFieldSearch = byId('table-field-search');
const tableFieldStatus = byId('table-field-status');
let navigationTable;
let selectedFieldId = '';
const progressSummary = byId('progress-summary');
const progressTitle = byId('progress-title');
const catalogSummary = byId('catalog-summary');
const batchBreakdown = byId('batch-breakdown');
const batchSearch = byId('batch-search');
const batchSelect = byId('collection-batch');
const batchStatus = byId('batch-status');
const batchTasks = byId('batch-tasks');
const batchResult = byId('batch-result');
const batchReport = byId('batch-report');
const nextTask = byId('next-task');
const editorState = byId('editor-state');
const candidateCurrent = byId('candidate-current');
const progressTable = byId('progress-table');
const progressRows = byId('progress-rows');
const lineageFields = byId('lineage-fields');
const lineageCount = byId('lineage-count');
const taskStates = { completed: '已确认', pending: '已收待确认', unreviewed: '未收集' };
const fieldStateLabels = { completed: '已确认', pending: '已收待确认', unreviewed: '未评审' };
const fieldReviewStates = new Map();
let fieldStateError = false;
const countFormat = new Intl.NumberFormat('zh-CN');
const percentFormat = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 });
const multipleAMessage = '此矩阵有历史多选的 A。请选一个岗位或清空后保存。';
const cells = {};
const drafts = new Map();
const positionDialog = byId('position-dialog');
const departmentFilter = byId('position-department');
const positionSearch = byId('position-search');
const currentPositions = new Map();
let catalog;
let active;
let picker;
let loading = 0;
let saving = false;
let conflict = null;
let conflictRecovery = false;
let completionIntent = null;
let progressLoading = 0;
let batchProgress;
let batchCounts;
let activeBatchId = '';
let tasks = [];
let taskGroups = [];
let flatBatchStatus = batchStatus.value;
const expandedTaskGroups = new Set();

const auditViews = bindAuditViews({ request });
const comparison = bindComparison({ request, getCatalog: () => catalog, positions: currentPositions, drafts,
  showNameReference: field => auditViews.showName(field),
  pickPositions: openPicker, openField, onSaved: refreshProgress });
byId('field-name-evidence').addEventListener('click', () => {
  const field = catalog?.fields.find(option => option.id === active?.id);
  if (field) auditViews.showName(field);
});
byId('open-comparison').addEventListener('click', () => {
  const field = catalog?.fields.find(option => option.id === active?.id);
  if (field && !saving) comparison.open(field);
});

const candidateBrowser = bindCandidateBrowser({
  request,
  getFields: () => catalog?.fields ?? [],
  compareTarget(id) {
    const field = catalog?.fields.find(option => option.id === id);
    if (field && !saving) comparison.open(field);
  },
  async openTarget(id) {
    const field = catalog?.fields.find(option => option.id === id);
    if (!field || saving) return;
    await openField(field);
    if (active?.id === id) byId('field-title').focus();
  },
});
candidateCurrent.addEventListener('click', () => {
  const field = catalog.fields.find(option => option.id === active?.id);
  if (field && !saving) {
    candidateBrowser.showField(field);
  }
});

function showTab(id, focus = false) {
  if (catalog?.responsibilityOnly) id = 'matrix-tab';
  for (const tab of document.querySelectorAll('[role="tab"]')) {
    const selected = tab.id === id;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    byId(tab.getAttribute('aria-controls')).hidden = !selected;
    if (selected && focus) tab.focus();
  }
  document.querySelector('.editor-scroll').scrollTop = 0;
}
const tabs = [...document.querySelectorAll('[role="tab"]')];
for (const tab of tabs) {
  tab.addEventListener('click', () => showTab(tab.id));
  tab.addEventListener('keydown', event => {
    const index = tabs.indexOf(tab);
    const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
      Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    showTab(tabs[next].id, true);
  });
}
for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => byId(button.dataset.close).close());
}
function openCatalog() {
  if (saving || comparison.isBusy || !catalog || catalogDialog.open) return;
  if (navigationTable) syncPicker(navigationTable);
  catalogApply.disabled = !tableSelect.value;
  catalogDialog.showModal();
}
byId('open-catalog').addEventListener('click', openCatalog);
byId('empty-open-catalog').addEventListener('click', openCatalog);
function setReviewListOpen(open) {
  if (open && !reviewListDialog.open) reviewListDialog.showModal();
  else if (!open && reviewListDialog.open) reviewListDialog.close();
  reviewListToggle.setAttribute('aria-expanded', String(open));
  reviewListToggle.textContent = open ? '收起评审清单' : '展开评审清单';
}
reviewListDialog.addEventListener('close', () => {
  reviewListToggle.setAttribute('aria-expanded', 'false');
  reviewListToggle.textContent = '展开评审清单';
});
reviewListToggle.addEventListener('click', () => setReviewListOpen(!reviewListDialog.open));
byId('close-review-list').addEventListener('click', () => setReviewListOpen(false));
byId('open-candidates').addEventListener('click', () => candidateBrowser.open());
byId('open-overview').addEventListener('click', () => {
  byId('overview-dialog').showModal();
  refreshProgress();
  if (!catalog?.responsibilityOnly) auditViews.refreshAudit();
});
byId('completion-hint').addEventListener('click', () => {
  showTab('lineage-tab');
  const inputs = [...lineageFields.querySelectorAll('textarea')];
  (inputs.find(input => !input.value.trim()) ?? inputs[0])?.focus();
});
catalogApply.addEventListener('click', () => {
  const table = catalog.fields.find(item => item.system === systemSelect.value && item.table === tableSelect.value);
  if (!table || saving || comparison.isBusy) return;
  catalogDialog.close();
  openTable(table);
});

for (const [action, label] of Object.entries(actions)) {
  const row = document.createElement('tr');
  const heading = document.createElement('th');
  heading.scope = 'row';
  heading.textContent = label;
  row.append(heading);
  cells[action] = {};
  for (const [role, roleLabel] of Object.entries(roles)) {
    const cell = document.createElement('td');
    const input = document.createElement('button');
    input.type = 'button';
    input.className = 'position-cell';
    input.setAttribute('aria-label', label + ' · ' + roleLabel);
    input.addEventListener('click', () => openPicker(action, role));
    cells[action][role] = input;
    cell.append(input);
    row.append(cell);
  }
  byId('grid').append(row);
}

function showResponsibilityHistory(id) {
  const container = byId('reference-list');
  const refresh = document.createElement('button');
  refresh.type = 'button';
  refresh.className = 'text-button';
  refresh.textContent = '查看历次修订';
  const list = document.createElement('div');
  list.setAttribute('aria-live', 'polite');
  refresh.addEventListener('click', async () => {
    refresh.disabled = true;
    try {
      const { history, jointHistory } = await request(pathFor(id) + '?history=1');
      list.replaceChildren();
      for (const [scope, revisions] of [['职责评审', history], ['原联合评审', jointHistory]]) {
        for (const row of revisions) {
          const detail = document.createElement('details');
          detail.className = 'reference-card';
          const title = document.createElement('summary');
          title.textContent = scope + ' · 第 ' + row.version + ' 版 · ' + (row.completed ? '已确认' : '待确认');
          const time = document.createElement('p');
          time.className = 'muted';
          time.textContent = row.savedAt;
          detail.append(title, time);
          for (const [action, label] of Object.entries(actions)) {
            const item = document.createElement('p');
            const assigned = Object.keys(roles).filter(role => row.matrix?.[action]?.[role]);
            item.textContent = label + '　' + (assigned.map(role => role + ' ' + row.matrix[action][role]).join('、') || '未填');
            detail.append(item);
          }
          list.append(detail);
        }
      }
      if (!list.childElementCount) list.textContent = '该字段尚无已保存的职责记录。';
      refresh.textContent = '刷新修订';
    } catch (error) {
      list.textContent = error.message;
      refresh.textContent = '重新读取修订';
    } finally {
      refresh.disabled = false;
    }
  });
  container.replaceChildren(refresh, list);
}

function renderLineage() {
  if (catalog.responsibilityOnly) return showResponsibilityHistory(active.id);
  const currentField = catalog.fields.find(field => field.id === active.id);
  const supplemental = (currentField?.contextReferences ?? []).filter(item => !active.references.some(reference => reference.id === item.id));
  byId('lineage-empty').hidden = active.references.length > 0;
  byId('lineage-tab-count').textContent = active.references.length || '—';
  const legend = document.createElement('legend');
  legend.className = 'sr-only';
  legend.textContent = '所选字段的血缘与取值记录';
  lineageFields.replaceChildren(legend, ...active.references.map(item => {
    const reference = reviewReferencePresentation(item, currentField);
    const section = document.createElement('section');
    section.className = 'lineage-card';
    const heading = document.createElement('h4');
    heading.textContent = item.id + ' · ' + reference.title;
    const source = document.createElement('p');
    source.className = 'source-inline';
    source.textContent = '父级参考 · ' + referenceLabel(reference.source, catalog.fields);
    const inputs = document.createElement('div');
    inputs.className = 'lineage-inputs';
    for (const [key, name] of Object.entries(lineageInputs)) {
      const label = document.createElement('label');
      const input = document.createElement('textarea');
      input.maxLength = 2000;
      input.placeholder = key === 'writeRule' ? '例如：在哪个业务动作发生时，由谁录入或从哪里取值…' : '例如：同步更新、保留当时值，或触发重新核对…';
      input.setAttribute('aria-label', item.id + ' · ' + name);
      input.value = active.lineageNotes[item.id][key];
      input.addEventListener('input', () => {
        active.lineageNotes = { ...active.lineageNotes, [item.id]: { ...active.lineageNotes[item.id], [key]: input.value } };
        markContentChanged();
        remember();
      });
      label.append(name, input);
      inputs.append(label);
    }
    section.append(heading, source, inputs);
    return section;
  }));
  byId('reference-list').replaceChildren(...[...active.references, ...supplemental].map(item => {
    const reference = reviewReferencePresentation(item, currentField);
    const card = document.createElement('section');
    card.className = 'reference-card';
    const id = document.createElement('p');
    id.className = 'reference-id';
    id.textContent = item.id + (supplemental.includes(item) ? ' · 补充证据（原评审范围保留）' : ' · 血缘线索');
    const heading = document.createElement('h4');
    heading.textContent = reference.title;
    const sourceLabel = document.createElement('p');
    sourceLabel.className = 'reference-label';
    sourceLabel.textContent = '父级字段或来源';
    const source = document.createElement('p');
    source.className = 'reference-source';
    source.textContent = referenceLabel(reference.source, catalog.fields);
    const evidence = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = '已有证据与取值线索';
    evidence.append(summary);
    for (const [label, value] of [['已有证据', item.evidence], ['写入线索', item.write], ['变更线索', item.change], ['样例目标', item.target]]) {
      if (!value) continue;
      const paragraph = document.createElement('p');
      paragraph.textContent = label + '：' + referenceLabel(value, catalog.fields);
      evidence.append(paragraph);
    }
    card.append(id, heading, sourceLabel, source, evidence);
    if (item.pending) {
      const label = document.createElement('p');
      label.className = 'reference-label';
      label.textContent = '待确认';
      const pending = document.createElement('p');
      pending.className = 'reference-pending';
      pending.textContent = referenceLabel(item.pending, catalog.fields);
      card.append(label, pending);
    }
    return card;
  }));
  if (currentField?.parentReference) {
    const origin = currentField.parentReference;
    const card = document.createElement('section');
    card.className = 'reference-card';
    const title = document.createElement('h4');
    title.textContent = '数据库视图列来源';
    const source = document.createElement('p');
    source.className = 'reference-source';
    source.textContent = referenceLabel(origin.table + '.' + origin.name, catalog.fields);
    const evidence = document.createElement('p');
    evidence.className = 'muted';
    evidence.textContent = origin.evidence;
    card.append(title, source, evidence);
    byId('reference-list').append(card);
  }
  if (currentField?.jsonKind) {
    const card = document.createElement('details');
    card.className = 'reference-card json-reference-card';
    const title = document.createElement('summary');
    title.textContent = 'JSON原始引用与动作声明';
    card.append(title);
    const note = document.createElement('p');
    note.textContent = '按本材料快照定位；声明、引用和实际业务流转分别核对。';
    card.append(note);
    for (const relation of currentField.jsonRelations ?? []) {
      const row = document.createElement('p');
      const relationLabel = {
        form_field_ref: '表单数据项引用逻辑模型属性', form_item_backref: '被表单数据项引用',
      }[relation.kind] || relation.title;
      row.textContent = relationLabel + '：' + relation.description;
      const target = catalog.fields.find(field => field.id === relation.targetFieldId);
      if (target) {
        const open = document.createElement('button');
        open.type = 'button'; open.className = 'text-button';
        open.textContent = '打开对应' + (jsonReviewLabels(target)?.item ?? '字段') + '「' + fieldLabel(target) + '」';
        open.addEventListener('click', () => { if (!saving) openField(target); });
        row.append(document.createElement('br'), open);
      }
      const pointer = document.createElement('small');
      pointer.textContent = relation.pointer;
      row.append(document.createElement('br'), pointer);
      card.append(row);
    }
    for (const action of currentField.behaviorLinks ?? []) {
      const row = document.createElement('p');
      const operation = {create:'创建',use:'使用',read:'读取',update:'更新',retire:'停用',delete:'删除'}[action.operation] || action.operation || '动作关系待核对';
      row.textContent = '动作声明：' + (action.behaviorName || '步骤引用待核对') + ' · ' + operation;
      card.append(row);
    }
    for (const source of currentField.objectSourceRelations ?? []) {
      const row = document.createElement('p');
      row.textContent = '对象来源声明：' + [source.source_department, source.source_process_name, source.source_behavior_name, source.source_data_name].filter(Boolean).join(' / ');
      card.append(row);
    }
    byId('reference-list').append(card);
  }
  if (!active.references.length && !supplemental.length && !currentField?.parentReference) {
    const empty = document.createElement('p');
    empty.className = 'empty-note';
    empty.textContent = '当前字段暂无血缘样例。可通过「查看同名参考」查找相关候选。';
    byId('reference-list').append(empty);
  }
}

function labels(values, action, role, state = active) {
  return selectionLabels(values, action, role, state, currentPositions);
}

function showCells() {
  for (const [action, row] of Object.entries(cells)) {
    for (const [role, input] of Object.entries(row)) {
      const value = labels(active.values, action, role);
      input.textContent = value || '选择岗位';
      input.classList.toggle('empty', !value);
      if (active.values[action][role] === null) input.textContent = '历史填写\n' + value;
      if (role === 'A' && active.values[action].A?.length > 1) input.textContent = '历史多选\n' + value;
    }
  }
}

function openPicker(action, role, context) {
  const state = context?.state ?? active;
  const value = state.values[action][role];
  const single = role === 'A';
  const historicalMultiple = single && value?.length > 1;
  picker = { action, role, state, apply: context?.apply, single, initial: value, needsChoice: value === null || historicalMultiple,
    selected: new Set(historicalMultiple ? [] : value ?? []) };
  byId('position-title').textContent = actions[action] + ' · ' + roles[role] + '｜选择岗位';
  byId('position-source').textContent = (context?.context ? context.context + ' · ' : '') + '组织与岗位快照 ' + catalog.positionCatalog.source.date;
  const legacy = byId('position-legacy');
  legacy.hidden = !picker.needsChoice;
  legacy.textContent = historicalMultiple ? '历史多选。请选择一个岗位或清空本格。\n' + labels(state.values, action, role, state)
    : value === null ? '历史填写：' + state.legacy[action][role] : '';
  departmentFilter.value = '';
  positionSearch.value = '';
  renderPositions();
  positionDialog.showModal();
}

function updatePositionCount() {
  byId('position-count').textContent = '已选 ' + picker.selected.size + ' 个岗位' + (picker.single ? '（最多 1 个）' : '');
  byId('position-apply').disabled = picker.needsChoice && picker.selected.size === 0;
}

function renderPositions() {
  const options = [...currentPositions.values()];
  for (const id of picker.initial ?? []) {
    if (!currentPositions.has(id) && picker.state.priorOptions.has(id)) options.push(picker.state.priorOptions.get(id));
  }
  const searchTerm = positionSearch.value.trim().toLowerCase();
  const matches = options.filter(option => (!departmentFilter.value || option.department === departmentFilter.value)
    && option.label.toLowerCase().includes(searchTerm));
  byId('position-list').replaceChildren(...matches.map(option => {
    const row = document.createElement('label');
    const input = document.createElement('input');
    input.type = picker.single ? 'radio' : 'checkbox';
    if (picker.single) input.name = 'position-choice';
    input.checked = picker.selected.has(option.id);
    input.addEventListener('change', () => {
      if (picker.single) picker.selected.clear();
      if (input.checked) picker.selected.add(option.id);
      else picker.selected.delete(option.id);
      updatePositionCount();
    });
    row.append(input, option.label + (currentPositions.has(option.id) ? '' : '（原目录）'));
    return row;
  }));
  if (!matches.length) {
    const hint = document.createElement('p');
    hint.textContent = '未找到匹配的岗位。';
    byId('position-list').append(hint);
  }
  updatePositionCount();
}

function applyPositions(ids) {
  if (picker.apply) {
    picker.apply(ids);
    positionDialog.close();
    return;
  }
  const { action, role } = picker;
  const changed = JSON.stringify(active.values[action][role]) !== JSON.stringify(ids);
  active.values = { ...active.values, [action]: { ...active.values[action], [role]: ids } };
  if (changed) markContentChanged();
  positionDialog.close();
  showCells();
  remember();
  if (status.textContent === multipleAMessage && !hasMultipleA()) status.textContent = '';
  if (conflict) describeConflict();
}

departmentFilter.addEventListener('change', renderPositions);
positionSearch.addEventListener('input', renderPositions);
byId('position-apply').addEventListener('click', () => applyPositions([...picker.selected]));
byId('position-clear').addEventListener('click', () => applyPositions([]));
byId('position-cancel').addEventListener('click', () => positionDialog.close());

function setOptions(select, placeholder, options, selected = '') {
  select.replaceChildren(new Option(placeholder, ''), ...options);
  select.value = selected;
  select.disabled = options.length === 0;
}

function filterOptions(select, options, query, label) {
  const selected = options.find(option => option.value === select.value);
  const keywords = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = options.filter(option => keywords.every(word =>
    (option.text + ' ' + (option.dataset.searchText ?? '')).toLowerCase().includes(word)));
  const placeholder = matches.length ? '请选择' + label : '未找到匹配的' + label;
  if (selected && !matches.includes(selected)) {
    matches.unshift(new Option(selected.text + '（当前选中）', selected.value));
  }
  setOptions(select, placeholder, matches, selected?.value);
}

function showTableOptions() {
  const system = systemSelect.value;
  tableSearch.disabled = !system;
  if (!system) return setOptions(tableSelect, '请先选择来源', []);
  const tables = new Map(catalog.fields.filter(field => field.system === system).map(field => [field.table, field]));
  filterOptions(tableSelect, [...tables].map(([table, field]) => {
    const option = new Option(tableLabel(field), table);
    option.dataset.searchText = [table, field.tableLabel].filter(Boolean).join(' ');
    return option;
  }), tableSearch.value, '表名');
}

function showTableFields(table = navigationTable) {
  if (!table || !catalog) return;
  const changedTable = navigationTable?.system !== table.system || navigationTable?.table !== table.table;
  navigationTable = { system: table.system, table: table.table, tableLabel: table.tableLabel, jsonKind: table.jsonKind };
  if (changedTable) tableFieldSearch.value = tableFieldStatus.value = '';
  tableFieldSearch.disabled = tableFieldStatus.disabled = false;
  const names = jsonReviewLabels(table);
  byId('table-field-source').textContent = table.system + ' · 当前' + (names?.container ?? '表单');
  byId('table-field-heading').textContent = tableLabel(table);
  byId('table-field-caption').textContent = '全部可评审' + (names?.item ?? '字段');
  const fields = catalog.fields.filter(item => item.system === table.system && item.table === table.table);
  const generated = item => Boolean(item.identity || item.computed || item.likelyGenerated);
  const ordered = [...fields.filter(item => !generated(item)), ...fields.filter(generated)];
  const keywords = tableFieldSearch.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const scope = tableFieldStatus.value;
  const visible = ordered.filter(item => (!scope || fieldReviewStates.get(item.id)?.status === scope) && keywords.every(word =>
    [fieldLabel(item), item.name, item.sourceLocation, fieldSourceLocation(item)].filter(Boolean).join(' ').toLowerCase().includes(word)));
  const focusedField = tableFieldList.contains(document.activeElement) ? document.activeElement.dataset.tableFieldId : null;
  const scrollTop = changedTable ? 0 : tableFieldList.scrollTop;
  tableFieldList.replaceChildren(...visible.map(item => {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.tableFieldId = item.id;
    button.setAttribute('aria-current', String(item.id === selectedFieldId));
    button.disabled = saving;
    const title = document.createElement('span');
    title.className = 'task-name';
    const name = document.createElement('span');
    name.className = 'field-list-name';
    name.textContent = fieldLabel(item);
    const badge = document.createElement('span');
    badge.className = 'field-review-state';
    const masterDataBadge = document.createElement('span');
    masterDataBadge.className = 'master-data-badge';
    masterDataBadge.textContent = '主数据待认定';
    masterDataBadge.hidden = true;
    title.append(name, masterDataBadge, badge);
    button.append(title);
    const labels = [];
    if (item.primaryKeyOrdinal) labels.push('主键');
    if (item.identity) labels.push('自增');
    if (item.computed) labels.push('计算列');
    if (item.likelyGenerated && !item.identity && !item.computed) labels.push('系统生成待核对');
    if (item.usageStatus === 'unknown') labels.push('使用情况待核查');
    if (item.sourceLocation) labels.push(fieldSourceLocation(item));
    if (labels.length) {
      const location = document.createElement('span');
      location.className = 'task-table';
      location.textContent = labels.join(' · ');
      button.append(location);
    }
    const draft = document.createElement('small');
    draft.className = 'draft-mark';
    draft.textContent = '未保存';
    draft.hidden = !drafts.has(item.id);
    button.append(draft);
    button.addEventListener('click', () => enterTask(item));
    row.append(button);
    return row;
  }));
  updateVisibleFieldStates();
  tableFieldList.scrollTop = scrollTop;
  const empty = byId('table-field-empty');
  empty.hidden = visible.length > 0;
  const unknownStates = scope && fields.some(item => !fieldReviewStates.has(item.id));
  empty.textContent = !fields.length ? '当前表单没有纳入本轮评审的字段。'
    : unknownStates ? (fieldStateError ? '评审状态尚未完整读取，请刷新状态后筛选。' : '正在读取评审状态，请稍候。')
    : '没有符合条件的字段，请调整评审状态或搜索。';
  byId('table-field-count').textContent = keywords.length || scope
    ? '显示 ' + visible.length + ' / ' + fields.length + ' 个字段'
    : '共 ' + fields.length + ' 个字段';
  byId('table-field-filter-note').hidden = !selectedFieldId || visible.some(item => item.id === selectedFieldId);
  if (focusedField && !saving) {
    const button = [...tableFieldList.querySelectorAll('button')].find(item => item.dataset.tableFieldId === focusedField);
    (button ?? tableFieldSearch).focus({ preventScroll: true });
  }
}

function mergeFieldReviewState(id, state) {
  const previous = fieldReviewStates.get(id);
  if (!previous || state.version >= previous.version) fieldReviewStates.set(id, state);
}

function rememberSavedFieldState(id, record) {
  mergeFieldReviewState(id, { status: record?.completed === true ? 'completed' : record?.matrix ? 'pending' : 'unreviewed',
    version: record?.version ?? 0, masterData: record?.masterData === true });
  updateTableFieldStates();
}

function updateTableFieldStates() {
  if (tableFieldStatus.value && navigationTable) showTableFields();
  else updateVisibleFieldStates();
}

function updateVisibleFieldStates() {
  for (const button of tableFieldList.querySelectorAll('button')) {
    button.disabled = saving;
    const id = button.dataset.tableFieldId;
    button.querySelector('.draft-mark').hidden = !drafts.has(id);
    const state = fieldReviewStates.get(id);
    const badge = button.querySelector('.field-review-state');
    badge.dataset.state = state?.status ?? 'unknown';
    badge.textContent = fieldStateLabels[state?.status] ?? (fieldStateError ? '状态读取失败' : '状态读取中');
    button.querySelector('.master-data-badge').hidden = state?.masterData !== true;
  }
}
tableFieldSearch.addEventListener('input', () => showTableFields());
tableFieldStatus.addEventListener('change', () => {
  tableFieldList.scrollTop = 0;
  showTableFields();
});
byId('refresh-field-states').addEventListener('click', refreshProgress);

async function request(path, options) {
  const requestOptions = { ...options };
  if (typeof AbortSignal?.timeout === 'function') requestOptions.signal = AbortSignal.timeout(20000);
  let response;
  try {
    response = await fetch(path, requestOptions);
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new Error('读取超时，请稍后重试。');
    }
    throw new Error('网络连接失败，请确认评审服务可用后重试。');
  }
  let data = null;
  try {
    data = await response.json();
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new Error('读取超时，请稍后重试。');
    data = null;
  }
  if (!response.ok) {
    const error = new Error(data?.message || '评审服务返回异常（HTTP ' + response.status + '），请稍后重试。');
    error.status = response.status;
    throw error;
  }
  if (!data) throw new Error('评审服务返回了无法识别的内容，请刷新页面后重试。');
  return data;
}

async function refreshProgress() {
  const ticket = ++progressLoading;
  byId('refresh-field-states').disabled = true;
  byId('field-state-message').textContent = '正在刷新评审状态…';
  try {
    const { total, systems, batch, batches, usage, fieldStates } = await request('/api/progress');
    if (ticket !== progressLoading) return;
    if (!fieldStates || typeof fieldStates !== 'object' || Array.isArray(fieldStates) ||
      Object.values(fieldStates).some(state => !Object.hasOwn(fieldStateLabels, state?.status) ||
        !Number.isInteger(state.version) || state.version < 0)) throw new Error('Invalid field review states');
    for (const [id, state] of Object.entries(fieldStates)) mergeFieldReviewState(id, state);
    fieldStateError = false;
    updateTableFieldStates();
    byId('field-state-message').textContent = '评审状态按已保存记录显示。';
    batchCounts = batches ?? { 'outline-revision': batch };
    const remaining = total.total - total.completed;
    catalogSummary.textContent = '已完成 ' + countFormat.format(total.completed) + ' / ' +
      countFormat.format(total.total) + '（' + percentFormat.format(total.total ? total.completed / total.total : 0) +
      '） · 待完成 ' + countFormat.format(remaining) + (usage ?
        ' · 全表为空已排除 ' + countFormat.format(usage.excluded) + ' · 使用情况待核查 ' + countFormat.format(usage.unknown) : '');
    updateBatchProgress();
    progressRows.replaceChildren(...systems.map(system => {
      const row = document.createElement('tr');
      const heading = document.createElement('th');
      heading.scope = 'row';
      heading.textContent = system.system;
      row.append(heading);
      const counts = [system.total, system.completed, system.pending, system.unreviewed, system.total - system.completed];
      const values = counts.map(count => countFormat.format(count));
      values.push(percentFormat.format(system.total ? system.completed / system.total : 0));
      for (const value of values) row.insertCell().textContent = value;
      return row;
    }));
    progressTable.hidden = false;
  } catch {
    if (ticket !== progressLoading) return;
    progressSummary.textContent = '统计读取失败，请打开收集概览重试';
    batchBreakdown.textContent = '暂时无法读取当前批次统计。';
    catalogSummary.textContent = '';
    progressTable.hidden = true;
    fieldStateError = true;
    updateTableFieldStates();
    byId('field-state-message').textContent = fieldReviewStates.size
      ? '状态刷新失败，保留已读取状态。请刷新状态重试。' : '评审状态读取失败，请刷新状态重试。';
  } finally {
    if (ticket === progressLoading) byId('refresh-field-states').disabled = false;
  }
}

function updateBatchProgress() {
  batchProgress = batchCounts?.[activeBatchId];
  if (batchProgress) {
    const { completed, total, pending, unreviewed, lineagePending } = batchProgress;
    progressSummary.textContent = '已确认 ' + completed + ' / ' + total + ' · 待完成 ' + (total - completed);
    const percent = total ? Math.round(completed / total * 100) : 0;
    byId('batch-meter').setAttribute('aria-valuenow', String(percent));
    byId('batch-meter').firstElementChild.style.width = percent + '%';
    byId('batch-counts').replaceChildren(...[['未收集', unreviewed], ['待确认', pending], ['已确认', completed]].map(([label, count]) => {
      const span = document.createElement('span');
      const number = document.createElement('b');
      number.textContent = count;
      span.append(number, label);
      return span;
    }));
    const details = lineagePending === undefined ? '' : '（待补血缘 ' + lineagePending + '，记录齐待确认 ' +
      (pending - lineagePending) + '）';
    const batchName = catalog?.collection?.batches?.find(batch => batch.id === activeBatchId)?.name;
    batchBreakdown.textContent = (batchName ? '「' + batchName + '」' : '') + '应收 ' + total + ' · 已收待确认 ' +
      pending + details + ' · 未收 ' + unreviewed + '。按目标字段计数，父级供核对。';
    if (lineagePending !== undefined) {
      batchReport.href = '/api/collection-batches/' + encodeURIComponent(activeBatchId) + '/report.csv';
      batchReport.hidden = false;
    }
  } else {
    progressSummary.textContent = activeBatchId ? '正在读取清单进度…' : '';
    batchBreakdown.textContent = activeBatchId ? '所选清单进度暂不可用。' : '未选择评审清单；可点击「从全部表单选择」开始评审。';
    byId('batch-meter').setAttribute('aria-valuenow', '0');
    byId('batch-meter').firstElementChild.style.width = '0%';
    byId('batch-counts').replaceChildren();
  }
  showBatchTasks();
  if (active) updateSaveButton();
}

function chooseBatch(id) {
  const batch = catalog.collection.batches.find(option => option.id === id);
  if (id && !batch) return;
  const wasGrouped = taskGroups.length > 0;
  activeBatchId = batch?.id ?? '';
  taskGroups = batch?.groups ?? [];
  if (taskGroups.length && !wasGrouped) {
    flatBatchStatus = batchStatus.value;
    batchStatus.value = '';
  } else if (!taskGroups.length && wasGrouped) {
    batchStatus.value = flatBatchStatus;
  }
  reviewListDialog.classList.toggle('review-list-dialog--grouped', taskGroups.length > 0);
  batchSelect.value = activeBatchId;
  progressTitle.textContent = batch ? batchCaption(batch) : '';
  byId('review-list-empty').hidden = Boolean(batch);
  byId('batch-details').hidden = byId('review-list-tasks').hidden = !batch;
  batchReport.hidden = !batch;
  if (batch) batchReport.href = '/api/collection-batches/' + encodeURIComponent(id) + '/report.csv';
  else batchReport.removeAttribute('href');
  const scope = new Set(batch?.fieldIds ?? []);
  tasks = catalog.fields.filter(field => scope.has(field.id));
  if (taskGroups.length) {
    const byId = new Map(tasks.map(field => [field.id, field]));
    tasks = batch.fieldIds.map(fieldId => byId.get(fieldId));
  }
  updateBatchProgress();
}

function batchCaption(batch) {
  return batch.name + (batch.id === 'outline-revision' ? '（样例）' : '');
}

function showBatchTasks() {
  if (!catalog) return;
  const keywords = batchSearch.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const scope = batchStatus.value;
  const visible = tasks.filter(field => {
    const state = batchProgress?.tasks?.[field.id];
    const label = (field.table + '.' + field.name + ' ' + fieldLabel(field) + ' ' + tableLabel(field)).toLowerCase();
    const missing = batchProgress?.missingLineage?.[field.id];
    const matchesStatus = !scope || scope === state || (scope === 'open' && state !== 'completed') ||
      (scope === 'lineage_pending' && missing) ||
      (scope === 'confirmation_pending' && state === 'pending' && !missing && batchProgress.missingLineage);
    return matchesStatus && keywords.every(keyword => label.includes(keyword));
  });
  const focusedTask = document.activeElement?.dataset.taskId;
  const focusedGroup = document.activeElement?.dataset.taskGroupId;
  const entries = visible.map(field => {
    const state = taskStates[batchProgress?.tasks?.[field.id]] ?? '进度待读取';
    const missing = batchProgress?.missingLineage?.[field.id];
    const item = document.createElement('li');
    const button = document.createElement('button');
    const title = document.createElement('span');
    title.className = 'task-name';
    const table = document.createElement('span');
    table.className = 'task-table';
    const dot = document.createElement('span');
    dot.className = 'task-dot ' + (batchProgress?.tasks?.[field.id] ?? 'unreviewed');
    dot.setAttribute('aria-hidden', 'true');
    const badge = document.createElement('small');
    button.type = 'button';
    button.disabled = saving;
    button.dataset.taskId = field.id;
    button.setAttribute('aria-current', String(field.id === active?.id));
    title.append(fieldLabel(field), dot);
    table.textContent = tableLabel(field);
    badge.textContent = state + (missing ? ' · ' + missing + ' 条血缘待补' : '') +
      (drafts.has(field.id) ? ' · 未保存' : '');
    badge.classList.toggle('draft-mark', drafts.has(field.id));
    button.append(title);
    if (!taskGroups.length) button.append(table);
    button.append(badge);
    button.addEventListener('click', () => enterTask(field));
    item.append(button);
    return item;
  });
  if (taskGroups.length) {
    const byId = new Map(visible.map((field, index) => [field.id, entries[index]]));
    const filtered = Boolean(keywords.length || scope);
    const groups = taskGroups.flatMap(group => {
      const matches = group.fieldIds.filter(id => byId.has(id));
      if (!matches.length) return [];
      const item = document.createElement('li');
      item.className = 'batch-task-group';
      const details = document.createElement('details');
      details.open = filtered || expandedTaskGroups.has(group.id);
      const summary = document.createElement('summary');
      summary.dataset.taskGroupId = group.id;
      const name = document.createElement('span');
      name.textContent = group.name;
      const counts = document.createElement('small');
      const completed = group.fieldIds.filter(id => batchProgress?.tasks?.[id] === 'completed').length;
      const fieldCount = filtered ? matches.length + ' / ' + group.fieldIds.length : group.fieldIds.length;
      counts.textContent = fieldCount + ' 个字段' + (batchProgress ? ' · 已确认 ' + completed : '');
      summary.append(name, counts);
      const list = document.createElement('ul');
      list.append(...matches.map(id => byId.get(id)));
      details.append(summary, list);
      details.addEventListener('toggle', () => {
        if (filtered || !details.isConnected) return;
        if (details.open) expandedTaskGroups.add(group.id);
        else expandedTaskGroups.delete(group.id);
      });
      item.append(details);
      return [item];
    });
    batchTasks.replaceChildren(...groups);
  } else {
    batchTasks.replaceChildren(...entries);
  }
  batchResult.textContent = visible.length ? '显示 ' + visible.length + ' / ' + tasks.length + ' 项' : '没有匹配的任务。';
  if (focusedTask && !saving) {
    const focused = entries.find(item => item.firstChild.dataset.taskId === focusedTask)?.firstChild;
    (focused ?? batchStatus).focus({ preventScroll: true });
  } else if (focusedGroup) {
    const summary = [...batchTasks.querySelectorAll('summary')].find(item => item.dataset.taskGroupId === focusedGroup);
    (summary ?? batchStatus).focus({ preventScroll: true });
  }
}

async function enterTask(field) {
  if (!field || saving) return;
  if (reviewListDialog.open) setReviewListOpen(false);
  await openField(field);
  if (active?.id === field.id) byId('field-title').focus();
}

function nextPendingTask() {
  if (!active || !batchProgress) return;
  const index = tasks.findIndex(field => field.id === active.id);
  if (index < 0) return;
  const otherTasks = [...tasks.slice(index + 1), ...tasks.slice(0, index)];
  return otherTasks.find(field => batchProgress.tasks[field.id] !== 'completed');
}

batchSearch.addEventListener('input', showBatchTasks);
batchStatus.addEventListener('change', showBatchTasks);
batchSelect.addEventListener('change', () => {
  batchSearch.value = '';
  chooseBatch(batchSelect.value);
});
nextTask.addEventListener('click', () => enterTask(nextPendingTask()));

function pathFor(id) {
  return '/api/fields/' + encodeURIComponent(id) + '/matrix';
}

function updateTopicLinks(field) {
  if (!catalog?.responsibilityOnly) return;
  byId('map-trace').href = mapLink(catalog, '/trace', field?.id);
  byId('population-analysis').href = snapshotLink(field);
}

function setActive(id, record, draft) {
  const references = catalog.collection.tasks[id] ?? [];
  const state = recordState(record, references);
  const completed = record?.completed === true && notesComplete(state.lineageNotes);
  active = { id, version: record?.version ?? 0, base: state.values, baseCompleted: completed,
    completed, references, baseLineageNotes: state.lineageNotes, ...state, ...draft };
  completionIntent = draft ? (draft.completionIntent ?? null) : null;
  showCells();
  renderLineage();
  editor.hidden = false;
  byId('editor-empty').hidden = true;
  byId('load-message').textContent = '';
  const field = catalog.fields.find(option => option.id === id);
  byId('field-title').textContent = fieldLabel(field);
  updateTopicLinks(field);
  byId('field-space').hidden = false;
  byId('field-space').href = mapLink(catalog, '/architecture', field.id);
  byId('field-trace').href = mapLink(catalog, '/trace', field.id);
  byId('field-trace').hidden = false;
  byId('field-context').textContent = field.system + ' / ' + tableLabel(field);
  byId('field-description').textContent = [field.usageStatus === 'unknown' ? '使用情况待核查' : '',
    field.usageStatus === 'offline_unconfirmed' ? '线下提交 · 使用情况待确认 · '+field.sourceLocation+' · '+field.extractionStatus : '',
    field.usageStatus === 'json_unconfirmed' ? [jsonReviewLabels(field)?.item, '实际载体及业务属性待确认', fieldSourceLocation(field)].filter(Boolean).join(' · ') : '',
    field.jsonKind === 'form_item' ? ({current_state:'现状材料',proposed_design:'拟议设计',to_be:'拟议设计'}[field.formDesignState] || '现状或设计属性待核对') : '',
    field.labelSource ? '名称依据 · ' + field.labelSource : ''].filter(Boolean).join(' · ');
  byId('open-comparison').hidden = false;
  byId('field-name-evidence').hidden = !field.labelSource;
  byId('open-comparison').textContent = '同名对照（' + catalog.fields.filter(option => option.name === field.name).length + '）';
  byId('reference-list').scrollTop = 0;
  showTableFields(field);
  showBatchTasks();
  updateSaveButton();
  status.textContent = hasMultipleA() && draft && !onlyMasterDataChanged(active) ? multipleAMessage :
    draft ? '已恢复该字段未保存的填写' : active.version ? '当前记录已保存' :
    record?.legacyVersion ? '已载入原联合评审第 ' + record.legacyVersion + ' 版岗位，请单独确认职责。' : '';
}

async function selectField(id) {
  updateTopicLinks();
  byId('excluded-field').hidden = true;
  const ticket = ++loading;
  selectedFieldId = id || '';
  active = null;
  conflict = null;
  conflictRecovery = false;
  byId('conflict').hidden = true;
  editor.hidden = true;
  byId('editor-empty').hidden = false;
  editorState.hidden = true;
  candidateCurrent.hidden = true;
  byId('open-comparison').hidden = true;
  byId('field-name-evidence').hidden = true;
  byId('field-trace').hidden = true;
  byId('field-space').hidden = true;
  save.disabled = true;
  showTab('matrix-tab');
  status.textContent = '';
  if (!id) {
    showTableFields();
    showBatchTasks();
    byId('field-context').textContent = navigationTable.system + ' / ' + tableLabel(navigationTable);
    byId('field-title').textContent = '选择要评审的字段';
    byId('field-description').textContent = '';
    byId('editor-empty-title').textContent = '请从左侧选择字段';
    byId('editor-empty-description').textContent = catalog.responsibilityOnly ? '点击左侧字段，填写职责矩阵。' : '左侧已列出当前表单的字段。点击字段后填写职责矩阵或核对血缘。';
    byId('load-message').textContent = '';
    return;
  }
  const draft = drafts.get(id);
  const field = catalog.fields.find(field => field.id === id);
  byId('field-context').textContent = field.system + ' / ' + tableLabel(field);
  byId('field-title').textContent = fieldLabel(field);
  byId('field-description').textContent = '';
  byId('editor-empty-title').textContent = '正在读取字段评审';
  byId('editor-empty-description').textContent = catalog.responsibilityOnly ? '读取完成后可填写职责矩阵。' : '读取完成后可填写职责矩阵或核对血缘。';
  if (draft && (catalog.responsibilityOnly || !field.jsonKind || field.jsonRelations)) return setActive(id, null, draft);
  byId('load-message').textContent = '正在读取记录…';
  try {
    const { review, jsonEvidence } = await request(pathFor(id));
    if (ticket === loading) {
      if (jsonEvidence) Object.assign(field, jsonEvidence);
      rememberSavedFieldState(id, review);
      setActive(id, review, draft);
    }
  } catch (error) {
    if (ticket !== loading) return;
    if (draft) {
      setActive(id, null, draft);
      status.textContent = '未保存填写已保留；原始引用读取失败，请重新选择该字段后重试。';
      return;
    }
    byId('load-message').textContent = (error.message || '读取失败。') + ' 请重新选定字段。';
    byId('editor-empty-title').textContent = '字段评审读取失败';
  }
}

systemSelect.addEventListener('change', () => {
  tableSearch.value = '';
  tableSelect.value = '';
  showTableOptions();
  catalogApply.disabled = true;
});
tableSelect.addEventListener('change', () => {
  catalogApply.disabled = !tableSelect.value;
});
tableSearch.addEventListener('input', showTableOptions);

function hasMultipleA() {
  return Object.values(active.values).some(row => row.A?.length > 1);
}

function updateSaveButton() {
  const dirty = drafts.has(active.id);
  const collected = Object.values(active.lineageNotes).filter(noteComplete).length;
  const currentState = active.baseCompleted ? '已确认' : active.hasReview ? '已收待确认' : '未收';
  editorState.textContent = currentState + (dirty ? ' · 有未保存修改' : '');
  editorState.dataset.state = dirty ? 'dirty' : active.baseCompleted ? 'completed' : 'pending';
  editorState.hidden = false;
  candidateCurrent.hidden = catalog.responsibilityOnly === true;
  candidateCurrent.disabled = saving;
  byId('open-comparison').disabled = saving;
  lineageCount.textContent = '已填 ' + collected + ' / ' + active.references.length + ' 条';
  const missing = active.references.length - collected;
  byId('completion-hint').hidden = !missing;
  byId('completion-hint').textContent = '还需补齐 ' + missing + ' 条血缘记录，去填写 →';
  if (!status.textContent) status.textContent = dirty ? '修改尚未保存' : active.version ? '当前记录已保存' : '';
  masterDataControl.checked = active.masterData;
  masterDataControl.disabled = saving;
  completion.checked = active.completed;
  completion.disabled = saving || collected < active.references.length;
  completion.title = completion.disabled && !saving ? '请先填写每条血缘的写入时点和上游变更后的处理。' : '';
  nextTask.hidden = !tasks.some(field => field.id === active.id);
  nextTask.disabled = saving || dirty || !nextPendingTask();
  nextTask.title = dirty ? '请先保存。也可从任务列表切换，本页草稿会保留。' : '';
  save.disabled = saving || Boolean(conflict) || conflictRecovery || !dirty ||
    (hasMultipleA() && !onlyMasterDataChanged(active));
}

function markContentChanged() {
  const unchanged = matrixMatchesBase(active);
  if (unchanged) active.completed = completionIntent ?? active.baseCompleted;
  else active.completed = false;
}

function remember() {
  const { id, references, ...state } = active;
  const { values, completed, lineageNotes, masterData } = state;
  const serialized = JSON.stringify(values);
  const serializedNotes = JSON.stringify(lineageNotes);
  if (matrixMatchesBase(state) && completed === state.baseCompleted && masterData === state.baseMasterData) {
    drafts.delete(id);
  } else {
    const previous = drafts.get(id);
    const submissionId = previous && JSON.stringify(previous.values) === serialized && previous.completed === completed &&
      JSON.stringify(previous.lineageNotes) === serializedNotes && previous.masterData === masterData
      ? previous.submissionId : createSubmissionId();
    drafts.set(id, { ...state, submissionId, completionIntent });
  }
  if (!drafts.has(id)) completionIntent = null;
  updateSaveButton();
  status.textContent = drafts.has(active.id) ? '修改尚未保存' : active.version ? '当前记录已保存' : '';
  showBatchTasks();
  if (conflict) describeConflict();
  updateTableFieldStates();
}

completion.addEventListener('change', () => {
  active.completed = completion.checked;
  completionIntent = completion.checked;
  remember();
});

masterDataControl.addEventListener('change', () => {
  active.masterData = masterDataControl.checked;
  remember();
});

function mergeDraft(latest) {
  return mergeReview(active, latest, currentPositions);
}

function describeConflict() {
  const { lines } = mergeDraft(conflict);
  byId('differences').textContent = ['其他窗口已保存新版本。核对后可把本次修改合并到最新版本。', ...lines].join('\n');
}

function showConflictMerge(latest) {
  conflict = latest;
  conflictRecovery = false;
  byId('conflict-retry').hidden = true;
  byId('rebase').hidden = false;
  describeConflict();
  byId('conflict').hidden = false;
  byId('conflict').scrollIntoView({ block: 'nearest' });
  status.textContent = '已读取最新记录，请核对差异后合并。';
  refreshProgress();
}

function showConflictRecovery(message) {
  conflictRecovery = true;
  byId('differences').textContent = message;
  byId('conflict-retry').hidden = false;
  byId('rebase').hidden = true;
  byId('conflict').hidden = false;
  byId('conflict').scrollIntoView({ block: 'nearest' });
  status.textContent = message;
  updateSaveButton();
}

async function refreshLatestConflict() {
  if (!active) return;
  const fieldId = active.id;
  const version = active.version;
  const ticket = loading;
  status.textContent = '正在读取最新记录…';
  const latest = await request(pathFor(fieldId)).catch(() => null);
  if (ticket !== loading || active?.id !== fieldId) return;
  if (latest === null) {
    showConflictRecovery('其他窗口可能已保存新版本，但读取最新记录失败。本次填写仍保留在页面上，可重试读取或刷新页面。');
    return;
  }
  if (latest.review?.version > version) {
    showConflictMerge(latest.review);
    return;
  }
  conflictRecovery = false;
  conflict = null;
  byId('conflict').hidden = true;
  byId('rebase').hidden = false;
  byId('conflict-retry').hidden = true;
  status.textContent = '未发现可合并的新版本。如评审清单或岗位已在后台更新，请刷新页面后重新核对；本次填写仍保留在页面上。';
  updateSaveButton();
}

byId('conflict-retry').addEventListener('click', async () => {
  const button = byId('conflict-retry');
  button.disabled = true;
  try {
    await refreshLatestConflict();
  } catch (error) {
    status.textContent = error.message || '读取最新记录失败，请重试。';
  } finally {
    button.disabled = false;
  }
});

byId('rebase').addEventListener('click', () => {
  const markerOnly = onlyMasterDataChanged(active);
  const { merged, mergedNotes, masterData, state } = mergeDraft(conflict);
  active.version = conflict.version;
  active.base = state.values;
  active.baseCompleted = conflict.completed === true && notesComplete(state.lineageNotes);
  active.completed = markerOnly ? active.baseCompleted : false;
  active.hasReview = state.hasReview;
  active.baseMasterData = state.baseMasterData;
  active.masterData = masterData;
  active.legacy = state.legacy;
  active.priorOptions = new Map([...active.priorOptions, ...state.priorOptions]);
  active.values = merged;
  active.baseLineageNotes = state.lineageNotes;
  active.lineageNotes = mergedNotes;
  drafts.delete(active.id);
  conflict = null;
  conflictRecovery = false;
  completionIntent = null;
  byId('conflict').hidden = true;
  showCells();
  renderLineage();
  remember();
  status.textContent = hasMultipleA() ? multipleAMessage : '已合并本次填写。请重新核对矩阵及完成状态。';
});

editor.addEventListener('submit', async event => {
  event.preventDefault();
  if (!active || saving || conflict || conflictRecovery) return;
  const draft = drafts.get(active.id);
  if (!draft) return;
  const markerOnly = onlyMasterDataChanged(draft);
  if (hasMultipleA() && !markerOnly) return;
  const field = catalog.fields.find(item => item.id === active.id);
  saving = true;
  candidateBrowser.setBusy(true);
  candidateCurrent.disabled = true;
  masterDataControl.disabled = completion.disabled = nextTask.disabled = true;
  batchSearch.disabled = batchStatus.disabled = batchSelect.disabled = lineageFields.disabled = true;
  showBatchTasks();
  updateTableFieldStates();
  tableSearch.disabled = true;
  systemSelect.disabled = tableSelect.disabled = byId('matrix').disabled = save.disabled = true;
  status.textContent = '正在保存。';
  try {
    const { review } = await request(pathFor(active.id), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reviewPayload(field, catalog, draft, active.references)),
    });
    drafts.delete(active.id);
    rememberSavedFieldState(active.id, review);
    setActive(active.id, review);
    status.textContent = markerOnly ? masterDataSavedMessage(review) :
      review.completed ? '已保存，已计入完成' : '已保存，待现场确认';
    refreshProgress();
  } catch (error) {
    status.textContent = error.message || '保存失败，本次填写已保留。';
    if (error.status === 409) {
      const latest = await request(pathFor(active.id)).catch(() => null);
      if (latest === null) {
        showConflictRecovery('其他窗口可能已保存新版本，但读取最新记录失败。本次填写仍保留在页面上，可重试读取或刷新页面。');
      } else if (latest.review?.version > active.version) {
        showConflictMerge(latest.review);
      } else {
        byId('conflict').hidden = true;
        status.textContent = error.message +
          ' 本次填写仍保留在页面上；如评审清单或岗位已在后台更新，请刷新页面后重新核对。';
      }
    }
  } finally {
    saving = false;
    candidateBrowser.setBusy(false);
    lineageFields.disabled = false;
    batchSearch.disabled = batchStatus.disabled = batchSelect.disabled = false;
    showBatchTasks();
    updateTableFieldStates();
    tableSearch.disabled = false;
    systemSelect.disabled = tableSelect.disabled = byId('matrix').disabled = false;
    showTableOptions();
    updateSaveButton();
  }
});

window.addEventListener('beforeunload', event => {
  if (drafts.size) event.preventDefault();
});
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    if (document.querySelector('dialog[open]')) return;
    if (comparison.isOpen) comparison.saveAll();
    else if (!save.disabled && active) editor.requestSubmit();
  }
});
function syncPicker(table) {
  systemSelect.value = table.system;
  tableSearch.value = '';
  showTableOptions();
  tableSelect.value = table.table;
}
function openTable(table) {
  if (saving || !comparison.hide()) return;
  tableFieldSearch.value = tableFieldStatus.value = '';
  showTableFields(table);
  selectField('');
  refreshProgress();
  (tableFieldList.querySelector('button') ?? tableFieldSearch).focus();
}
function openField(field) {
  if (saving) return;
  if (!comparison.hide()) return;
  byId('excluded-field').hidden = true;
  syncPicker(field);
  selectedFieldId = field.id;
  showTableFields(field);
  return selectField(field.id);
}

refreshProgress();
let catalogLoading = false;

function useResponsibilityWorkspace(data) {
  document.title = '字段职责评审 | Infomat';
  document.body.classList.add('responsibility-mode');
  byId('responsibility-navigation').hidden = false;
  byId('responsibility-tools').append(byId('open-catalog'), reviewListToggle, byId('open-overview'));
  byId('open-overview').textContent = '职责评审进度';
  byId('open-catalog').textContent = '选择表单';
  byId('map-home').href = mapLink(data, '/');
  updateTopicLinks();
  document.querySelector('header.top').replaceChildren(document.createTextNode('工作空间　/　字段职责评审'));
  completion.parentNode.lastChild.textContent = '确认本字段职责';
  masterDataControl.parentNode.hidden = true;
  byId('lineage-tab').hidden = true;
  const inspector = document.querySelector('.reference-rail');
  inspector.setAttribute('aria-label', '职责评审修订');
  inspector.querySelector('.eyebrow').hidden = true;
  inspector.querySelector('h3').textContent = '评审修订';
  inspector.querySelector('.muted').textContent = '按字段查看职责记录与原联合评审记录。';
  byId('field-space').textContent = '在数据地图查看模型 ↗';
  byId('field-trace').textContent = '查看字段来源与去向 ↗';
  for (const option of batchStatus.querySelectorAll('[value="lineage_pending"], [value="confirmation_pending"]')) option.remove();
  const previousExport = byId('excluded-field').querySelector('a');
  previousExport.href = '/api/responsibilities/export';
  previousExport.textContent = '导出职责评审记录 ↓';
}

async function initializeCatalog() {
  if (catalogLoading) return;
  catalogLoading = true;
  byId('retry-catalog').hidden = true;
  byId('field-context').textContent = '正在读取字段清单…';
  byId('load-message').textContent = '正在读取字段清单…';
  try {
    const data = await request('/api/fields');
    catalog = data;
    if (data.responsibilityOnly) useResponsibilityWorkspace(data);
    if (data.reviewContext && !data.responsibilityOnly) {
      const info = data.reviewContext;
      const summary = byId('review-context-summary');
      summary.hidden = false;
      summary.textContent = '本轮材料：第19周 '+info.processModels+' 份流程模型 · 第18周线下表单 '+info.offlineTables+' 个表单视图、'+info.offlineFields+' 个字段标签 · '+info.fieldCandidates+' 条字段对应候选。线下表单与用友、勤哲、KFU8QZ并列评审；候选与实际运行证据分别确认，业务术语管理在数据血缘核对后开展。';
      if (data.jsonSummary) {
        const json = data.jsonSummary;
        summary.textContent += ' 流程JSON另覆盖现有 '+json.materials+' 份快照的 '+json.dataFields+' 个逻辑模型属性、'+json.formItems+' 个表单数据项，按原引用关联并分别评审。';
      }
    }
    data.collection.batches ??= [{ id: 'outline-revision', name: data.collection.name, fieldIds: Object.keys(data.collection.tasks) }];
    batchSelect.replaceChildren(new Option('请选择评审清单', ''),
      ...data.collection.batches.map(batch => new Option(batchCaption(batch) + ' · ' + batch.fieldIds.length + ' 项', batch.id)));
    batchSelect.disabled = false;
    const params = new URLSearchParams(window.location.search);
    const requestedBatch = data.collection.batches.find(batch => batch.id === params.get('batch'));
    chooseBatch(requestedBatch?.id ?? activeBatchId);
    for (const option of data.positionCatalog.options) currentPositions.set(option.id, option);
    const departments = new Set(data.positionCatalog.options.map(option => option.department));
    departmentFilter.replaceChildren(new Option('全部部门', ''),
      ...[...departments].map(department => new Option(department, department)));
    const systems = new Set(data.fields.map(field => field.system));
    setOptions(systemSelect, '请选择来源', [...systems].map(system => new Option(system, system)));
    batchSearch.disabled = batchStatus.disabled = false;
    showBatchTasks();
    byId('load-message').textContent = '';
    byId('catalog-title').textContent = '从全部表单选择';
    const requested = params.get('field');
    const materialId = params.get('material'), pointer = params.get('pointer');
    if (requested === null && !(materialId && pointer)) {
      byId('field-context').textContent = '全部表单';
      byId('field-title').textContent = '选择要评审的表单';
      if (requestedBatch) setReviewListOpen(true);
      else openCatalog();
      return;
    }
    const matches = requested === null ? data.fields.filter(option => option.materialId === materialId && option.sourcePointer === pointer) : data.fields.filter(option => option.id === requested);
    const field = matches.length === 1 ? matches[0] : null;
    const excluded = data.excludedFields?.find(option => option.id === requested);
    if (excluded) {
      updateTopicLinks(excluded);
      showTableFields(excluded);
      byId('field-context').textContent = excluded.system + ' / ' + tableLabel(excluded);
      byId('field-title').textContent = fieldLabel(excluded);
      byId('field-space').hidden = false;
      byId('field-space').href = mapLink(catalog, '/architecture', excluded.id);
      byId('field-trace').href = mapLink(catalog, '/trace', excluded.id);
      byId('field-trace').hidden = false;
      byId('field-description').textContent = '全表为空 · 不纳入当前统计和评审';
      byId('excluded-field').hidden = false;
      byId('editor-empty').hidden = true;
      const recordStatus = byId('excluded-record-status');
      recordStatus.textContent = '正在读取已有记录…';
      try {
        const { review } = await request(pathFor(excluded.id));
        recordStatus.textContent = review ? '已有记录版本：' + review.version + ' · ' +
          (review.completed ? '已确认' : review.matrix ? '待确认' : '未评审') +
          (review.masterData === true ? ' · 主数据待认定' : '') : '此字段尚无已保存的评审记录。';
        const content = byId('excluded-record-content');
        content.replaceChildren();
        if (review?.matrix) {
          for (const [action, label] of Object.entries(actions)) {
            const paragraph = document.createElement('p');
            paragraph.textContent = label + '：' + Object.entries(roles).map(([role, name]) => {
              const selected = review.positionSelections?.[action]?.[role];
              return name + ' ' + (selected?.map(option => option.label).join('、') || review.matrix?.[action]?.[role] || '未填');
            }).join('；');
            content.append(paragraph);
          }
          for (const [id, notes] of Object.entries(review.lineageNotes ?? {})) {
            const paragraph = document.createElement('p');
            paragraph.textContent = id + '：' + Object.entries(lineageInputs).map(([key, name]) => name + '：' + (notes[key] || '未填')).join('；');
            content.append(paragraph);
          }
        }
      } catch (error) { recordStatus.textContent = (error.message || '读取历史记录失败。') + ' 可刷新重试；原记录未改变。'; }
      return;
    }
    if (!field) {
      byId('field-title').textContent = '未找到字段';
      byId('field-context').textContent = '字段底册';
      byId('field-description').textContent = '';
      byId('load-message').textContent = '当前底册未找到链接指定的字段，请点击「从全部表单选择」重新选择。';
      return;
    }
    await openField(field);
  } catch (error) {
    byId('field-context').textContent = '字段底册';
    byId('load-message').textContent = error.message || '无法读取字段清单。';
    byId('retry-catalog').hidden = false;
  } finally {
    catalogLoading = false;
  }
}

byId('retry-catalog').addEventListener('click', () => {
  refreshProgress();
  initializeCatalog();
});

initializeCatalog();
