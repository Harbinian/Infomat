// The confirmed approval route supersedes risk-based routing. GLTX-JY-27-A §§5–6 still govern evidence and follow-up.
// Principals, ownership and core-data flags must come from trusted server context.
import { check, isDigital, isManager, nonempty, validHash } from './security.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const workflow = 'APPLICANT_DIGITAL_GM_V1';
const stages = {
  DIGITAL: '数字工程室审核',
  GM: '总经理终审',
  REJECTED: '已驳回，需另建申请',
  RELEASED: '已授权下发',
  VERIFY: '申请部门业务验证',
  ACCEPT: '申请部门复核验证结果',
  REASSESS: '验证异常，待技术复评',
  FOLLOWUP: '等待关联更正单完成验证和关闭',
  ARCHIVE: '台账归档',
  EVALUATE: '责任考核',
  EVALUATION_CONFIRM: '分管领导确认评价',
  RECTIFY: '申请部门整改复盘',
  RECHECK: '整改复查',
  GM_CLOSE: '总经理确认关闭',
  CLOSED: '已验证并关闭',
};
const risks = { 1: '一级 · 低风险', 2: '二级 · 中风险', 3: '三级 · 高风险', 4: '四级 · 重大风险' };
const field = (type, id, label) => ({ id, label, type, required: true });
const flag = (id, label) => field('checkbox', id, label);
const evidence = (label) => field('file', 'evidence', label);
const select = (id, label, values) => ({
  ...field('select', id, label),
  options: Object.entries(values).map(([value, label]) => ({ value, label })),
});

export const applicationFields = [
  flag('controlled', '已核实系统常规功能无法修复，需受控更正'),
  flag('verified', '已完成部门内部核实，申请材料包含事实、原因责任、影响和整改验证方案'),
  select('risk', '建议风险等级', risks),
  select('urgency', '紧急程度', { NORMAL: '常规', URGENT: '紧急' }),
  evidence('申请单、原始依据及证明附件（合并上传）'),
];

function requireValue(condition, message, status = 422) {
  check(condition, status, message);
}

function beijingTime(value) {
  requireValue(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value), 'INVALID_WINDOW');
  const time = Date.parse(value + ':00+08:00');
  requireValue(
    Number.isFinite(time) && new Date(time + 8 * HOUR).toISOString().slice(0, 16) === value,
    'INVALID_WINDOW'
  );
  return time;
}

function validateFields(fields, inputs) {
  requireValue(
    inputs &&
      typeof inputs === 'object' &&
      !Array.isArray(inputs) &&
      Object.keys(inputs).length === fields.length,
    'INVALID_POLICY_INPUTS'
  );
  for (const { id, type, options } of fields) {
    requireValue(Object.hasOwn(inputs, id), 'MISSING_POLICY_INPUT');
    const value = inputs[id];
    if (type === 'checkbox') requireValue(value === true, 'CONFIRMATION_REQUIRED');
    else if (type === 'file') requireValue(validHash(value), 'EVIDENCE_REQUIRED');
    else if (type === 'select')
      requireValue(
        options.some((option) => option.value === value),
        'INVALID_POLICY_OPTION'
      );
    else if (type === 'datetime-local') beijingTime(value);
    else requireValue(false, 'UNKNOWN_POLICY_FIELD');
  }
}

export function validateApplication(payload) {
  validateFields(applicationFields, payload?.inputs);
}

function move(t, stage) {
  t.stage = stage;
  t.stage_label = stages[stage];
}

export function startReview(t) {
  validateApplication(t.payload);
  requireValue(
    nonempty(t.applicant?.id) && nonempty(t.applicant.department) && nonempty(t.applicant.line),
    'MISSING_APPLICANT'
  );
  requireValue(
    Array.isArray(t.owners) &&
      t.owners.length > 0 &&
      t.owners.every((x) => nonempty(x)) &&
      new Set(t.owners).size === t.owners.length,
    'MISSING_OWNERS'
  );
  t.workflow = workflow;
  t.signatures = [];
  move(t, 'DIGITAL');
}

