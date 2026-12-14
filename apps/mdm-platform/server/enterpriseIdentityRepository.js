const { generateInitialPassword } = require('./passwordPolicy');
const { accountInitialPassword, employeeLoginName } = require('./accountCreationPolicy');
const { hashPassword } = require('./auth');
const { directorySplitEnabled, lockDirectoryAuthority } = require('./directoryAuthorityLock');
const { withMysqlTransactionDeadline } = require('./boundedMysql');
const { identityInteger, sameIdentityInteger } = require('./sessionSubject');
const { identityError, readEnterpriseAccess } = require('./enterpriseIdentity');
const { availableCategories, managedCategories } = require('./enterpriseCategories');
const directory = require('./pairedRelations').relations('master');

const selectAccount = `SELECT CAST(p.person_id AS CHAR) personId, p.employee_no employeeNo,
  p.person_name name, p.status personStatus, p.employment_status employmentStatus,
  d.name departmentName, d.status departmentStatus, CAST(a.account_id AS CHAR) accountId,
  CAST(a.auth_version AS CHAR) authVersion, COALESCE(a.account_status,'none') status
  FROM ${directory.person} p LEFT JOIN user_accounts a ON a.person_id=p.person_id
  LEFT JOIN ${directory.departments} d ON d.id=p.current_department_id`;

function publicAccount(row, categoryGrants, grantRevisions = {}) {
  const { personId, employeeNo, name, departmentName, accountId, authVersion, status } = row;
  return { personId, employeeNo, name, departmentName, accountId, authVersion, status, categoryGrants, grantRevisions };
}

async function readGrantRevisions(db, accountId) {
  const where = accountId ? ' AND target_account_id=CAST(? AS SIGNED)' : '';
  const [rows] = await db.execute(`SELECT CAST(target_account_id AS CHAR) AS accountId,category_key,
    CAST(MAX(event_id) AS CHAR) AS revision FROM enterprise_account_events
    WHERE category_key IS NOT NULL` + where + ' GROUP BY target_account_id, category_key', accountId ? [accountId] : []);
  const revisions = new Map();
  for (const { accountId: target, category_key: category, revision } of rows) {
    if (!revisions.has(target)) revisions.set(target, Object.create(null));
    revisions.get(target)[category] = revision;
  }
  return revisions;
}

function changed() {
  return identityError(409, 'ENTERPRISE_ACCOUNT_CHANGED', '所选账号或授权已变化，请刷新后重新核对');
}

function assertCanActivate(row) {
  if (row.personStatus !== 'active' || row.employmentStatus !== 'active' || row.departmentStatus !== 'active') {
    throw identityError(422, 'ENTERPRISE_PERSON_INACTIVE', '办理前请核对人员在职状态和所属部门');
  }
}

async function audit(db, actor, target, action, beforeStatus, afterStatus, category = null) {
  await db.execute(`INSERT INTO enterprise_account_events
    (actor_kind,actor_account_id,actor_person_id,target_person_id,target_account_id,action_name,
     category_key,before_status,after_status) VALUES (?,?,?,?,?,?,?,?,?)`,
  [actor.personId === null ? 'system_admin' : 'person', actor.accountId, actor.personId,
    target.personId, target.accountId, action, category, beforeStatus, afterStatus]);
}

