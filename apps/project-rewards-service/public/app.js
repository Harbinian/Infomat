const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const applicationBase = new URL('.', import.meta.url);
$('#pmo-deployment').hidden = applicationBase.pathname !== '/project-rewards/';
const statusLabel = { pending: '待验收', accepted: '待核算', approved: '已批准', paid: '已发放' };
const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});
const formatMoney = fen => money.format(fen / 100);
const formatDate = utc => dateFormat.format(new Date(utc));
const escapeText = text => String(text).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);
const row = cells => `<tr>${cells.map(cell => `<td>${escapeText(cell)}</td>`).join('')}</tr>`;
const cellValue = (form, name) => form.elements.namedItem(name).value;
const setOptions = (select, values, placeholder) => {
  const prior = select.value;
  select.replaceChildren(...(placeholder ? [new Option(placeholder, '')] : []), ...values.map(([id, label]) => new Option(label, id)));
  if (values.some(([id]) => id === prior)) select.value = prior;
};

let session;
let board = [];
let assignments;
let settlement;
let evaluationPanel;
let busy = false;

async function api(path, data) {
  const response = await fetch(new URL(path.replace(/^\/+/, ''), applicationBase), data === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
  const body = await response.json();
  if (!response.ok) {
    const error = new Error(body.error || '操作未完成。');
    error.status = response.status;
    throw error;
  }
  return body;
}

function feedback(message, error = false) {
  $('#feedback').textContent = message;
  $('#feedback').hidden = !message;
  $('#feedback').classList.toggle('error', error);
}

function toUtc(value) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(value)) throw new Error('请填写有效的北京时间。');
  return new Date(`${value}+08:00`).toISOString();
}

function setTime(input) {
  const shanghai = new Date(Date.now() + 8 * 3_600_000);
  input.value = shanghai.toISOString().slice(0, 19);
}

