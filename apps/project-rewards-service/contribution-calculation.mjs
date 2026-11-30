import { requireValue } from './validation.mjs';

export const calculationVersion = 'accepted-contribution-v1';
export const dimensions = Object.freeze([
  { id: 'quality', label: '交付质量与准确性', weight: 35, verifier: 'business' },
  { id: 'timeliness', label: '节点履约', weight: 20, verifier: 'business' },
  { id: 'effect', label: '落地效果', weight: 20, verifier: 'technical' },
  { id: 'coordination', label: '协同与资源履责', weight: 15, verifier: 'business' },
  { id: 'handover', label: '证据与成果移交', weight: 10, verifier: 'technical' },
]);
export const roleKey = row => `${row.personId}/${row.role}`;
const gcd = (a, b) => b ? gcd(b, a % b) : a;
function fraction(n, d = 1n) {
  requireValue(d > 0n, '计算分母必须大于零。');
  const g = gcd(n < 0n ? -n : n, d) || 1n;
  return { n: n / g, d: d / g };
}
const plus = (a, b) => fraction(a.n * b.d + b.n * a.d, a.d * b.d);
const minus = (a, b) => fraction(a.n * b.d - b.n * a.d, a.d * b.d);
const times = (a, n, d = 1n) => fraction(a.n * n, a.d * d);
const clamp = a => a.n < 0n ? fraction(0n) : a;
const number = a => Number(a.n) / Number(a.d);
const serialized = a => ({ numerator: a.n.toString(), denominator: a.d.toString() });

export function basisPoints(value, label = '份额') {
  requireValue(Number.isSafeInteger(value) && value >= 0 && value <= 10000, `${label}须为0至10000的整数，精确到0.01%。`);
  return value;
}

export function budgetPoints(task) {
  requireValue(Number.isInteger(task.workload) && task.workload >= 1 && task.workload <= 5 &&
    Number.isInteger(task.coordination) && task.coordination >= 0 && task.coordination <= 3 &&
    Number.isInteger(task.criticality) && task.criticality >= 0 && task.criticality <= 2,
  '任务积分须按工作量1—5分、协同0—3分、关键性0—2分核定。');
  return task.workload + task.coordination + task.criticality;
}

export function makeChecks(tasks) {
  return tasks.flatMap(task => dimensions.filter(d => task.applicable.includes(d.id)).map(d => ({
    ...d, dimensionId: d.id, id: `${task.id}:${d.id}`, taskId: task.id,
    wbs: task.wbs, wbsDisplay: task.wbsDisplay, item: `${task.workContent} · ${d.label}`,
    criterion: task.criteria[d.id], budgetPoints: budgetPoints(task), cutoffAt: task.cutoffAt, dueAt: task.dueAt,
  })));
}

function factor(score) {
  if (!score) return fraction(0n);
  for (const [threshold, numerator, denominator] of [[90, 1n, 1n], [80, 4n, 5n], [70, 1n, 2n]]) {
    if (score.n >= BigInt(threshold) * score.d) return fraction(numerator, denominator);
  }
  return fraction(0n);
}