function makeEnterpriseAccountRepository(pool, { env = process.env } = {}) {
  const transaction = callback => withMysqlTransactionDeadline(pool, callback, 10000);
  async function requireDuty(db, session, duties, mutation = false) {
    if (mutation && directorySplitEnabled(env)) await lockDirectoryAuthority(db);
    const actor = await readEnterpriseAccess(db, session, { lock: true, env });
    if (!duties.some(duty => actor[duty])) throw identityError(403, 'ENTERPRISE_DUTY_REQUIRED', '当前账号无权办理此项操作');
    return actor;
  }

  async function targetRow(db, personId) {
    const [rows] = await db.execute(selectAccount + ' WHERE p.person_id=CAST(? AS SIGNED) FOR SHARE', [personId]);
    if (!rows.length) throw identityError(404, 'ENTERPRISE_PERSON_MISSING', '找不到所选员工');
    return rows[0];
  }

  async function accountWithGrants(db, row) {
    if (!row.accountId) return publicAccount(row, []);
    const [rows] = await db.execute(
      'SELECT category_key FROM enterprise_category_grants WHERE account_id=CAST(? AS SIGNED) ORDER BY category_key FOR SHARE',
      [row.accountId]
    );
    const revisions = await readGrantRevisions(db, row.accountId);
    return publicAccount(row, rows.map(grant => grant.category_key), revisions.get(row.accountId));
  }

  async function loadTarget(db, value, body) {
    const personId = identityInteger(value);
    if (!personId) throw identityError(422, 'ENTERPRISE_PERSON_INVALID', '请选择有效的员工');
    await db.execute('SELECT account_id FROM user_accounts WHERE person_id=CAST(? AS SIGNED) FOR UPDATE', [String(personId)]);
    const target = await targetRow(db, String(personId));
    if (target.accountId === null ? body.expectedAccountId !== null : !sameIdentityInteger(body.expectedAccountId, target.accountId)) {
      throw changed();
    }
    return target;
  }

  return {
    access(session) {
      return transaction(db => readEnterpriseAccess(db, session, { lock: true, env }));
    },

    listDirectoryAccess(session) {
      return transaction(async db => {
        await requireDuty(db,session,['canGrantDirectoryAccess']);
        const [accounts] = await db.execute(`SELECT CAST(a.account_id AS CHAR) accountId, p.employee_no employeeNo,
          p.person_name name, d.name departmentName, a.account_status status, x.access_level level,
          COALESCE(CAST(x.decision_id AS CHAR),'0') revision
          FROM user_accounts a JOIN ${directory.person} p ON p.person_id=a.person_id
          LEFT JOIN ${directory.departments} d ON d.id=p.current_department_id
          LEFT JOIN enterprise_directory_decisions x ON x.decision_id=(
            SELECT MAX(h.decision_id) FROM enterprise_directory_decisions h WHERE h.target_account_id=a.account_id)
          ORDER BY p.employee_no, a.account_id`);
        return {accounts};
      });
    },

    setDirectoryAccess(session, value, {level,expectedRevision}) {
      const accountId = identityInteger(value);
      if (!accountId || !['read','maintain','none'].includes(level) ||
          typeof expectedRevision !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(expectedRevision)) {
        throw identityError(422,'DIRECTORY_DECISION_INVALID','请核对账号和目录权限');
      }
      return transaction(async db => {
        const actor = await requireDuty(db,session,['canGrantDirectoryAccess'],true);
        const [[target]] = await db.execute('SELECT account_id FROM user_accounts WHERE account_id=CAST(? AS SIGNED) FOR UPDATE',[accountId]);
        if (!target) throw identityError(404,'ENTERPRISE_ACCOUNT_REQUIRED','找不到所选账号');
        const [[last]] = await db.execute(`SELECT CAST(decision_id AS CHAR) revision,access_level level
          FROM enterprise_directory_decisions WHERE target_account_id=? ORDER BY decision_id DESC LIMIT 1 FOR SHARE`,[accountId]);
        if ((last?.revision || '0') !== expectedRevision) throw changed();
        if (last?.level !== level) await db.execute(`INSERT INTO enterprise_directory_decisions
          (target_account_id,actor_account_id,actor_person_id,access_level) VALUES (?,?,?,?)`,
          [accountId,actor.accountId,actor.personId,level]);
        return {level};
      });
    },

    list(session) {
      return transaction(async db => {
        await requireDuty(db, session, ['canManageAccounts','canGrantCategories']);
        const [rows] = await db.execute(selectAccount + ' ORDER BY p.employee_no, p.person_id');
        const [grants] = await db.execute('SELECT CAST(account_id AS CHAR) accountId, category_key FROM enterprise_category_grants ORDER BY account_id, category_key');
        const byAccount = new Map();
        for (const grant of grants) {
          if (!byAccount.has(grant.accountId)) byAccount.set(grant.accountId, []);
          byAccount.get(grant.accountId).push(grant.category_key);
        }
        const revisions = await readGrantRevisions(db);
        const categories = await managedCategories(db, await availableCategories(db));
        return { accounts: rows.map(row => publicAccount(row, byAccount.get(row.accountId) || [], revisions.get(row.accountId))), categories };
      });
    },

    setGrant(session, personId, category, body) {
      return transaction(async db => {
        const actor = await requireDuty(db, session, ['canGrantCategories'], true);
        if (typeof category !== 'string' || !category || category.length > 64 || typeof body.granted !== 'boolean' ||
            typeof body.expectedGranted !== 'boolean') {
          throw identityError(422, 'ENTERPRISE_GRANT_INVALID', '请选择主数据类别及授权操作');
        }
        const target = await loadTarget(db, personId, body);
        if (!target.accountId) throw identityError(409, 'ENTERPRISE_ACCOUNT_REQUIRED', '请先为所选员工开户');
        const current = await accountWithGrants(db, target);
        const granted = current.categoryGrants.includes(category);
        if ((body.granted || !granted) && !(await availableCategories(db, { lock: true })).some(item => item.key === category)) {
          if (!body.granted && Object.hasOwn(current.grantRevisions, category)) return { account: current };
          throw identityError(422, 'ENTERPRISE_CATEGORY_UNAVAILABLE', '此类别尚未开放授权，请重新核对');
        }
        if (granted === body.granted) return { account: current };
        const revision = current.grantRevisions[category] || '0';
        if (granted !== body.expectedGranted || (body.expectedGrantRevision ?? '0') !== revision) throw changed();
        if (body.granted) {
          await db.execute('INSERT INTO enterprise_category_grants (account_id,category_key) VALUES (?,?)', [target.accountId, category]);
        } else {
          await db.execute('DELETE FROM enterprise_category_grants WHERE account_id=CAST(? AS SIGNED) AND category_key=?', [target.accountId, category]);
        }
        await audit(db, actor, target, body.granted ? 'grant' : 'revoke', target.status, target.status, category);
        return { account: await accountWithGrants(db, target) };
      });
    },

    changeAccount(session, personId, action, body) {
      return transaction(async db => {
        const actor = await requireDuty(db, session, ['canManageAccounts'], true);
        const previous = await loadTarget(db, personId, body);
        if (body.expectedStatus !== previous.status ||
            (previous.accountId && !sameIdentityInteger(body.expectedAuthVersion, previous.authVersion))) throw changed();
        const invalid = () => identityError(409, 'ENTERPRISE_ACTION_UNAVAILABLE', '当前账号状态不适用这项操作');
        let initialPassword;
        switch (action) {
          case 'open': {
            if (previous.accountId) throw invalid();
            assertCanActivate(previous);
            const login = employeeLoginName(previous.employeeNo);
            if (!login || login.toLowerCase() === 'admin') throw identityError(422, 'ENTERPRISE_LOGIN_INVALID', '此工号不能用于员工登录');
            await db.execute(`INSERT INTO user_accounts (person_id,login_name,password_hash,must_change_password,account_status)
              VALUES (?,?,?,1,'pending_activation')`, [previous.personId, login, hashPassword(generateInitialPassword())]);
            break;
          }
          case 'activate':
            if (previous.status !== 'pending_activation') throw invalid();
            assertCanActivate(previous);
            initialPassword = accountInitialPassword(env);
            await db.execute(`UPDATE user_accounts SET account_status='active',password_hash=?,must_change_password=1,
              auth_version=auth_version+1 WHERE account_id=CAST(? AS SIGNED)`, [hashPassword(initialPassword), previous.accountId]);
            break;
          case 'enable':
            if (!['locked','disabled'].includes(previous.status)) throw invalid();
            assertCanActivate(previous);
            await db.execute("UPDATE user_accounts SET account_status='active',auth_version=auth_version+1 WHERE account_id=CAST(? AS SIGNED)", [previous.accountId]);
            break;
          case 'disable':
            if (!previous.accountId || previous.status === 'disabled') throw invalid();
            if (actor.personId !== null && previous.accountId === actor.accountId) {
              throw identityError(409, 'ENTERPRISE_ADMIN_HANDOVER_REQUIRED', '请先完成 MDM 管理员交接，再由接任管理员停用此账号');
            }
            await db.execute("UPDATE user_accounts SET account_status='disabled',auth_version=auth_version+1 WHERE account_id=CAST(? AS SIGNED)", [previous.accountId]);
            break;
          case 'reset-password':
            if (!previous.accountId) throw invalid();
            initialPassword = generateInitialPassword();
            await db.execute(`UPDATE user_accounts SET password_hash=?,must_change_password=1,auth_version=auth_version+1
              WHERE account_id=CAST(? AS SIGNED)`, [hashPassword(initialPassword), previous.accountId]);
            break;
          default:
            throw identityError(404, 'ENTERPRISE_ACTION_UNKNOWN', '找不到这项账号操作');
        }
        const current = await targetRow(db, previous.personId);
        await audit(db, actor, current, action, previous.status, current.status);
        const account = await accountWithGrants(db, current);
        return initialPassword ? { account, initialPassword } : { account };
      });
    }
  };
}

module.exports = { makeEnterpriseAccountRepository };
