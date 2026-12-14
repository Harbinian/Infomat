const { identityInteger, sameIdentityInteger, sessionSubject } = require('./sessionSubject');
const { grantedCategories } = require('./enterpriseCategories');
const directory = require('./pairedRelations').relations('master');

function identityError(statusCode, code, message) {
  return Object.assign(new Error(message), { statusCode, code });
}

function configuredIds(value, { single = false } = {}) {
  if (!value || !value.trim()) return new Set();
  const ids = value.split(',').map(item => item.trim());
  if ((single && ids.length !== 1) || ids.some(id => !identityInteger(id) || id !== String(identityInteger(id)))) {
    throw identityError(503, 'ENTERPRISE_DUTY_CONFIG_INVALID', '平台岗位配置无效，请联系维护人员');
  }
  return new Set(ids);
}

function dutyBindings(env) {
  const adminLogin = env.ENTERPRISE_ACCOUNT_ADMIN_LOGIN || '';
  if (adminLogin && (adminLogin !== 'admin' || env.ENTERPRISE_ACCOUNT_ADMIN_PERSON_ID?.trim())) {
    throw identityError(503,'ENTERPRISE_DUTY_CONFIG_INVALID','请核对独立 MDM 管理员账号配置');
  }
  return {
    systemAdministrator: adminLogin === 'admin',
    supervisor: configuredIds(env.ENTERPRISE_SUPERVISOR_PERSON_ID, { single: true }),
    administrators: configuredIds(env.ENTERPRISE_ACCOUNT_ADMIN_PERSON_ID, {single:true}),
    directoryAuthorizers: configuredIds(env.ENTERPRISE_HR_AUTHORIZER_PERSON_IDS),
    hrDepartments: configuredIds(env.ENTERPRISE_HR_DEPARTMENT_ID, {single:true}),
    technicians: configuredIds(env.ENTERPRISE_INVENTORY_TECHNICIAN_PERSON_IDS),
    recorders: configuredIds(env.ENTERPRISE_REGISTRY_RECORDER_PERSON_IDS)
  };
}

function invalidSession() {
  return identityError(401, 'ENTERPRISE_SESSION_INVALID', '账号状态已变化，请重新登录');
}

// A shared account lock serializes reads with category revocation. The caller
// holds this transaction through selection of the published content or the write.
async function readEnterpriseAccess(db, session, { lock = false, env = process.env } = {}) {
  const actor = sessionSubject(session);
  const accountId = identityInteger(actor.accountId);
  if (!accountId || !identityInteger(actor.authVersion)) throw invalidSession();
  const suffix = lock ? ' FOR SHARE' : '';
  const system = actor.kind === 'system_admin';
  const personId = system ? null : identityInteger(actor.personId);
  if ((system && (env.MDM_SYSTEM_ADMIN_ENABLED !== '1' || session.personId)) || (!system && !personId)) {
    throw invalidSession();
  }
  const sql = system
    ? `SELECT account_status, must_change_password, CAST(auth_version AS CHAR) auth_version
         FROM system_admin_accounts WHERE account_id=CAST(? AS SIGNED) AND login_name='admin'`
    : `SELECT a.account_status, a.must_change_password, CAST(a.auth_version AS CHAR) auth_version, p.status person_status,
              CAST(p.current_department_id AS CHAR) department_id, p.employment_status, d.status department_status
         FROM user_accounts a JOIN ${directory.person} p ON p.person_id=a.person_id
         LEFT JOIN ${directory.departments} d ON d.id=p.current_department_id
         WHERE a.account_id=CAST(? AS SIGNED) AND a.person_id=CAST(? AS SIGNED)`;
  const [rows] = await db.execute(sql + suffix, system ? [String(accountId)] : [String(accountId), String(personId)]);
  const user = rows[0];
  if (!user || user.account_status !== 'active' || (!system && user.person_status !== 'active') ||
      !sameIdentityInteger(user.auth_version, actor.authVersion)) throw invalidSession();
  if (user.must_change_password) {
    throw identityError(403, 'PASSWORD_CHANGE_REQUIRED', '首次登录必须先修改密码');
  }
  const bindings = dutyBindings(env);
  const supervisor = !system && bindings.supervisor.has(String(personId));
  const administrator = system ? bindings.systemAdministrator : bindings.administrators.has(String(personId));
  if (supervisor && administrator) throw identityError(503,'ENTERPRISE_DUTY_CONFIG_INVALID','主管与 MDM 管理员须分别配置');
  const hrAuthorizer = !system && !supervisor && !administrator && bindings.directoryAuthorizers.has(String(personId)) &&
    bindings.hrDepartments.has(user.department_id) && user.department_status === 'active' && user.employment_status === 'active';
  const [grants] = system ? [[]] : await db.execute(
    'SELECT category_key FROM enterprise_category_grants WHERE account_id=CAST(? AS SIGNED) ORDER BY category_key' + suffix,
    [String(accountId)]
  );
  const stored = new Set(grants.map(row => row.category_key));
  const categories = await grantedCategories(db, stored, { lock });
  return {
    personId: personId === null ? null : String(personId),
    accountId: String(accountId),
    canManageAccounts: administrator,
    canGrantCategories: supervisor,
    canGrantDirectoryAccess: hrAuthorizer,
    canRecognizeObjects: supervisor,
    canConfirmInventory: !system && bindings.technicians.has(String(personId)),
    canRecordRegistry: !system && bindings.recorders.has(String(personId)),
    categoryGrants: categories.map(category => category.key), categories
  };
}

module.exports = { identityError, dutyBindings, readEnterpriseAccess };