// All rounding happens once, after multiplying the exact contribution share and
// score factor. No role-count divisor or transfer/participation factor is used.
export function calculateContributions({ tasks, roster, verifications, contributions, events = [],
  qualifications = {}, budgetFen = 3000000, pmoSampleScope }) {
  requireValue(['all-valid', 'eligible-active'].includes(pmoSampleScope), '须先明确PMO平均分的取样范围。', 409);
  requireValue(Number.isSafeInteger(budgetFen) && budgetFen >= 0, '本轮额度无效。');
  const indexed = new Map(roster.map(r => [roleKey(r), r]));
  requireValue(indexed.size === roster.length, '同一人员角色不能重复登记。');
  const points = new Map(roster.map(r => [roleKey(r), 0n]));
  const details = new Map(roster.map(r => [roleKey(r), []]));
  const weights = new Map(roster.map(r => [roleKey(r), new Map()]));
  const checks = makeChecks(tasks);
  const seenTasks = new Set();
  for (const task of tasks) {
    requireValue(!seenTasks.has(task.id), '同一成果不能重复计分。'); seenTasks.add(task.id);
    const b = BigInt(budgetPoints(task));
    let actualTotal = 0; let plannedTotal = 0;
    const planKeys = new Set();
    for (const plan of task.plans) {
      const key = roleKey(plan);
      requireValue(indexed.has(key) && !planKeys.has(key), '任务计划含重复或无效角色。'); planKeys.add(key);
      requireValue(typeof qualifications[key]?.disqualified === 'boolean', `${indexed.get(key).name}的角色奖励资格尚未核验。`, 409);
      basisPoints(plan.shareBps, '计划责任份额');
      requireValue(plan.shareBps > 0, '应考核角色的计划责任份额须大于零。');
      plannedTotal += plan.shareBps;
      requireValue(plannedTotal <= 10000, '任务计划责任份额合计超过100%。');
      const proof = contributions[`${task.id}/${key}`];
      requireValue(proof && typeof proof.accepted === 'boolean', `${task.workContent}的角色贡献尚未核验。`, 409);
      basisPoints(proof.shareBps, '实际贡献份额'); actualTotal += proof.shareBps;
      const units = proof.accepted ? b * BigInt(proof.shareBps) : 0n;
      points.set(key, points.get(key) + units);
      details.get(key).push({ taskId: task.id, outcomeId: task.outcomeId, wbs: task.wbs, wbsDisplay: task.wbsDisplay,
        workContent: task.workContent, budgetPoints: Number(b), plannedBps: plan.shareBps,
        shareBps: proof.shareBps, accepted: proof.accepted, contributionPoints: Number(units) / 10000,
        reference: proof.reference, reason: proof.reason });
      for (const check of checks.filter(c => c.taskId === task.id)) {
        const verification = verifications[`${check.id}/${key}`] || verifications[check.id];
        requireValue(verification && typeof verification.passedAtCutoff === 'boolean', `${check.item}缺少截止时点评分核验。`, 409);
        const map = weights.get(key);
        const item = map.get(check.dimensionId) || { total: 0n, passed: 0n, checks: [] };
        const weight = b * BigInt(plan.shareBps);
        item.total += weight;
        if (verification.passedAtCutoff) item.passed += weight;
        item.checks.push({ ...check, plannedPoints: Number(weight) / 10000, verification });
        map.set(check.dimensionId, item);
      }
    }
    requireValue(actualTotal <= 10000, `${task.workContent}的实际贡献份额超过100%。`);
    requireValue(actualTotal === 10000 || task.remainingReason?.trim(), `${task.workContent}须说明未计奖份额，不能将未知份额按零补齐。`, 409);
  }
  const penalties = new Map(roster.map(r => [roleKey(r), fraction(0n)]));
  const eventKeys = new Set();
  for (const event of events) {
    requireValue(event.eventId?.trim() && event.approvalRef?.trim() && [2, 5, 10, 20].includes(event.basePoints), '失职事件须有统一事件编号、批准编号和核定基础扣分。');
    const key = roleKey(event);
    requireValue(indexed.has(key), '失职事件角色不在本轮核算名单中。');
    const unique = `${event.eventId}/${key}`;
    requireValue(!eventKeys.has(unique), '同一事件对同一角色不能重复扣分。'); eventKeys.add(unique);
    basisPoints(event.responsibilityBps, '事件责任比例');
    const related = events.filter(e => e.eventId === event.eventId);
    requireValue(related.every(e => e.basePoints === event.basePoints) &&
      related.reduce((sum, e) => sum + e.responsibilityBps, 0) <= 10000, '同一事件基础扣分须一致，各角色责任合计不得超过100%。');
    penalties.set(key, plus(penalties.get(key), fraction(BigInt(event.basePoints * event.responsibilityBps), 10000n)));
  }
  const scores = new Map();
  const dimensionResults = new Map();
  for (const role of roster.filter(r => r.role !== 'pmo')) {
    const key = roleKey(role); const map = weights.get(key);
    let sum = fraction(0n); let activeWeight = 0; const result = [];
    for (const dimension of dimensions) {
      const item = map.get(dimension.id);
      if (!item?.total) continue;
      const value = fraction(100n * item.passed, item.total);
      sum = plus(sum, times(value, BigInt(dimension.weight)));
      activeWeight += dimension.weight;
      result.push({ id: dimension.id, label: dimension.label, weight: dimension.weight,
        score: number(value), exact: serialized(value), checks: item.checks });
    }
    const score = activeWeight ? clamp(minus(times(sum, 1n, BigInt(activeWeight)), penalties.get(key))) : null;
    scores.set(key, score); dimensionResults.set(key, result);
  }
  // Membership/qualification changes do not delete already valid score samples.
  const samples = roster.filter(r => r.role !== 'pmo' && (pmoSampleScope === 'all-valid' ||
    (r.active && !qualifications[roleKey(r)]?.disqualified))).map(r => scores.get(roleKey(r))).filter(Boolean);
  const average = samples.length ? times(samples.reduce(plus, fraction(0n)), 1n, BigInt(samples.length)) : null;
  for (const role of roster.filter(r => r.role === 'pmo')) {
    const key = roleKey(role);
    scores.set(key, average ? clamp(minus(average, penalties.get(key))) : null);
  }
  const totalUnits = [...points.values()].reduce((a, b) => a + b, 0n);
  const rows = roster.map(role => {
    const key = roleKey(role); const score = scores.get(key); const k = factor(score);
    const qualified = role.active && !qualifications[key]?.disqualified && score !== null && points.get(key) > 0n;
    const base = totalUnits ? fraction(BigInt(budgetFen) * points.get(key), totalUnits) : fraction(0n);
    const amount = qualified ? times(base, k.n, k.d) : fraction(0n);
    const amountFen = Number(amount.n / amount.d);
    return { ...role, calculationVersion, score: score ? number(score) : null,
      scoreExact: score ? serialized(score) : null, factor: number(k), qualified,
      qualificationReason: !role.active ? '关闭前已调出' : qualifications[key]?.disqualified ? '经批准取消资格' : !score ? '无应考核任务或有效取分' : '',
      contributionPoints: Number(points.get(key)) / 10000,
      contributionUnits: points.get(key).toString(), totalContributionPoints: Number(totalUnits) / 10000,
      contributionShare: totalUnits ? Number(points.get(key)) / Number(totalUnits) : 0,
      baseFen: number(base), baseExact: serialized(base), amountFen,
      amountBeforeRounding: serialized(amount), penalty: number(penalties.get(key)),
      pmoAverage: role.role === 'pmo' && average ? number(average) : null,
      dimensions: dimensionResults.get(key) || [], contributions: details.get(key),
      events: events.filter(e => roleKey(e) === key), qualification: qualifications[key] || null };
  });
  const totalFen = rows.reduce((sum, r) => sum + r.amountFen, 0);
  requireValue(totalFen <= budgetFen, '本轮奖金超出批准额度。');
  return { calculationVersion, budgetFen, totalFen, unpaidFen: budgetFen - totalFen,
    totalContributionPoints: Number(totalUnits) / 10000, totalContributionUnits: totalUnits.toString(),
    pmoSampleCount: samples.length, rows };
}
