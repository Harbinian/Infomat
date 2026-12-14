// Run through the actual Vite proxy, using a fresh synthetic rehearsal database.
import assert from 'node:assert/strict';
import { pmoProjectRewardsPlugin } from '../../pmo/gantt-react/plugins/pmoProjectRewardsPlugin.js';
const startsAt = '2026-11-18T00:00:00.000Z';
const dueAt = '2026-11-18T01:00:00.000Z';
const cutoffAt = '2026-11-18T02:00:00.000Z';
const closedAt = '2026-11-18T03:00:00.000Z';

async function prepare(f) {
  await f.act('period', 'pmo', { startsAt, deadline: cutoffAt });
  await f.act('task', 'pmo', {
    outcomeId: 'DEMO-CARD-V1-SCOPE',
    wbs: '1.3.7',
    workContent: '联合评审成果清单与责任签认',
    workload: 5,
    coordination: 3,
    criticality: 2,
    dueAt,
    cutoffAt,
    applicable: ['quality'],
    criteria: { quality: '清单与批准记录一致' },
    remainingReason: '全部贡献经核定，无未知份额',
  });
  for (const [personId, shareBps] of [
    ['demo-02', 4000],
    ['demo-03', 6000],
  ]) {
    await f.act('plan', 'pmo', {
      taskId: 'T001',
      personId,
      role: personId === 'demo-02' ? 'data' : 'system',
      shareBps,
      reference: 'PLAN-' + personId,
      reason: '开工前计划责任核定',
    });
  }
  await f.act('publish', 'pmo', { confirmed: true });
  await f.act('evidence', 'evidence', {
    checkId: 'T001:quality',
    reference: 'EVIDENCE-1',
    summary: '合成验收记录',
  });
  await f.act('verify', 'business-review', {
    checkId: 'T001:quality',
    passed: true,
    factAt: dueAt,
    reference: 'VERIFY-1',
    reason: '证据反映截止前事实成立',
  });
  for (const [personId, role, actor, shareBps] of [
    ['demo-02', 'data', 'business-review', 4000],
    ['demo-03', 'system', 'technical-review', 6000],
  ]) {
    await f.act('contribute', actor, {
      taskId: 'T001',
      personId,
      role,
      shareBps,
      accepted: true,
      reference: 'CONTRIB-' + personId,
      reason: '实际贡献及验收记录已核对',
    });
    await f.act('qualify', actor, {
      personId,
      role,
      disqualified: false,
      reference: 'ELIGIBLE-' + personId,
      reason: '奖励资格已核验',
    });
  }
  const accepted = await f.request('/api/milestones/blueprint/acceptance', f.cookies.settlement, {
    reference: 'BUSINESS-GATE',
    acceptedAt: cutoffAt,
  });
  assert.equal(accepted.status, 201);
}

export async function verifyRewards(server, handlers, directory, exchange) {
  pmoProjectRewardsPlugin({ directory }).configureServer({
    httpServer: server,
    middlewares: { use: (handler) => handlers.push(handler) },
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function request(path, cookie, data, method = data === undefined ? 'GET' : 'POST') {
    const req = new Request(origin + '/project-rewards' + path, {
      method,
      headers: { origin, ...(cookie ? { cookie } : {}), 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      redirect: 'error',
    });
    const res = await fetch(req.clone());

    await exchange.verify(req, res);
    const session = res.headers.get('set-cookie');
    if (session) assert.match(session, /Path=\/project-rewards\//);
    return {
      status: res.status,
      body: method === 'HEAD' ? null : await res.json(),
      cookie: session?.split(';')[0],
    };
  }
  for (const method of ['GET', 'POST', 'HEAD']) {
    const { body } = await request('/api/deployment', null, undefined, method);
    if (body) assert.equal(body.formalSettlementEnabled, false);
  }
  await request('/api/health');
  await request('/api/board');
  await request('/api/session');
  const cookies = Object.fromEntries(
    await Promise.all(
      ['pmo', 'member', 'business-review', 'technical-review', 'evidence', 'approver', 'settlement'].map(
        async (id) => {
          const response = await request('/api/session', null, { accountId: 'demo-' + id });
          assert.equal(response.status, 200);
          return [id, response.cookie];
        }
      )
    )
  );
  let state = (await request('/api/evaluation/blueprint', cookies.pmo)).body;
  async function act(action, actor, fields = {}, expected = 200) {
    const response = await request(
      `/api/evaluation/${action === 'period' ? '' : 'blueprint/'}${action}`,
      cookies[actor],
      { expectedRevision: state.revision, ...fields }
    );
    assert.equal(response.status, expected, JSON.stringify(response.body));
    if (expected === 200) state = (await request('/api/evaluation/blueprint', cookies.pmo)).body;
    return response.body;
  }

  await request('/api/mine', cookies.member);
  await request('/api/evaluation', cookies.pmo);
  const f = {
    request,
    cookies,
    act,
    get state() {
      return state;
    },
  };
  await prepare(f);
  const assignments = (await f.request('/api/assignments', f.cookies.pmo)).body;
  const moved = await f.request('/api/movements', f.cookies.pmo, {
    expectedRevision: assignments.revision,
    personId: 'demo-02',
    action: 'out',
    effectiveAt: cutoffAt,
    reason: '合成调出记录',
  });
  assert.equal(moved.status, 201);
  await f.act('initial', 'pmo', { closedAt });
  const rows = f.state.initial;
  assert.equal(rows.find((r) => r.personId === 'demo-02').amountFen, 0);
  assert.equal(rows.find((r) => r.personId === 'demo-03').amountFen, 1800000);
  assert.equal(f.state.summary.unpaidFen, 1200000);
  const mine = (await f.request('/api/evaluation/blueprint', f.cookies.member)).body;
  assert.ok(mine.initial.every((r) => r.personId === 'demo-02'));
  await f.act('reviewed', 'pmo', { confirmed: true });
  await f.act('approve', 'approver', { reference: 'NEW-CONTRIB-APPROVAL', confirmed: true });
  const settled = (
    await f.request(`/api/milestones/blueprint/settlement?at=${closedAt}`, f.cookies.settlement)
  ).body;
  const version = settled.versions[0];
  assert.equal(version.totalContributionPoints, 10);
  assert.equal(version.rows.find((r) => r.personId === 'demo-02').contributionPoints, 4);
  assert.equal(version.calculationVersion, 'accepted-contribution-v1');
  const paid = { expectedVersion: version.version, reference: 'DEMO-PAYMENT', paidAt: closedAt };
  assert.equal(
    (await f.request('/api/milestones/blueprint/payment', f.cookies.settlement, paid)).status,
    201
  );
  assert.equal(
    (await f.request('/api/milestones/blueprint/payment', f.cookies.settlement, paid)).status,
    409
  );
  const again = await f.request('/api/milestones/blueprint/results', f.cookies.settlement, { entries: [] });
  assert.equal(again.status, 409);

  await request('/api/session/logout', cookies.member, undefined, 'POST');
  assert.equal((await request('/api/session', cookies.member)).body.account, null);
}
