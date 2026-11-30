import { requireValue, requiredText, timestamp } from './validation.mjs';
import { milestones } from './demo-data.mjs';
import { evaluationCards } from './evaluation-cards.mjs';
import { describeWbs, wbsNames } from './wbs-references.mjs';
import { basisPoints, budgetPoints, calculateContributions, calculationVersion, dimensions, makeChecks, roleKey } from './contribution-calculation.mjs';

export const evaluationMilestone = 'blueprint';
export const evaluationMilestones = milestones.filter(m => evaluationCards[m.id]);
const managers = new Set(['transfer', 'approval', 'settlement']);
const reviewers = new Set(['business', 'technical']);
const authority = role => ['system', 'handover'].includes(role) ? 'technical' : 'business';

export function createEvaluation({ db, now, write, rosterForPeriod, acceptance, latest, saveResult, rules }) {
  db.exec(`CREATE TABLE IF NOT EXISTS milestone_evaluation (milestone_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS evaluation_archives (id INTEGER PRIMARY KEY, milestone_id TEXT NOT NULL, revision INTEGER NOT NULL, state_json TEXT NOT NULL, archived_at TEXT NOT NULL, reason TEXT NOT NULL);`);
  const saved = db.prepare('SELECT revision, state_json FROM milestone_evaluation WHERE milestone_id = ?');
  const empty = milestone => ({ milestone, calculationVersion, revision: 0, stage: 'draft', tasks: [],
    evidence: {}, verifications: {}, contributions: {}, events: [], qualifications: {}, appeals: [], history: [] });
  function getState(id) {
    const milestone = evaluationMilestones.find(m => m.id === id);
    requireValue(milestone, '里程碑评价不存在。', 404);
    const row = saved.get(id);
    if (!row) return empty(milestone);
    const state = { milestone, ...JSON.parse(row.state_json), revision: row.revision };
    if (state.calculationVersion !== calculationVersion) state.legacy = true;
    return state;
  }
  const roster = (s, at = now()) => rosterForPeriod(s.startsAt || '0000-01-01T00:00:00.000Z', at);
  function actions(s, actor) {
    if (s.legacy) return actor.capability === 'transfer' && !latest(s.milestone.id) ? ['upgrade'] : [];
    const cap = actor.capability;
    if (s.stage === 'draft') return cap === 'transfer' ? ['period', 'task', 'plan', 'publish'] : [];
    if (s.stage === 'collecting') {
      if (cap === 'transfer') return ['task', 'plan', 'initial'];
      if (cap === 'evidence') return ['evidence'];
      if (reviewers.has(cap)) return ['verify', 'contribute', 'event', 'qualify'];
    }
    if (s.stage === 'appeal') {
      return [...(cap === 'transfer' ? ['reviewed', 'reopen'] : []), ...(reviewers.has(cap) ? ['resolve'] : []),
        ...(s.initial.rows.some(r => r.personId === actor.personId) ? ['appeal'] : [])];
    }
    if (s.stage === 'reviewed') return cap === 'approval' ? ['approve'] : cap === 'transfer' ? ['reopen'] : [];
    return [];
  }
  function view(id, actor) {
    const s = getState(id); const manage = managers.has(actor.capability); const review = reviewers.has(actor.capability);
    const owns = row => row.personId === actor.personId;
    const filter = rows => (rows || []).filter(r => manage || owns(r));
    const taskView = s.legacy ? [] : s.tasks.map(task => ({ ...task,
      plans: manage || review ? task.plans : task.plans.filter(owns) }));
    const proof = manage || review || actor.capability === 'evidence';
    const selected = obj => Object.fromEntries(Object.entries(obj || {}).filter(([key]) =>
      manage || review || key.startsWith(`${actor.personId}/`) || key.includes(`/${actor.personId}/`)));
    return { milestone: s.milestone, revision: s.revision, calculationVersion: s.calculationVersion,
      legacy: Boolean(s.legacy), stage: s.stage, actions: actions(s, actor), startsAt: s.startsAt, deadline: s.deadline,
      tasks: taskView, templates: evaluationCards[id], wbsOptions: Object.entries(wbsNames), card: s.legacy ? s.card : makeChecks(s.tasks),
      evidence: proof ? s.evidence : {}, verifications: proof ? s.verifications : {},
      contributions: selected(s.contributions), events: (s.events || []).filter(e => manage || review || owns(e)),
      qualifications: selected(s.qualifications), initial: filter(s.initial?.rows), reviewed: filter(s.reviewed?.rows),
      summary: (s.reviewed || s.initial) ? { ...Object.fromEntries(Object.entries(s.reviewed || s.initial)
        .filter(([key]) => !['rows', 'roster', 'inputs'].includes(key))) } : null,
      closedAt: s.initial?.closedAt, approval: s.approval,
      roster: manage || review ? roster(s) : roster(s).filter(owns),
      acceptance: manage ? acceptance(id) : undefined,
      appeals: (s.appeals || []).filter(a => manage || review || owns(a)),
      history: manage ? s.history.map(({ name, actorId, recordedAt, note }) => ({ name, actorId, recordedAt, note })) : [],
      ruleSummary: rules };
  }
  function roleInput(s, input, actor) {
    const role = roster(s).find(r => roleKey(r) === roleKey(input));
    requireValue(role && role.personId !== actor.personId, '请选择本轮非本人的有效参与角色。', 403);
    requireValue(authority(role.role) === actor.capability, '须由对应业务或技术核验身份办理。', 403);
    return role;
  }
  function calculate(s, closedAt) {
    requireValue(Object.values(s.verifications).every(v =>
      roster(s, closedAt).every(r => r.personId !== v.personId)), '评分核验涉及本人角色，须完成回避复核。', 409);
    const result = calculateContributions({ tasks: s.tasks, roster: roster(s, closedAt), verifications: s.verifications,
      contributions: s.contributions, events: s.events, qualifications: s.qualifications,
      pmoSampleScope: rules.pmoSampleScope });
    return { ...result, closedAt, roster: roster(s, closedAt), inputs: {
      startsAt: s.startsAt, tasks: s.tasks, verifications: s.verifications, contributions: s.contributions,
      events: s.events, qualifications: s.qualifications, rules,
    } };
  }
  function change(id, action, input, actor) {
    write(() => {
      let s = getState(id);
      requireValue(actions(s, actor).includes(action), '当前阶段或身份无权办理此操作。', 403);
      requireValue(input.expectedRevision === s.revision, '记录已有变化，请刷新后重试。', 409);
      const trace = { actorId: actor.id, personId: actor.personId, recordedAt: now() };
      let prior; let note = '';
      const card = s.legacy ? [] : makeChecks(s.tasks);
      const check = card.find(c => c.id === input.checkId);
      switch (action) {
        case 'upgrade': {
          const reason = requiredText(input.reason, '转换说明');
          db.prepare('INSERT INTO evaluation_archives (milestone_id,revision,state_json,archived_at,reason) VALUES (?,?,?,?,?)')
            .run(id, s.revision, JSON.stringify(s), now(), reason);
          const revision = s.revision; s = { ...empty(s.milestone), revision };
          note = '旧规则草稿已完整归档；新卡需重新核定任务、计划份额和实际贡献。'; break;
        }
        case 'period': {
          s.startsAt = timestamp(input.startsAt, '考核起始时间'); s.deadline = timestamp(input.deadline, '发奖轮次评价截止时间');
          requireValue(s.startsAt <= now() && s.deadline >= s.startsAt, '请核对考核时段。');
          note = '考核时段已登记。'; break;
        }
        case 'task': {
          requireValue(s.startsAt, '先登记考核时段。', 409);
          const priorTask = s.tasks.find(t => t.id === input.taskId);
          if (s.stage !== 'draft') requireValue(!priorTask && input.approvalRef?.trim(), '发布后新增范围须有批准依据；原任务评分基线不直接覆盖。', 409);
          requireValue(!priorTask || !s.stage || s.stage === 'draft', '已发布任务须保留原评分基线。', 409);
          requireValue(s.tasks.length < 100 || priorTask, '每轮最多登记100项独立成果。');
          const task = { id: priorTask?.id || `T${String(s.tasks.length + 1).padStart(3, '0')}`,
            outcomeId: requiredText(input.outcomeId, '成果标识及本轮增量范围', 150),
            wbs: requiredText(input.wbs, 'WBS编号', 40), workContent: requiredText(input.workContent, '独立工作成果', 200),
            workload: input.workload, coordination: input.coordination, criticality: input.criticality,
            dueAt: timestamp(input.dueAt, '任务应完成时间'), cutoffAt: timestamp(input.cutoffAt, '过程评价截止时间'),
            applicable: input.applicable, criteria: {}, plans: priorTask?.plans || [],
            remainingReason: requiredText(input.remainingReason, '未计奖份额或完整分配说明', 300), ...trace };
          try { task.wbsDisplay = describeWbs(task.wbs); } catch { requireValue(false, '请选择模板中的有效WBS编号。'); }
          requireValue(!s.tasks.some(t => t.id !== task.id && t.outcomeId === task.outcomeId), '同一独立成果标识不能重复登记。', 409);
          const previouslyCounted = db.prepare('SELECT snapshot_json FROM results WHERE milestone_id <> ?').all(id).some(row => {
            const snapshot = JSON.parse(row.snapshot_json);
            return snapshot.rows?.some(r => r.contributions?.some(c => c.outcomeId === task.outcomeId && c.contributionPoints > 0));
          });
          requireValue(!previouslyCounted, '该成果范围已在其他轮次计入贡献；本轮只可核定有独立证据的新增范围。', 409);
          requireValue(task.dueAt >= s.startsAt && task.cutoffAt >= task.dueAt && task.cutoffAt <= s.deadline,
            '任务期限应在考核期内，过程评价截止时间不得早于任务期限或晚于本轮截止时间。');
          requireValue(Array.isArray(task.applicable) && task.applicable.length > 0 && new Set(task.applicable).size === task.applicable.length &&
            task.applicable.every(k => dimensions.some(d => d.id === k)), '请明确适用维度。');
          for (const key of task.applicable) task.criteria[key] = requiredText(input.criteria?.[key], '通过标准', 500);
          task.budgetPoints = budgetPoints(task);
          prior = priorTask;
          if (priorTask) s.tasks[s.tasks.indexOf(priorTask)] = task; else s.tasks.push(task);
          note = `${task.id} ${task.wbsDisplay} · ${task.workContent} · ${task.budgetPoints}分`; break;
        }
        case 'plan': {
          const task = s.tasks.find(t => t.id === input.taskId); requireValue(task, '请选择工作成果。');
          const role = roster(s).find(r => roleKey(r) === roleKey(input)); requireValue(role, '请选择本轮参与角色。');
          const shareBps = basisPoints(input.shareBps, '计划责任份额'); requireValue(shareBps > 0, '计划份额须大于零。');
          const reference = requiredText(input.reference, '计划核定或变更批准编号');
          const reason = requiredText(input.reason, '核定依据');
          if (s.stage !== 'draft') requireValue(input.approvalRef?.trim(), '考核卡发布后的责任调整须登记批准编号。', 409);
          prior = task.plans.find(p => roleKey(p) === roleKey(role));
          const other = task.plans.filter(p => roleKey(p) !== roleKey(role));
          requireValue(other.reduce((sum, p) => sum + p.shareBps, shareBps) <= 10000, '任务计划责任份额合计超过100%。');
          task.plans = [...other, { ...trace, personId: role.personId, role: role.role, shareBps, reference, reason }];
          note = `${task.id} · ${role.name} · 计划${shareBps / 100}% · ${reference}`; break;
        }
        case 'publish': {
          requireValue(s.tasks.length > 0 && s.tasks.every(t => t.plans.length > 0), '须先登记工作成果及各任务计划责任分工。', 409);
          requireValue(input.confirmed === true, '请确认积分、标准、期限及分工已核定。');
          s.stage = 'collecting'; s.rules = rules; note = '贡献积分考核卡已发布，评分基线冻结。'; break;
        }
        case 'evidence': {
          requireValue(check, '请选择检查项。'); requireValue(!s.verifications[check.id], '已有核验的事项须走事实更正，不能直接覆盖。', 409);
          prior = s.evidence[check.id]; s.evidence[check.id] = { ...trace,
            reference: requiredText(input.reference, '证据编号'), summary: requiredText(input.summary, '成果说明', 500) };
          note = `${check.item} · ${input.reference}`; break;
        }
        case 'verify': {
          requireValue(check?.verifier === actor.capability, '该检查项需由对应核验人办理。', 403);
          requireValue(!roster(s).some(r => r.personId === actor.personId), '本人参与本轮计奖，须由其他核验人办理。', 403);
          requireValue(!s.verifications[check.id], '已有评分事实须通过异议更正，不随整改回写。', 409);
          requireValue(typeof input.passed === 'boolean', '请选择事实核验结论。');
          const factAt = timestamp(input.factAt, '事实成立或缺失时点');
          requireValue(factAt <= now(), '事实时点应已发生。');
          requireValue(s.evidence[check.id] || (!input.passed && now() >= check.cutoffAt), '须有证据，或到期后核验确实缺失。', 409);
          const limit = check.dimensionId === 'timeliness' ? check.dueAt : check.cutoffAt;
          s.verifications[check.id] = { ...trace, passed: input.passed,
            passedAtCutoff: input.passed && factAt <= limit, factAt,
            reference: requiredText(input.reference, '核验记录编号'), reason: requiredText(input.reason, '核验依据', 500) };
          note = `${check.item} · 截止时点${s.verifications[check.id].passedAtCutoff ? '通过' : '未通过'}`; break;
        }
        case 'contribute': {
          const role = roleInput(s, input, actor); const task = s.tasks.find(t => t.id === input.taskId);
          requireValue(task?.plans.some(p => roleKey(p) === roleKey(role)), '该角色尚无获批任务分工。', 409);
          const shareBps = basisPoints(input.shareBps, '实际贡献份额');
          requireValue(typeof input.accepted === 'boolean', '请明确该贡献是否通过验收。');
          const key = `${task.id}/${roleKey(role)}`;
          const other = Object.entries(s.contributions).filter(([k]) => k.startsWith(`${task.id}/`) && k !== key);
          requireValue(other.reduce((sum, [, p]) => sum + p.shareBps, shareBps) <= 10000, '同一成果各角色贡献份额合计超过100%。');
          prior = s.contributions[key]; s.contributions[key] = { ...trace, personId: role.personId, role: role.role,
            shareBps, accepted: input.accepted, reference: requiredText(input.reference, '贡献与验收核定编号'), reason: requiredText(input.reason, '贡献核验依据', 500) };
          note = `${task.id} · ${role.name} · 贡献${shareBps / 100}% · ${input.accepted ? '验收通过' : '验收未通过'}`; break;
        }
        case 'event': {
          const role = roleInput(s, input, actor);
          const eventId = requiredText(input.eventId, '统一事件编号', 100);
          requireValue([2, 5, 10, 20].includes(input.basePoints), '请按批准等级选择2、5、10或20分。');
          const applied = db.prepare('SELECT milestone_id,snapshot_json FROM results WHERE milestone_id <> ?').all(id)
            .some(row => JSON.parse(row.snapshot_json).rows?.some(r => r.events?.some(e => e.eventId === eventId)));
          requireValue(!applied, '该事件已在其他发奖轮次应用，请核对原处理，不重复扣分。', 409);
          const entry = { ...trace, eventId, basePoints: input.basePoints,
            responsibilityBps: basisPoints(input.responsibilityBps, '本人该角色责任比例'), personId: role.personId, role: role.role,
            approvalRef: requiredText(input.approvalRef, '事件处理批准编号'), reason: requiredText(input.reason, '独立职责及责任依据', 500) };
          prior = s.events.find(e => e.eventId === eventId && roleKey(e) === roleKey(role));
          const other = s.events.filter(e => e !== prior);
          const related = other.filter(e => e.eventId === eventId);
          requireValue(related.every(e => e.basePoints === entry.basePoints) &&
            related.reduce((sum, e) => sum + e.responsibilityBps, entry.responsibilityBps) <= 10000,
          '同一事件基础扣分须一致，已登记责任合计不得超过100%。');
          s.events = [...other, entry]; note = `${eventId} · ${role.name} · 本角色责任${entry.responsibilityBps / 100}%`; break;
        }
        case 'qualify': {
          const role = roleInput(s, input, actor); requireValue(typeof input.disqualified === 'boolean', '请核定奖励资格。');
          const key = roleKey(role); prior = s.qualifications[key]; s.qualifications[key] = { ...trace,
            disqualified: input.disqualified, reference: requiredText(input.reference, '资格核定批准编号'), reason: requiredText(input.reason, '资格依据', 500) };
          note = `${role.name} · ${input.disqualified ? '取消该角色资格' : '资格核验通过'}`; break;
        }
        case 'initial': {
          requireValue(s.tasks.every(t => now() >= t.cutoffAt), '过程评价截止时间尚未到达。', 409);
          const closedAt = timestamp(input.closedAt, '业务关闭时间'); const gate = acceptance(id);
          requireValue(gate && closedAt >= gate.acceptedAt && closedAt >= s.startsAt && closedAt <= now(), '须先登记业务验收，关闭时点须在验收后且已发生。', 409);
          s.initial = calculate(s, closedAt); s.stage = 'appeal'; note = '初评已发布，贡献分母包括调出者已验收积分。'; break;
        }
        case 'appeal': {
          requireValue(check && s.initial.rows.some(r => r.personId === actor.personId && r.role === input.role), '仅可对本人角色提出具体事实异议。', 403);
          requireValue(!s.appeals.some(a => !a.resolution && a.personId === actor.personId && a.role === input.role && a.checkId === check.id), '该事项已有待复核异议。', 409);
          s.appeals.push({ ...trace, id: s.appeals.length + 1, role: input.role, checkId: check.id,
            reference: requiredText(input.reference, '异议依据编号'), reason: requiredText(input.reason, '异议说明', 500) });
          note = `异议${s.appeals.length} · ${check.item}`; break;
        }
        case 'resolve': {
          const appeal = s.appeals.find(a => a.id === input.appealId); const item = card.find(c => c.id === appeal?.checkId);
          requireValue(appeal && !appeal.resolution && item.verifier === actor.capability && !s.initial.roster.some(r => r.personId === actor.personId), '须由对应其他核验人复核。', 403);
          requireValue(['uphold', 'pass', 'fail'].includes(input.decision), '请选择复核结论。');
          const reference = requiredText(input.reference, '事实更正或维持结论批准编号');
          appeal.resolution = { ...trace, decision: input.decision, reference, reason: requiredText(input.reason, '截止时点事实更正依据', 500) };
          if (input.decision !== 'uphold') {
            s.verifications[`${item.id}/${roleKey(appeal)}`] = { ...s.verifications[item.id], ...appeal.resolution,
              passedAtCutoff: input.decision === 'pass', correctedForRole: roleKey(appeal) };
          }
          note = `异议${appeal.id} · ${reference}`; break;
        }
        case 'reviewed': {
          requireValue(input.confirmed === true && s.appeals.every(a => a.resolution), '须确认异议全部办结。', 409);
          s.reviewed = calculate(s, s.initial.closedAt); s.stage = 'reviewed'; note = '复核已完成；截止后整改未回写评分。'; break;
        }
        case 'reopen': {
          note = requiredText(input.reason, '退回重算原因', 500); prior = { initial: s.initial, reviewed: s.reviewed };
          delete s.initial; delete s.reviewed; s.stage = 'collecting'; break;
        }
        case 'approve': {
          requireValue(s.initial.roster.every(r => r.personId !== actor.personId), '审批涉及本人奖励，须回避。', 403);
          requireValue(JSON.stringify(s.initial.roster) === JSON.stringify(roster(s, s.initial.closedAt)), '关闭时点名单已有变化，请退回重新核算。', 409);
          requireValue(input.confirmed === true, '请确认贡献分母、得分、资格、金额及未兑现额度。');
          const reference = requiredText(input.reference, '批准结果编号');
          const result = saveResult(id, { approvalRef: reference, closedAt: s.initial.closedAt,
            entries: s.reviewed.rows, calculation: s.reviewed }, actor, 'evaluation');
          s.approval = { ...trace, reference, version: result.version }; s.stage = 'approved'; note = `${reference} · 结算版本${result.version}`; break;
        }
      }
      s.history.push({ name: action, ...trace, note, prior });
      const { revision, ...content } = s;
      db.prepare('INSERT INTO milestone_evaluation VALUES (?,?,?) ON CONFLICT(milestone_id) DO UPDATE SET revision=excluded.revision,state_json=excluded.state_json')
        .run(id, revision + 1, JSON.stringify(content));
    });
    return view(id, actor);
  }
  return { view, change, hasStarted: id => Boolean(saved.get(id)),
    periodRoster: (id, at) => roster(getState(id), at) };
}
