import { DatabaseSync } from 'node:sqlite';
import { demoPeople, milestoneBudgetFen, milestones, roleLabels } from './demo-data.mjs';
import { createEvaluation } from './contribution-evaluation.mjs';
import { calculateContributions, calculationVersion, roleKey } from './contribution-calculation.mjs';
import { contributionRules } from './contribution-rules.mjs';
import { requireValue, requiredText, timestamp } from './validation.mjs';

function rolesFrom(value) {
  requireValue(Array.isArray(value) && value.length > 0 && new Set(value).size === value.length &&
    value.every(role => typeof role === 'string' && Object.hasOwn(roleLabels, role)), '请选择实际承担的角色，每个角色登记一次。');
  return [...value].sort();
}

export function openDemoStore(file, now = () => new Date().toISOString(), rules = contributionRules) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS movements (
      id INTEGER PRIMARY KEY,
      person_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('in', 'out')),
      roles_json TEXT NOT NULL,
      effective_at TEXT NOT NULL,
      reason TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      UNIQUE (person_id, effective_at)
    );
    CREATE TABLE IF NOT EXISTS acceptance (
      milestone_id TEXT PRIMARY KEY,
      reference TEXT NOT NULL,
      accepted_at TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS results (
      milestone_id TEXT NOT NULL REFERENCES acceptance(milestone_id),
      version INTEGER NOT NULL,
      approval_ref TEXT NOT NULL,
      closed_at TEXT NOT NULL,
      roster_revision INTEGER NOT NULL,
      snapshot_json TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (milestone_id, version),
      UNIQUE (milestone_id, approval_ref)
    );
    CREATE TABLE IF NOT EXISTS payments (
      milestone_id TEXT PRIMARY KEY,
      version INTEGER NOT NULL,
      reference TEXT NOT NULL,
      paid_at TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      FOREIGN KEY (milestone_id, version) REFERENCES results(milestone_id, version)
    );
  `);

  function write(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const insertMovement = db.prepare(`
    INSERT INTO movements (person_id, action, roles_json, effective_at, reason, actor_id, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const revision = () => db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM movements').get().id;
  write(() => {
    if (revision() > 0) return;
    const seededAt = '2026-01-01T00:00:00.000Z';
    for (const person of demoPeople.filter(person => person.roles.length)) {
      insertMovement.run(person.id, 'in', JSON.stringify(person.roles), seededAt, '建立合成演练名单', 'demo-seed', seededAt);
    }
  });

  function rosterAt(at) {
    const current = new Map();
    const events = db.prepare('SELECT * FROM movements WHERE effective_at <= ? ORDER BY effective_at, id').all(at);
    for (const event of events) {
      if (event.action === 'out') current.delete(event.person_id);
      else current.set(event.person_id, { roles: JSON.parse(event.roles_json), joinedAt: event.effective_at });
    }
    return demoPeople.map(({ id, name, leadership }) => ({
      id, name, leadership, active: current.has(id), roles: current.get(id)?.roles ?? [],
      joinedAt: current.get(id)?.joinedAt
    }));
  }

  function getMilestone(id) {
    const item = milestones.find(milestone => milestone.id === id);
    requireValue(item, '里程碑不存在。', 404);
    return item;
  }

  function latest(id) {
    return db.prepare('SELECT * FROM results WHERE milestone_id = ? ORDER BY version DESC LIMIT 1').get(id);
  }

  function payment(id) {
    return db.prepare('SELECT * FROM payments WHERE milestone_id = ?').get(id);
  }

  function approvalView(row) {
    const paid = payment(row.milestone_id);
    return {
      milestoneId: row.milestone_id,
      version: row.version,
      approvalRef: row.approval_ref,
      closedAt: row.closed_at,
      recordedAt: row.recorded_at,
      actorId: row.actor_id,
      paidAt: paid?.version === row.version ? paid.paid_at : null,
      ...JSON.parse(row.snapshot_json)
    };
  }

  function approvalRoster(at) {
    return rosterAt(at).filter(person => person.active && !person.leadership)
      .flatMap(person => person.roles.map(role => ({ personId: person.id, name: person.name, role, joinedAt: person.joinedAt })));
  }

  function contributionRoster(startsAt, at) {
    const periods = new Map();
    const open = new Map();
    const events = db.prepare('SELECT * FROM movements WHERE effective_at <= ? ORDER BY effective_at,id').all(at);
    for (const event of events) {
      if (event.action === 'in') open.set(event.person_id, event);
      else {
        const begin = open.get(event.person_id);
        if (begin && event.effective_at > startsAt) {
          for (const role of JSON.parse(begin.roles_json)) periods.set(`${event.person_id}/${role}`, begin.effective_at);
        }
        open.delete(event.person_id);
      }
    }
    for (const [personId, event] of open) {
      for (const role of JSON.parse(event.roles_json)) periods.set(`${personId}/${role}`, event.effective_at);
    }
    const active = new Map(approvalRoster(at).map(r => [roleKey(r), r]));
    return [...periods].flatMap(([key, joinedAt]) => {
      const [personId, role] = key.split('/'); const person = demoPeople.find(p => p.id === personId);
      return person && !person.leadership ? [{ personId, name: person.name, role, joinedAt,
        active: active.has(key) }] : [];
    }).sort((a, b) => roleKey(a).localeCompare(roleKey(b)));
  }

  const acceptance = id => db.prepare('SELECT accepted_at AS acceptedAt, reference FROM acceptance WHERE milestone_id = ?').get(id);

  function saveResult(id, input, actor, source) {
    const previous = latest(id);
    const gate = acceptance(id);
    requireValue(gate, '登记已确认的验收证据后再生成结算版本。', 409);
    requireValue(!payment(id), '该轮已发放，当前入口用于发放前的结果登记。', 409);
    const closedAt = timestamp(input.closedAt, '关闭时间');
    requireValue(closedAt >= gate.acceptedAt && closedAt <= now(), '关闭时间应在验收确认之后且已发生。');
    const approvalRef = requiredText(input.approvalRef, '批准结果编号');
    requireValue(!db.prepare('SELECT 1 FROM results WHERE milestone_id = ? AND approval_ref = ?').get(id, approvalRef),
      '该批准结果已登记。', 409);
    requireValue(input.calculation?.calculationVersion === calculationVersion && input.calculation.inputs,
      '须从贡献台账、截止时点评分和审批流程生成结果，不能使用旧格式金额明细。', 409);
    // Other rounds may be approved after this card was created or reviewed.
    // Recheck under the approval transaction rather than trusting the draft check.
    const countedOutcomes = new Set(input.entries.flatMap(r => (r.contributions || [])
      .filter(c => c.contributionPoints > 0).map(c => c.outcomeId)));
    const eventIds = new Set(input.calculation.inputs.events.map(e => e.eventId));
    for (const row of db.prepare('SELECT snapshot_json FROM results WHERE milestone_id <> ?').all(id)) {
      const other = JSON.parse(row.snapshot_json);
      requireValue(!other.rows?.some(r => r.contributions?.some(c => c.contributionPoints > 0 && countedOutcomes.has(c.outcomeId))),
        '该成果范围已在另一轮次核定贡献，请退回复核本轮新增范围，不重复计奖。', 409);
      requireValue(!other.rows?.some(r => r.events?.some(e => eventIds.has(e.eventId))),
        '该失职事件已在另一轮次应用，请退回复核，避免重复扣分。', 409);
    }
    const roster = contributionRoster(input.calculation.inputs.startsAt, closedAt);
    requireValue(Array.isArray(input.entries) && input.entries.length === roster.length, '明细须覆盖关闭名单的全部计奖角色。');
    const supplied = new Map(input.entries.map(entry => {
      requireValue(entry && typeof entry === 'object' && !Array.isArray(entry), '存在无效的角色明细。');
      return [roleKey(entry), entry];
    }));
    requireValue(supplied.size === roster.length && roster.every(entry => supplied.has(roleKey(entry))),
      '计奖角色与关闭名单不一致，请核对调入、调出和领导层排除情况。');
    const calculation = calculateContributions({ ...input.calculation.inputs, roster, budgetFen: milestoneBudgetFen,
      pmoSampleScope: rules.pmoSampleScope });
    const { rows, totalFen } = calculation;
    requireValue(rows.every(row => row.amountFen === supplied.get(roleKey(row)).amountFen &&
      row.contributionUnits === supplied.get(roleKey(row)).contributionUnits), '输入快照与批准明细不一致，请退回复核。', 409);
    requireValue(totalFen <= milestoneBudgetFen, '本轮应发总额超出3万元。');
    const snapshot = { ...calculation, headcount: new Set(rows.map(row => row.personId)).size,
      roleCount: rows.length, inputs: input.calculation.inputs, source };
    const version = (previous?.version ?? 0) + 1;
    db.prepare('INSERT INTO results VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, version, approvalRef, closedAt, revision(), JSON.stringify(snapshot), actor.id, now());
    return approvalView(latest(id));
  }

  const evaluation = createEvaluation({ db, now, write, rosterForPeriod: contributionRoster,
    acceptance, latest, saveResult, rules });

  return {
    close: () => db.close(),
    evaluation,

    board() {
      return milestones.map(item => ({
        ...item,
        budgetFen: milestoneBudgetFen,
        status: payment(item.id) ? 'paid' : latest(item.id) ? 'approved' :
          db.prepare('SELECT 1 FROM acceptance WHERE milestone_id = ?').get(item.id) ? 'accepted' : 'pending'
      }));
    },

    assignments() {
      const at = now();
      const changes = db.prepare(`
        SELECT id, person_id AS personId, action, roles_json AS rolesJson, reason,
          effective_at AS effectiveAt, recorded_at AS recordedAt, actor_id AS actorId
        FROM movements WHERE actor_id <> 'demo-seed' ORDER BY id DESC
      `).all();
      return { asOf: at, revision: revision(), roster: rosterAt(at), changes };
    },

    recordMovement(input, actor) {
      return write(() => {
        const person = demoPeople.find(item => item.id === input.personId);
        requireValue(person, '请选择有效的项目人员。');
        requireValue(input.expectedRevision === revision(), '名单已有变化，请核对最新状态后再次提交。', 409);
        requireValue(['in', 'out'].includes(input.action), '请选择调入或调出。');
        const effectiveAt = timestamp(input.effectiveAt, '生效时间');
        const reason = requiredText(input.reason, '调配原因');
        const roles = input.action === 'in' ? rolesFrom(input.roles) : [];
        const history = db.prepare('SELECT action, effective_at FROM movements WHERE person_id = ? ORDER BY effective_at')
          .all(person.id);
        requireValue(!history.some(event => event.effective_at === effectiveAt),
          '该人员在同一时刻已有调配记录。', 409);
        const ordered = [...history, { action: input.action, effective_at: effectiveAt }]
          .sort((a, b) => a.effective_at.localeCompare(b.effective_at));
        requireValue(ordered.every((event, index) => event.action === (index % 2 === 0 ? 'in' : 'out')),
          '该生效时间与人员已有调配记录冲突，请核对调入、调出顺序。', 409);
        const changed = insertMovement.run(person.id, input.action, JSON.stringify(roles), effectiveAt, reason, actor.id, now());
        return { id: changed.lastInsertRowid, revision: revision() };
      });
    },

    recordAcceptance(id, input, actor) {
      getMilestone(id);
      return write(() => {
        requireValue(!db.prepare('SELECT 1 FROM acceptance WHERE milestone_id = ?').get(id), '该轮已登记验收。', 409);
        const reference = requiredText(input.reference, '验收记录编号');
        const acceptedAt = timestamp(input.acceptedAt, '验收时间');
        requireValue(acceptedAt <= now(), '验收时间须为已发生的时间。');
        db.prepare('INSERT INTO acceptance VALUES (?, ?, ?, ?, ?)').run(id, reference, acceptedAt, actor.id, now());
      });
    },

    settlement(id, at) {
      getMilestone(id);
      timestamp(at, '关闭时间');
      const versions = db.prepare('SELECT * FROM results WHERE milestone_id = ? ORDER BY version DESC').all(id);
      return { revision: revision(), roster: evaluation.periodRoster(id, at), accepted: acceptance(id), versions: versions.map(approvalView),
        evaluationInUse: evaluation.hasStarted(id) };
    },

    importResult(id, input, actor) {
      getMilestone(id);
      requireValue(false, '新公式须通过任务分工、贡献核验和评价审批生成；旧格式金额导入已停用，既有批准历史保留。', 409);
    },

    recordPayment(id, input, actor) {
      getMilestone(id);
      return write(() => {
        const result = latest(id);
        requireValue(result && input.expectedVersion === result.version && !payment(id), '请核对最新批准结果和发放状态。', 409);
        const reference = requiredText(input.reference, '发放记录编号');
        const paidAt = timestamp(input.paidAt, '发放时间');
        requireValue(paidAt >= result.closed_at && paidAt <= now(), '发放时间应在里程碑关闭之后且已发生。');
        db.prepare('INSERT INTO payments VALUES (?, ?, ?, ?, ?, ?)').run(id, result.version, reference, paidAt, actor.id, now());
      });
    },

    personal(personId) {
      return milestones.flatMap(item => {
        const result = latest(item.id);
        if (!result) return [];
        const view = approvalView(result);
        const roles = view.rows.filter(row => row.personId === personId);
        if (!roles.length) return [];
        return [{ milestoneId: item.id, name: item.name, paidAt: view.paidAt, closedAt: view.closedAt,
          source: view.source, approvalRef: view.approvalRef,
          roles, totalFen: roles.reduce((sum, row) => sum + row.amountFen, 0) }];
      });
    }
  };
}