export function startVerification(t, now = Date.now()) {
  requireValue(t.stage === 'RELEASED' && nonempty(t.operator_id), 'RELEASE_REQUIRED');
  t.verified = false;
  if (t.risk === '2') t.verification_due = (Math.floor((now + 8 * HOUR) / DAY) + 1) * DAY - 8 * HOUR;
  move(t, 'VERIFY');
}

// A successful new write cannot by itself close the originating exception.
export function resolveFollowup(t, child) {
  requireValue(
    t.state === 'COMPLETED' &&
      t.stage === 'FOLLOWUP' &&
      t.requires_new_ticket &&
      nonempty(child?.id) &&
      child.id !== t.id &&
      (child.followup?.root_id ?? child.parent_ticket_id) === t.id &&
      child.state === 'COMPLETED' &&
      child.stage === 'CLOSED' &&
      child.verified === true &&
      ['table', 'record_id', 'field'].every(
        (key) => t.payload[key] != null && child.payload?.[key] === t.payload[key]
      ),
    'INVALID_FOLLOWUP'
  );
  t.requires_new_ticket = false;
  t.resolved_by = child.id;
  t.child_id = null;
  move(t, 'VERIFY');
}

function assessmentRisk(t) {
  const floor = Math.max(
    t.core ? 4 : 1,
    Number(t.payload.inputs.risk),
    Number(t.risk || 1),
    Number(t.risk_floor || 1)
  );
  return select(
    'risk',
    '技术评定风险等级',
    Object.fromEntries(Object.entries(risks).filter(([key]) => Number(key) >= floor))
  );
}

function assess(t, actor, inputs, now) {
  const start = beijingTime(inputs.window_start);
  const end = beijingTime(inputs.window_end);
  requireValue(start < end && end > now, 'INVALID_WINDOW');
  t.window_start = start;
  t.window_end = end;
  t.risk = inputs.risk;
  t.assessor_id = actor.id;
  t.reviewer_id = actor.id;
  move(t, 'GM');
}

function approve(t, actor) {
  requireValue(
    nonempty(t.assessor_id) &&
      t.assessor_id === t.reviewer_id &&
      t.assessor_id !== t.applicant.id &&
      t.window_start < t.window_end,
    'INCOMPLETE_REVIEW'
  );
  t.authorizer_id = actor.id;
  // The command identifies the final authorizer. Only the data plane performs the write.
  t.operator_id = actor.id;
  move(t, 'RELEASED');
  return 'APPROVED_QUEUED';
}

function close(t) {
  requireValue(t.verified === true, 'VERIFICATION_REQUIRED');
  move(t, 'CLOSED');
}

function finishEvaluation(t) {
  t.major = t.risk === '4' || t.trigger === 'MAJOR' || t.rating === 'E';
  if (Number(t.risk) >= 3 || t.trigger !== 'NONE' || ['C', 'D', 'E'].includes(t.rating)) move(t, 'RECTIFY');
  else close(t);
}

function task(id, label, fields, apply) {
  return { id, label, fields, apply };
}
const reject = task(
  'reject',
  '驳回申请',
  [
    select('reason', '驳回原因', {
      INCOMPLETE: '申请材料不清',
      INCORRECT: '正确值或依据不明',
      SCOPE: '影响范围不清',
      NORMAL: '常规功能可以修复',
      UNSAFE: '执行条件不具备',
      DENIED: '未同意授权',
    }),
    evidence('驳回意见及补充要求'),
  ],
  (t) => {
    move(t, 'REJECTED');
    return 'REJECTED';
  }
);
const failed = task('fail', '验证异常，退回技术评估', [evidence('异常反馈和核对依据')], (t) =>
  move(t, 'REASSESS')
);

