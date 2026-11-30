const labels = { draft: '考核卡待发布', collecting: '成果与贡献核验', appeal: '初评及异议受理', reviewed: '待审批', approved: '已批准' };
const actions = { period: '设定考核时段', task: '登记独立工作成果', plan: '核定计划责任分工', publish: '发布考核卡',
  evidence: '提交成果证据', verify: '核验截止时点事实', contribute: '核定实际贡献与验收', event: '登记批准的失职责任',
  qualify: '核定奖励资格', initial: '生成贡献积分初评', appeal: '提出事实异议', resolve: '登记事实复核',
  reviewed: '结束异议受理', reopen: '退回补正并重新初评', approve: '批准贡献积分结算', upgrade: '归档旧草稿并建立新卡' };
const dimensionNames = { quality: '质量', timeliness: '履约', effect: '效果', coordination: '协同', handover: '移交' };

export function mountEvaluation(root, { api, run, feedback, escapeText: e, row, formatMoney, formatDate,
  setTime, toUtc, account, roles, milestones, evaluationPath, actorLabel }) {
  let state; let selectedId;
  const option = (id, label) => `<option value="${e(id)}">${e(label)}</option>`;
  const select = (name, label, values) => `<label>${label}<select name="${name}" required><option value="">请选择</option>${values.map(([id, label]) => option(id, label)).join('')}</select></label>`;
  const input = (name, label, type = 'text', attributes = '') => `<label>${label}<input name="${name}" type="${type}" ${attributes} required ${type === 'datetime-local' ? 'step="1"' : ''}></label>`;
  const area = (name, label) => `<label>${label}<textarea name="${name}" rows="2" maxlength="500" required></textarea></label>`;
  const confirm = text => `<label class="evaluation-confirm"><input name="confirmed" type="checkbox" required>${text}</label>`;
  const form = (action, fields) => `<details class="card contribution-editor"><summary>${actions[action]}</summary><form data-action="${action}" class="form-card">${fields}<button class="primary" type="submit">${actions[action]}</button></form></details>`;
  const roleOptions = () => state.roster.map(r => [`${r.personId}/${r.role}`, `${r.name} · ${roles()[r.role]}${r.active ? '' : ' · 已调出'}`]);
  const taskOptions = () => state.tasks.map(t => [t.id, `${t.id} · ${t.wbs} · ${t.workContent}`]);
  const checkOptions = () => state.card.map(c => [c.id, `${c.taskId} · ${c.item}`]);
  const reference = () => input('reference', '核定或证据记录编号');
  const approved = () => input('approvalRef', '批准编号');
  function forms() {
    const result = []; const has = action => state.actions.includes(action);
    if (has('upgrade')) result.push(form('upgrade', area('reason', '转换说明（旧草稿完整归档，不推定贡献）')));
    if (has('period')) result.push(form('period', `<div class="form-row">${input('startsAt', '考核起始时间', 'datetime-local')}${input('deadline', '本轮最晚评价截止时间', 'datetime-local')}</div>`));
    if (has('task') && state.startsAt) result.push(form('task',
      `<div class="form-row"><label>立项书WBS编号<input name="wbs" list="contribution-wbs" required autocomplete="off"></label>
      ${input('workContent', '可独立验收的工作成果')}</div>
      <datalist id="contribution-wbs">${(state.wbsOptions || []).map(([id, name]) => `<option value="${e(id)}">${e(name)}</option>`).join('')}</datalist>
      ${input('outcomeId', '成果标识（包括版本及本轮新增范围，防止重复计奖）')}
      <div class="form-row">${input('workload', '工作量等级1—5', 'number', 'min="1" max="5" value="1"')}
      ${input('coordination', '协同难度0—3', 'number', 'min="0" max="3" value="0"')}${input('criticality', '关键性0—2', 'number', 'min="0" max="2" value="0"')}</div>
      <div class="form-row">${input('dueAt', '任务应完成时间', 'datetime-local')}${input('cutoffAt', '本项过程评价截止时间', 'datetime-local')}</div>
      <fieldset><legend>适用维度与通过标准</legend>${state.templates.map(d => `<div class="contribution-criterion">
        <label class="evaluation-confirm"><input name="applicable" type="checkbox" value="${e(d.id)}" checked>${e(d.label)} ${d.weight}%</label>
        <label>通过标准<input name="criterion_${e(d.id)}" value="${e(d.criterion)}" maxlength="500"></label></div>`).join('')}</fieldset>
      ${area('remainingReason', '未计奖份额或完整分配说明（未知份额须先查明）')}${state.stage === 'draft' ? '' : approved()}`));
    if (has('plan') && state.tasks.length) result.push(form('plan', select('taskId', '工作成果', taskOptions()) +
      select('roleKey', '计划承担角色', roleOptions()) + input('share', '计划责任份额（%），用于评分权重', 'number', 'min="0.01" max="100" step="0.01"') +
      reference() + area('reason', '计划核定依据') + (state.stage === 'draft' ? '' : approved())));
    if (has('publish')) result.push(form('publish', confirm('确认工作成果、积分、责任分工、适用标准及期限已核定，发布后留痕管理变更。')));
    if (has('evidence')) result.push(form('evidence', select('checkId', '检查项', checkOptions().filter(([id]) => !state.verifications[id])) + reference() + area('summary', '成果与自评说明')));
    if (has('verify')) result.push(form('verify', select('checkId', '截止时点评分检查项', checkOptions().filter(([id]) =>
      state.card.find(c => c.id === id).verifier === account().capability && !state.verifications[id])) +
      select('passed', '事实核验结论', [['true', '事实已成立'], ['false', '未通过或确实缺失']]) +
      input('factAt', '事实成立或缺失时点（不同于办理时间）', 'datetime-local') + reference() + area('reason', '截止时点的核验依据')));
    if (has('contribute')) result.push(form('contribute', select('taskId', '独立工作成果', taskOptions()) +
      select('roleKey', '实际贡献角色（须先有计划分工）', roleOptions()) +
      input('share', '实际贡献份额（%），用于贡献积分', 'number', 'min="0" max="100" step="0.01"') +
      select('accepted', '本角色该项贡献验收', [['true', '通过'], ['false', '未通过']]) + reference() + area('reason', '贡献与验收核验依据')));
    if (has('event')) result.push(form('event', select('roleKey', '承担本事件责任的角色', roleOptions()) + input('eventId', '统一失职事件编号') +
      select('basePoints', '批准的事件基础扣分', [[2, '低 2分'], [5, '中 5分'], [10, '高 10分'], [20, '重大 20分']]) +
      input('responsibility', '本人该角色责任比例（%）', 'number', 'min="0" max="100" step="0.01"') + approved() + area('reason', '本角色独立职责、责任事实及其他责任部分说明')));
    if (has('qualify')) result.push(form('qualify', select('roleKey', '核定资格的角色', roleOptions()) +
      select('disqualified', '批准结论', [['false', '资格核验通过'], ['true', '取消本角色奖励资格']]) + reference() + area('reason', '资格核定依据')));
    if (has('initial')) result.push(form('initial', `<p>截止后整改只更新验收贡献及资格，不回写原评分。${state.acceptance ? `业务验收：${e(state.acceptance.reference)}` : '先由结算经办登记业务验收。'}</p>` + input('closedAt', '业务关闭时间', 'datetime-local')));
    if (has('appeal')) result.push(form('appeal', select('role', '本人角色', state.initial.filter(r => r.personId === account().personId).map(r => [r.role, roles()[r.role]])) +
      select('checkId', '具体评分事实', checkOptions()) + reference() + area('reason', '事实或算法异议（不以截止后整改代替原事实）')));
    if (has('resolve')) result.push(form('resolve', select('appealId', '待复核事项', state.appeals.filter(a => !a.resolution && state.card.find(c => c.id === a.checkId)?.verifier === account().capability).map(a => [a.id, `异议${a.id} · ${a.reference}`])) +
      select('decision', '截止时点事实结论', [['uphold', '维持'], ['pass', '事实更正为通过'], ['fail', '事实更正为未通过']]) + reference() + area('reason', '更正批准及事实依据')));
    if (has('reviewed')) result.push(form('reviewed', confirm('异议已全部办结，确认贡献分母、扣分及未兑现额度。')));
    if (has('reopen')) result.push(form('reopen', area('reason', '补正原因（保留原初评与复核版本）')));
    if (has('approve')) result.push(form('approve', reference() + confirm('已核对全部贡献、调出者积分、PMO取分、资格、按分取整及未兑现额度。')));
    return result.length ? `<div class="evaluation-forms">${result.join('')}</div>` : '';
  }
  function tasks() {
    if (!state.tasks.length) return '<p class="card empty">尚未建立工作成果和计划责任分工。旧草稿不会自动推定贡献积分。</p>';
    return `<div class="card table-wrap evaluation-card"><div class="result-heading"><h2>任务与计划责任分工</h2><span>评分权重与实际贡献分别核验</span></div>
      <table><thead><tr><th>独立成果及WBS工作内容</th><th>预算积分</th><th>任务期限／评价截止</th><th>计划分工</th><th>贡献核验</th></tr></thead><tbody>${state.tasks.map(t => {
      const contribution = t.plans.map(p => {
        const r = state.roster.find(r => r.personId === p.personId && r.role === p.role);
        const proof = state.contributions[`${t.id}/${p.personId}/${p.role}`];
        return `${r?.name || p.personId} · ${roles()[p.role]}：${proof ? `${proof.shareBps / 100}%／${proof.accepted ? '验收通过' : '验收未通过'}／${proof.reference}` : '尚未核定'}`;
      });
      return row([`${t.id} · ${t.workContent}\n${t.wbsDisplay}`, t.budgetPoints, `${formatDate(t.dueAt)}／${formatDate(t.cutoffAt)}`,
        t.plans.map(p => `${state.roster.find(r => r.personId === p.personId)?.name || p.personId} · ${roles()[p.role]} ${p.shareBps / 100}%`).join('；') || '尚未核定', contribution.join('；')]);
    }).join('')}</tbody></table></div>`;
  }
  function checks() {
    if (!state.card.length) return '';
    return `<details class="card evaluation-history" open><summary>截止时点评分核验</summary><table><thead><tr><th>检查项及工作内容</th><th>通过标准</th><th>成果证据</th><th>截止时点结论</th></tr></thead><tbody>${state.card.map(c => {
      const v = state.verifications[c.id]; const proof = state.evidence[c.id];
      return row([`${c.item}\n${c.wbsDisplay}`, c.criterion, proof ? `${proof.reference} · ${proof.summary}` : '待提交',
        v ? `${v.passedAtCutoff ? '通过' : '未通过'} · ${v.reference} · ${v.reason}` : '待核验']);
    }).join('')}</tbody></table></details>`;
  }
  function scores() {
    const current = state.reviewed.length ? state.reviewed : state.initial;
    if (!current.length) return '';
    if (state.legacy) return '<p class="card empty">本轮为旧规则历史记录，仅供追溯，不按新公式自动改算。</p>';
    return `<div class="card table-wrap evaluation-card"><div class="result-heading"><h2>${state.approval ? '批准结算' : state.reviewed.length ? '复核结算' : '初评试算'}</h2>
      <span>本轮贡献 ${state.summary.totalContributionPoints}分 · 应发${formatMoney(state.summary.totalFen)} · 未兑现${formatMoney(state.summary.unpaidFen)}</span></div>
      ${current.map(r => `<details class="evaluation-score"><summary><span><strong>${e(r.name)}</strong><span class="role-name">${e(roles()[r.role])}${r.active ? '' : ' · 已调出'}</span></span>
      <span>${r.score === null ? '无有效评分' : `${r.score.toFixed(2)}分`}／兑现${r.factor * 100}%</span><span>贡献${r.contributionPoints}分／${(r.contributionShare * 100).toFixed(2)}%</span><span>${formatMoney(r.amountFen)}</span></summary>
      <p class="empty">基准份额${formatMoney(r.baseFen)}；${e(r.qualificationReason || '资格符合')}；事件扣分${r.penalty}${r.pmoAverage === null ? '' : `；PMO原平均分${r.pmoAverage.toFixed(4)}`}。分档按未舍入得分计算。</p>
      <table><thead><tr><th>工作成果</th><th>任务积分</th><th>实际贡献</th><th>验收</th><th>贡献积分</th><th>核定依据</th></tr></thead><tbody>${r.contributions.map(c => row([
        `${c.workContent} · ${c.wbsDisplay}`, c.budgetPoints, `${c.shareBps / 100}%`, c.accepted ? '通过' : '未通过', c.contributionPoints, c.reference])).join('')}</tbody></table>
      ${r.dimensions.length ? `<p class="empty">维度得分：${r.dimensions.map(d => `${e(d.label)} ${d.score.toFixed(4)}`).join('；')}。按计划承担积分加权，未通过项仍在分母。</p>` : '<p class="empty">PMO按有效非PMO角色平均分，另扣本人经批准的独立失职分。</p>'}</details>`).join('')}</div>`;
  }
  function render() {
    root.innerHTML = `<div class="evaluation-picker"><label>评价里程碑<select data-evaluation-milestone>${milestones().map(m => `<option value="${e(m.id)}" ${m.id === selectedId ? 'selected' : ''}>${e(m.name)}</option>`).join('')}</select></label></div>
      <header class="evaluation-header"><div><h2>${e(state.milestone.name)}</h2><p class="subtle">${e(state.milestone.wbsDisplay || state.milestone.wbs)}</p></div><div class="evaluation-tools"><strong>${state.legacy ? '旧规则历史／草稿' : labels[state.stage]}</strong><button type="button" data-refresh-evaluation>刷新评价</button></div></header>
      <p class="evaluation-gate"><strong>关闭条件</strong>${e(state.milestone.condition)}</p>
      <p class="contribution-formula">角色奖金＝30,000元 × 核定贡献积分 ÷ 本轮贡献总积分 × 兑现系数 × 奖励资格。调出者积分保留在分母；每角色按分向下取整，差额列未兑现。</p>
      ${state.startsAt ? `<p class="subtle">考核时段：${e(formatDate(state.startsAt))} 至 ${e(formatDate(state.deadline))}</p>` : ''}
      ${state.approval ? `<p class="evaluation-approved">批准编号${e(state.approval.reference)} · 结算版本${state.approval.version}</p>` : ''}
      ${forms()}${scores()}${tasks()}${checks()}
      ${state.appeals.length ? `<details class="card evaluation-history" open><summary>异议及事实复核</summary><table><tbody>${state.appeals.map(a => row([`异议${a.id}`, a.reference, a.reason, a.resolution ? `${a.resolution.reference} · ${a.resolution.reason}` : '待复核'])).join('')}</tbody></table></details>` : ''}
      ${state.history.length ? `<details class="card evaluation-history"><summary>办理记录（${state.history.length}）</summary><table><tbody>${state.history.map(h => row([actions[h.name] || h.name, actorLabel(h.actorId), formatDate(h.recordedAt), h.note])).join('')}</tbody></table></details>` : ''}`;
    for (const date of root.querySelectorAll('input[type="datetime-local"]')) setTime(date);
  }
  async function load(id = selectedId) {
    const m = milestones().find(m => m.id === id) || milestones()[0]; if (!m) throw new Error('里程碑列表尚未就绪。');
    state = await api(evaluationPath(m.id)); selectedId = m.id; render();
  }
  root.addEventListener('change', event => {
    const picker = event.target.closest('[data-evaluation-milestone]'); if (!picker || picker.value === selectedId) return;
    const id = picker.value; picker.value = selectedId; run(picker, () => load(id));
  });
  root.addEventListener('click', event => {
    const control = event.target.closest('[data-refresh-evaluation]'); if (control) run(control, () => load());
  });
  root.addEventListener('submit', event => {
    event.preventDefault(); const form = event.target;
    run(event.submitter, async () => {
      const values = new FormData(form); const data = Object.fromEntries(values);
      data.expectedRevision = state.revision;
      for (const date of form.querySelectorAll('input[type="datetime-local"]')) data[date.name] = toUtc(date.value);
      for (const key of ['workload', 'coordination', 'criticality', 'basePoints', 'appealId']) if (data[key] !== undefined) data[key] = Number(data[key]);
      for (const key of ['passed', 'accepted', 'disqualified']) if (data[key] !== undefined) data[key] = data[key] === 'true';
      if (data.confirmed) data.confirmed = true;
      if (data.roleKey) [data.personId, data.role] = data.roleKey.split('/');
      if (data.share !== undefined) data.shareBps = Math.round(Number(data.share) * 100);
      if (data.responsibility !== undefined) data.responsibilityBps = Math.round(Number(data.responsibility) * 100);
      if (form.dataset.action === 'task') {
        data.applicable = values.getAll('applicable'); data.criteria = Object.fromEntries(data.applicable.map(k => [k, data[`criterion_${k}`]]));
      }
      state = await api(`${evaluationPath(selectedId)}/${form.dataset.action}`, data); render(); feedback('已保存，计算与依据按当前版本留痕。');
    });
  });
  return { load, clear: () => { state = undefined; root.replaceChildren(); } };
}