function setView(view) {
  for (const button of $$('[data-view]')) {
    if (button.dataset.view === view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  for (const panel of $$('[data-panel]')) panel.hidden = panel.dataset.panel !== view;
}

function showAccount({ account, accounts, roleLabels, evaluationMilestone }) {
  setOptions($('#account'), accounts.map(item => [item.id, item.label]), '访客');
  $('#account').value = account?.id || '';
  $('[data-view="evaluation"]').hidden = !account || !evaluationMilestone;
  $('[data-view="mine"]').hidden = !account;
  $('[data-view="assignments"]').hidden = account?.capability !== 'transfer';
  $('[data-view="settlement"]').hidden = account?.capability !== 'settlement';
  $('#role-options').replaceChildren(...Object.entries(roleLabels).map(([id, label]) => {
    const choice = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.name = 'role';
    input.value = id;
    choice.append(input, label);
    return choice;
  }));
}

async function loadBoard() {
  ({ milestones: board } = await api('/api/board'));
  $('#total-budget').textContent = formatMoney(board.reduce((total, item) => total + item.budgetFen, 0));
  $('#milestone-count').textContent = board.length;
  $('#paid-count').textContent = board.filter(item => item.status === 'paid').length;
  $('#board-rows').innerHTML = board.map(item => `<tr>
    <td><strong class="milestone-title">${escapeText(item.name)}</strong><span class="wbs">WBS ${escapeText(item.wbsDisplay || item.wbs)}</span></td>
    <td>${escapeText(item.condition)}</td><td class="cash">${formatMoney(item.budgetFen)}</td>
    <td><span class="status ${escapeText(item.status)}">${statusLabel[item.status]}</span></td></tr>`).join('');
}

function rewardTable(roles, includeName = false) {
  return `<table><thead><tr>${includeName ? '<th>人员</th>' : ''}
    <th>角色</th><th>计奖得分</th><th>核定贡献积分</th><th>贡献占比</th><th>兑现系数</th><th>资格</th><th>应发金额</th></tr></thead>
    <tbody>${roles.map(item => row([
      ...(includeName ? [item.name] : []), session.roleLabels[item.role],
      item.score === null ? '—' : item.score.toFixed(2),
      item.contributionPoints ?? '旧规则历史', item.contributionShare === undefined ? '—' : `${(item.contributionShare * 100).toFixed(2)}%`, `${item.factor * 100}%`,
      item.qualified ? '符合' : '无', formatMoney(item.amountFen)
    ])).join('')}</tbody></table>`;
}

async function loadMine() {
  const { results } = await api('/api/mine');
  $('#mine-results').innerHTML = results.length ? results.map(item => `
    <article class="card result-card">
      <header class="result-heading"><h2>${escapeText(item.name)}</h2>
      <strong>${formatMoney(item.totalFen)} · ${item.paidAt ? '已发放' : '已批准'}</strong></header>
      ${item.source === 'evaluation' && session.evaluationMilestone ? `<div class="evaluation-reference">
        <span>批准编号 ${escapeText(item.approvalRef)}</span><button type="button" class="open-evaluation" data-milestone-id="${escapeText(item.milestoneId)}">查看评价依据</button></div>` : ''}
      ${rewardTable(item.roles)}
    </article>`).join('') : '<p class="card empty">暂无本人的已批准奖励。</p>';
}

async function loadAssignments() {
  assignments = await api('/api/assignments');
  const { roster, changes, asOf } = assignments;
  const active = roster.filter(item => item.active && !item.leadership);
  $('#roster-count').textContent = `${active.length}名非领导层参与人员 · ${active.reduce((sum, item) => sum + item.roles.length, 0)}个角色`;
  const ordered = [...roster].sort((a, b) => Number(b.active) - Number(a.active));
  setOptions($('#movement select[name="personId"]'), ordered.map(item => [item.id,
    `${item.name}（${item.active ? '参与中' : '未参与'}）`]), '请选择人员');
  $('#roster-rows').innerHTML = ordered.map(item => row([
    item.name, item.leadership ? `${item.active ? '参与中' : '未参与'} · 领导层` : item.active ? '参与中' : '未参与',
    item.roles.map(role => session.roleLabels[role]).join('、') || '—'
  ])).join('');
  $('#changes-rows').innerHTML = changes.length ? changes.map(change => row([
    roster.find(item => item.id === change.personId).name,
    `${change.action === 'in' ? '调入' : '调出'}${change.effectiveAt > asOf ? ' · 待生效' : ''}`,
    formatDate(change.effectiveAt), formatDate(change.recordedAt),
    session.accounts.find(account => account.id === change.actorId)?.label || change.actorId, change.reason
  ])).join('') : '<tr><td colspan="6" class="empty">暂无新增调配记录。</td></tr>';
}

async function selectView(view, milestoneId) {
  feedback('');
  if (view === 'board') await loadBoard();
  if (view === 'mine') await loadMine();
  if (view === 'evaluation') {
    if (!evaluationPanel) {
      const { mountEvaluation } = await import('./evaluation.js');
      evaluationPanel = mountEvaluation($('#evaluation-content'), {
        api, run, feedback, escapeText, row, formatMoney, formatDate, setTime, toUtc,
        account: () => session.account, roles: () => session.roleLabels,
        milestones: () => session.evaluationMilestones ?? board.filter(item => item.id === session.evaluationMilestone),
        evaluationPath: id => session.evaluationMilestones ? `/api/evaluation/${encodeURIComponent(id)}` : '/api/evaluation',
        actorLabel: id => session.accounts.find(account => account.id === id)?.label || id
      });
    }
    await evaluationPanel.load(milestoneId);
  }
  if (view === 'assignments') await loadAssignments();
  if (view === 'settlement') setOptions($('#settlement-select select'), board.map(item => [item.id, item.name]));
  setView(view);
}

async function run(control, task) {
  if (busy) return;
  busy = true;
  const controls = [...new Set([control, $('#account'), ...$$('[data-view]')])];
  for (const item of controls) item.disabled = true;
  try {
    return await task();
  } catch (error) {
    feedback(error.message, true);
  } finally {
    for (const item of controls) item.disabled = false;
    busy = false;
  }
}

for (const button of $$('[data-view]')) button.addEventListener('click', () => run(button, () => selectView(button.dataset.view)));
$('#mine-results').addEventListener('click', event => {
  const button = event.target.closest('.open-evaluation');
  if (button) run(button, () => selectView('evaluation', button.dataset.milestoneId));
});

$('#account').addEventListener('change', event => run(event.target, async () => {
  const accountId = event.target.value;
  event.target.value = session.account?.id || '';
  const { account } = await api(accountId ? '/api/session' : '/api/session/logout', accountId ? { accountId } : {});
  setView('board');
  session.account = account;
  assignments = undefined;
  settlement = undefined;
  $('#mine-results').replaceChildren();
  $('#roster-rows').replaceChildren();
  $('#changes-rows').replaceChildren();
  $('#movement select[name="personId"]').replaceChildren();
  $('#settlement-summary').textContent = '';
  $('#version-list').replaceChildren();
  evaluationPanel?.clear();
  $('#settlement-forms').hidden = true;
  for (const form of $$('form')) form.reset();
  for (const input of $$('input[type="datetime-local"]')) setTime(input);
  $('#movement-roles').hidden = false;
  showAccount(session);
  const view = { transfer: 'assignments', settlement: 'settlement', personal: 'mine' }[account?.capability] ||
    (account && session.evaluationMilestone ? 'evaluation' : 'board');
  await selectView(view);
}));

const movement = $('#movement');
movement.elements.action.addEventListener('change', () => { $('#movement-roles').hidden = movement.elements.action.value !== 'in'; });
movement.addEventListener('submit', event => {
  event.preventDefault();
  run(event.submitter, async () => {
    const body = {
      action: cellValue(movement, 'action'), personId: cellValue(movement, 'personId'),
      effectiveAt: toUtc(cellValue(movement, 'effectiveAt')), reason: cellValue(movement, 'reason'),
      roles: new FormData(movement).getAll('role'), expectedRevision: assignments.revision
    };
    try {
      await api('/api/movements', body);
    } catch (error) {
      if (error.status === 409) await loadAssignments();
      throw error;
    }
    movement.elements.reason.value = '';
    for (const input of $$('#role-options input')) input.checked = false;
    await loadAssignments();
    feedback('调配已登记。当前名单按生效时间更新。');
  });
});

async function loadSettlement() {
  const filter = $('#settlement-select');
  const id = cellValue(filter, 'milestone');
  const at = toUtc(cellValue(filter, 'at'));
  const state = await api(`/api/milestones/${id}/settlement?at=${encodeURIComponent(at)}`);
  if (id !== cellValue(filter, 'milestone') || at !== toUtc(cellValue(filter, 'at'))) return;
  settlement = { ...state, id, at };
  const { roster, accepted, versions, evaluationInUse } = settlement;
  $('#settlement-summary').textContent = `${new Set(roster.map(item => item.personId)).size}人、${roster.length}个计奖角色。验收${accepted ? `已登记（${accepted.reference}）` : '待登记'}。${evaluationInUse ? '结算版本由里程碑评价审批生成。' : ''}`;
  $('#settlement-forms').hidden = false;
  $('#acceptance').hidden = Boolean(accepted);
  $('#payment').hidden = !versions.length || Boolean(versions[0]?.paidAt);
  $('#version-list').innerHTML = versions.map(version => `<article class="card result-card">
    <header class="result-heading"><h2>批准版本 ${version.version} · ${escapeText(version.approvalRef)}</h2>
    <span>${version.headcount}人 · ${version.roleCount}个角色 · 应发${formatMoney(version.totalFen)}${version.unpaidFen === undefined ? ' · 旧规则历史' : ` · 未兑现${formatMoney(version.unpaidFen)}`}${version.paidAt ? ' · 已发放' : ''}</span></header>
    ${rewardTable(version.rows, true)}</article>`).join('');
}

const settlementFilter = $('#settlement-select');
settlementFilter.addEventListener('input', () => {
  settlement = undefined;
  $('#settlement-forms').hidden = true;
  $('#settlement-summary').textContent = '';
  $('#version-list').replaceChildren();
});
settlementFilter.addEventListener('submit', event => {
  event.preventDefault();
  run(event.submitter, async () => { await loadSettlement(); feedback(''); });
});

for (const id of ['acceptance', 'payment']) {
  const form = document.getElementById(id);
  form.addEventListener('submit', event => {
    event.preventDefault();
    run(event.submitter, async () => {
      const reference = cellValue(form, 'reference');
      const expectedVersion = settlement.versions[0]?.version ?? 0;
      let data;
      if (id === 'acceptance') data = { reference, acceptedAt: toUtc(cellValue(form, 'at')) };
      if (id === 'payment') data = { reference, paidAt: toUtc(cellValue(form, 'at')), expectedVersion };
      await api(`/api/milestones/${settlement.id}/${id}`, data);
      form.reset();
      for (const input of form.querySelectorAll('input[type="datetime-local"]')) setTime(input);
      await loadSettlement();
      feedback('登记成功。');
    });
  });
}

try {
  session = await api('/api/session');
  showAccount(session);
  for (const input of $$('input[type="datetime-local"]')) {
    input.step = '1';
    setTime(input);
  }
  await loadBoard();
} catch (error) {
  feedback(error.message, true);
}