function reviewTasks(t, actor, role) {
  // Never reinterpret a historical approval, including an older stage also named GM.
  if (t.workflow !== workflow || actor.id === t.applicant.id) return [];
  if (t.stage === 'DIGITAL' && isDigital(actor))
    return [
      task(
        'assess',
        '数字工程室审核通过',
        [
          assessmentRisk(t),
          field('datetime-local', 'window_start', '执行窗口开始（北京时间）'),
          field('datetime-local', 'window_end', '执行窗口结束（北京时间）'),
          flag('scope', '已核对申请依据、原值、正确值、变更范围及上下游影响'),
          flag('classified', '已按第 5.4 条核对风险，跨线条重大事项和公司级影响按四级办理'),
          flag('ready', '已确认备份、回滚方案、操作步骤、执行窗口、验证责任和关闭条件'),
          evidence('审核意见、备份与回滚依据，按风险附专项方案和演练记录'),
        ],
        assess
      ),
      reject,
    ];
  if (t.stage === 'GM' && role('GM') && actor.id !== t.assessor_id)
    return [
      task(
        'approve',
        '总经理终审通过',
        [
          flag('ready', '已核对数字工程室意见，同意在指定窗口内按申请范围执行'),
          ...(t.risk === '4'
            ? [select('meeting', '会议审议', { NONE: '无需会议审议', DONE: '已审议，记录附后' })]
            : []),
          evidence('终审意见及适用的审议记录'),
        ],
        approve
      ),
      reject,
    ];
  return [];
}

function postTasks(t, actor, role) {
  switch (t.stage) {
    case 'VERIFY':
      if (role('VERIFIER') && actor.id !== t.operator_id)
        return [
          task(
            'verify',
            '业务验证通过',
            [flag('passed', '已核对更正结果、单据、流程、报表及上下游影响'), evidence('业务验证记录')],
            (ticket, verifier, inputs, now) => {
              ticket.verifier_id = verifier.id;
              ticket.verification_overdue = Boolean(
                ticket.verification_due && now >= ticket.verification_due
              );
              move(ticket, 'ACCEPT');
            }
          ),
          failed,
        ];
      break;
    case 'ACCEPT':
      if (role('DEPT_HEAD') && ![t.verifier_id, t.operator_id].includes(actor.id))
        return [
          task('accept', '确认业务验证结果', [evidence('部门复核意见')], () => {
            t.verified = true;
            move(t, 'ARCHIVE');
          }),
          failed,
        ];
      break;
    case 'REASSESS':
      if (role('IT'))
        return [
          task(
            'reevaluate',
            '记录技术复评结论',
            [
              assessmentRisk(t),
              select('resolution', '处理方案', {
                REAUTHORIZE: '调整方案，另单重新授权',
                ROLLBACK: '申请回滚，另单重新授权',
                RESOLVED: '已按授权方案处理异常，无需再次改库，重新验证',
              }),
              evidence('复评、风险判定、授权依据和异常处理记录'),
            ],
            (ticket, it, inputs) => {
              ticket.risk = inputs.risk;
              ticket.requires_new_ticket = inputs.resolution !== 'RESOLVED';
              move(ticket, ticket.requires_new_ticket ? 'FOLLOWUP' : 'VERIFY');
            }
          ),
        ];
      break;
    case 'ARCHIVE':
      if (role('PLANNER'))
        return [
          task(
            'archive',
            '归档并登记整改触发情况',
            [
              flag('complete', '已归集申请、复核、授权、执行、验证和异常处理证据'),
              select('trigger', '整改复盘情形（多项在记录中列明）', {
                NONE: '无其他触发情形',
                REPEAT: '重复发生',
                MISREPRESENT: '材料失真',
                IMPACT: '影响扩大',
                CONDUCT: '隐瞒迟报、规避审批或拒绝配合',
                PERFORMANCE: '绩效评价或数据治理要求',
                MAJOR: '重大责任事项',
              }),
              evidence('更正台账、证据索引和责任事实'),
            ],
            (ticket, planner, inputs) => {
              ticket.trigger = inputs.trigger;
              move(ticket, 'EVALUATE');
            }
          ),
        ];
      break;
    case 'EVALUATE':
      if (role('HR'))
        return [
          task(
            'evaluate',
            '登记责任考核结论',
            [
              flag('evaluated', '已综合核对影响、时效、频次、数量、上报、申请质量、整改和验证情况'),
              select('rating', '评价档位', {
                A: '主动纠偏',
                B: '一般差错',
                C: '管理失误',
                D: '严重管理问题',
                E: '重大责任事项',
              }),
              select('leader', '申请部门分管领导确认', { NO: '无需确认', YES: '提请确认' }),
              evidence('绩效处理、整改要求及通报记录'),
            ],
            (ticket, hr, inputs) => {
              ticket.rating = inputs.rating;
              if (inputs.leader === 'YES') move(ticket, 'EVALUATION_CONFIRM');
              else finishEvaluation(ticket);
            }
          ),
        ];
      break;
    case 'EVALUATION_CONFIRM':
      if (role('LEADER'))
        return [task('confirm_evaluation', '确认责任评价', [evidence('确认记录')], finishEvaluation)];
      break;
    case 'RECTIFY':
      if (role('DEPT_HEAD'))
        return [
          task('rectify', '提交整改闭环报告', [evidence('整改措施、责任、时限、结果和防止复发措施')], () => {
            t.rechecks = [];
            move(t, 'RECHECK');
          }),
        ];
      break;
    case 'RECHECK': {
      const parties = [...t.owners.map((dept) => 'OWNER:' + dept), 'PLANNER', 'HR'];
      const party = parties.find(
        (key) =>
          !t.rechecks.includes(key) &&
          (key.startsWith('OWNER:') ? role('OWNER') && key === 'OWNER:' + actor.department : role(key))
      );
      if (party)
        return [
          task('recheck', '整改复查通过', [evidence('整改复查结论和关闭依据')], () => {
            t.rechecks.push(party);
            if (t.rechecks.length === parties.length) {
              if (t.major) move(t, 'GM_CLOSE');
              else close(t);
            }
          }),
          task('return_report', '退回补充整改', [evidence('未通过事项和整改要求')], (t) =>
            move(t, 'RECTIFY')
          ),
        ];
      break;
    }
    case 'GM_CLOSE':
      if (role('GM')) return [task('close', '确认重大事项关闭', [evidence('重大事项确认记录')], close)];
      break;
  }
  return [];
}

function tasks(t, actor) {
  if (!nonempty(actor?.id) || !Array.isArray(actor.roles)) return [];
  function role(name) {
    if (!actor.roles.includes(name)) return false;
    switch (name) {
      case 'DEPT_HEAD':
      case 'VERIFIER':
        return actor.department === t.applicant.department;
      case 'OWNER':
        return t.owners.includes(actor.department);
      case 'IT':
      case 'PLANNER':
        return actor.department === '经营发展部';
      case 'HR':
        return actor.department === '行政人事部';
      case 'LEADER':
        return actor.line === t.applicant.line;
      case 'GM':
        return isManager(actor);
      default:
        return false;
    }
  }
  if (t.state === 'PENDING_REVIEW') return reviewTasks(t, actor, role);
  if (t.state === 'COMPLETED') return postTasks(t, actor, role);
  return [];
}

const describe = ({ id, label, fields }) => ({ id, label, fields });

export function actionsFor(t, actor) {
  return tasks(t, actor).map(describe);
}

export function decide(t, actor, decision, now = Date.now()) {
  const choice = tasks(t, actor).find((item) => item.id === decision?.action);
  requireValue(choice, 'ACTION_FORBIDDEN', 403);
  requireValue(Object.keys(decision).length === 2, 'INVALID_DECISION');
  validateFields(choice.fields, decision.inputs);
  if (choice.id === 'approve') {
    requireValue(now < t.window_end, 'OUTSIDE_EXECUTION_WINDOW');
  }
  const outcome = choice.apply(t, actor, decision.inputs, now);
  t.last_action = describe(choice);
  return outcome;
}
