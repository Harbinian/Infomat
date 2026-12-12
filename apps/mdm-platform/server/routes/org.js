const { checkRuntimeSchema, sendMysqlUnavailable } = require('../mysqlRuntimeSchema');
const express = require('express');
const mysql = require('mysql2/promise');
const { logRequestFailure } = require('../securityLog');
const { createRegisteredPool } = require('../mysqlPoolRegistry');
const router = express.Router();
function legacyDb() { return require('../db'); }
const { hashPassword, verifyPassword, verifyPasswordAsync, requireAuth, requirePermission, getUserEffectivePermissions } = require('../auth');
const { mysqlConfigFromEnv } = require('../mysqlConfig');
const { makeIdentityMysqlRepository } = require('../identityMysqlRepository');
const { resolveInitialPassword, validatePasswordStrength } = require('../passwordPolicy');
const { loginRateLimit, recordLoginFailure, clearLoginFailures } = require('../security');
const { permissionSetHas, ACCESS_MODEL_VERSION } = require('../roleDefinitions');
const { identityInteger } = require('../sessionSubject');
const { loginCredentialProblem, CREDENTIAL_INVALID } = require('../httpErrorContract');
let identityRepoPromise = null;
let identityRepositoryFactory = null;

function handleDbError(res, error) {
  if (error && error.code === 'SESSION_STORE_UNAVAILABLE') return res.status(503).json({ code: error.code, error: '会话服务暂不可用，请稍后重试' });
  if (sendMysqlUnavailable(res, error)) return;
  if (error && (error.code === 'ER_DUP_ENTRY' || String(error.message).includes('Duplicate'))) {
    return res.status(409).json({ error: '编码或工号已存在' });
  }
  if (error && (String(error.code || '').startsWith('ER_CHECK_CONSTRAINT') || String(error.code || '').startsWith('ER_NO_REFERENCED_ROW'))) {
    return res.status(400).json({ error: '数据不符合约束' });
  }
  if (error && (error.code === 'SQLITE_CONSTRAINT_UNIQUE' || String(error.message).includes('UNIQUE constraint failed'))) {
    return res.status(409).json({ error: '编码或工号已存在' });
  }
  if (error && (String(error.code).startsWith('SQLITE_CONSTRAINT') || String(error.message).includes('constraint failed'))) {
    return res.status(400).json({ error: '数据不符合约束' });
  }
  logRequestFailure(res, error);
  return res.status(500).json({ error: '服务器错误' });
}

function runDbAction(res, action) {
  try {
    return action();
  } catch (error) {
    return handleDbError(res, error);
  }
}

function runAsyncAction(res, action, unavailableMessage) {
  return action().catch(error => {
    if (sendMysqlUnavailable(res, error)) return;
    if (error && error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    if (error && (
      error.code === 'ER_DUP_ENTRY' ||
      String(error.message).includes('Duplicate') ||
      String(error.code || '').startsWith('ER_CHECK_CONSTRAINT') ||
      String(error.code || '').startsWith('ER_NO_REFERENCED_ROW')
    )) {
      return handleDbError(res, error);
    }
    logRequestFailure(res, error);
    return res.status(unavailableMessage ? 503 : 500).json({ error: unavailableMessage || '服务器错误' });
  });
}

function requireOrgPermission(permCode) {
  return (req, res, next) => {
    if (req.session && req.session.identityKind === 'system_admin') return requirePermission(permCode)(req, res, next);
    if (!useMysqlIdentityReadModel()) {
      return requirePermission(permCode)(req, res, next);
    }
    if (!req.session || !requestPersonId(req)) return res.status(401).json({ error: '未登录' });
    return identityRepository()
      .then(repo => repo.getUserEffectivePermissions(requestPersonId(req)))
      .then(({ permSet, fieldConstraints }) => {
        if (!permissionSetHas(permSet, permCode)) {
          return res.status(403).json({ error: '权限不足' });
        }
        req.effectivePermissions = permSet;
        req.effectiveFieldConstraints = fieldConstraints;
        return next();
      })
      .catch(error => {
        logRequestFailure(res, error);
        return res.status(503).json({ error: '身份 MySQL 读取模型不可用' });
      });
  };
}

function useMysqlIdentityReadModel() {
  return String(process.env.MDM_IDENTITY_READ_MODEL || '').toLowerCase() === 'mysql';
}

function requestPersonId(req) {
  if (req.session && req.session.identityKind === 'system_admin') return null;
  return req.session && (req.session.personId || req.session.userId) || null;
}

async function identityRepository() {
  if (identityRepositoryFactory) {
    return await identityRepositoryFactory();
  }
  if (!identityRepoPromise) {
    identityRepoPromise = (async () => {
      const pool = createRegisteredPool(process.env, 'identity');
      const repo = makeIdentityMysqlRepository(pool);
      await checkRuntimeSchema(pool, 'identity');
      return repo;
    })();
  }
  try {
    return await identityRepoPromise;
  } catch (error) {
    identityRepoPromise = null;
    throw error;
  }
}

function setIdentityRepositoryFactory(factory) {
  identityRepositoryFactory = factory;
  identityRepoPromise = null;
}

function resetIdentityRepositoryFactory() {
  identityRepositoryFactory = null;
  identityRepoPromise = null;
}

function getUserRoleCodes(userId, legacyRole) {
  const roles = legacyDb().prepare(`
    SELECT r.role_code as code, r.role_name as name
    FROM user_roles ur
    JOIN roles r ON ur.role_id = r.role_id
    WHERE ur.user_id=?
    ORDER BY r.is_system DESC, r.role_code
  `).all(userId);

  if (legacyRole && !roles.some(role => role.code === legacyRole)) {
    const legacy = legacyDb().prepare('SELECT role_code as code, role_name as name FROM roles WHERE role_code=?').get(legacyRole);
    if (legacy) roles.unshift(legacy);
  }

  return roles;
}

const BASIC_ROLE_CODES = new Set(['submitter', 'owner', 'reviewer', 'admin']);

function normalizeRoleIds(roleIds) {
  if (!Array.isArray(roleIds)) return [];
  return [...new Set(roleIds.map(id => Number(id)).filter(id => Number.isInteger(id) && id > 0))];
}

function getRolesByIds(roleIds) {
  const ids = normalizeRoleIds(roleIds);
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  return legacyDb().prepare(`
    SELECT role_id, role_code, role_name
    FROM roles
    WHERE role_id IN (${placeholders})
    ORDER BY is_system DESC, role_code
  `).all(...ids);
}

function getRoleIdByCode(roleCode) {
  if (!roleCode) return null;
  const role = legacyDb().prepare('SELECT role_id FROM roles WHERE role_code=?').get(roleCode);
  return role ? role.role_id : null;
}

function chooseCompatibleRole(requestedRole, roleIds, fallbackRole) {
  if (BASIC_ROLE_CODES.has(requestedRole)) return requestedRole;

  const roles = getRolesByIds(roleIds);
  const basicRole = roles.find(role => BASIC_ROLE_CODES.has(role.role_code));
  if (basicRole) return basicRole.role_code;

  if (BASIC_ROLE_CODES.has(fallbackRole)) return fallbackRole;
  return 'submitter';
}

function syncUserRoles(userId, roleIds, compatibleRole, assignedBy) {
  const ids = new Set(normalizeRoleIds(roleIds));
  const compatibleRoleId = getRoleIdByCode(compatibleRole);
  if (compatibleRoleId) ids.add(compatibleRoleId);

  if (ids.size === 0) return;

  legacyDb().prepare('DELETE FROM user_roles WHERE user_id=?').run(userId);
  const insert = legacyDb().prepare('INSERT OR IGNORE INTO user_roles (user_id, role_id, assigned_by) VALUES (?, ?, ?)');
  for (const roleId of ids) insert.run(userId, roleId, assignedBy || null);
}

function requestHasAnyPermission(req, permissionCodes) {
  if (!req.session || !req.session.userId) return false;
  const { permSet } = getUserEffectivePermissions(req.session.userId);
  return permissionCodes.some(code => permissionSetHas(permSet, code));
}

async function requestHasAnyPermissionWithMysqlIdentity(req, permissionCodes) {
  if (!req.session || !requestPersonId(req)) return false;
  const repo = await identityRepository();
  const { permSet } = await repo.getUserEffectivePermissions(requestPersonId(req));
  return permissionCodes.some(code => permissionSetHas(permSet, code));
}

function resolveCreatePassword(password) {
  return resolveInitialPassword(password);
}

function resolveResetPassword(password) {
  return resolveInitialPassword(password);
}

router.get('/departments', requireAuth, (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      const repo = await identityRepository();
      return res.json(await repo.listDepartments());
    }, '身份 MySQL 读取模型不可用');
  }

  const depts = legacyDb().prepare('SELECT * FROM departments ORDER BY code').all();
  res.json(depts);
});

function rejectOrganizationTruthWrite(req, res) {
  return res.status(405).json({
    code: 'ORGANIZATION_TRUTH_READ_ONLY',
    error: '组织与部门真源只读，MDM平台 账号管理只能选择现有部门。'
  });
}

router.post('/departments', requireAuth, requireOrgPermission('identity:manage-account'), rejectOrganizationTruthWrite);
router.put('/departments/:id', requireAuth, requireOrgPermission('identity:manage-account'), rejectOrganizationTruthWrite);
router.delete('/departments/:id', requireAuth, requireOrgPermission('identity:manage-account'), rejectOrganizationTruthWrite);

router.post('/departments', requireOrgPermission('admin:access'), (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      const {
        name, code, parent_id, department_type, manager_user_id, data_owner_user_id,
        final_responsible_person_id, data_owner_person_id,
        source_system, external_id, status, effective_from, effective_to
      } = req.body;
      const repo = await identityRepository();
      const created = await repo.createDepartment({
        name,
        code,
        parent_id: parent_id || null,
        department_type: department_type || null,
        manager_user_id: manager_user_id || null,
        data_owner_user_id: data_owner_user_id || null,
        final_responsible_person_id: final_responsible_person_id || null,
        data_owner_person_id: data_owner_person_id || null,
        source_system: source_system || 'MDM_SYS',
        external_id: external_id || null,
        status: status || 'active',
        effective_from: effective_from || null,
        effective_to: effective_to || null,
        created_by: requestPersonId(req)
      });
      return res.json({ id: created.id });
    }, '身份 MySQL 读取模型不可用');
  }

  return runDbAction(res, () => {
    const { 
      name, code, parent_id, department_type, manager_user_id, data_owner_user_id, 
      source_system, external_id, status, effective_from, effective_to 
    } = req.body;
    
    const stmt = legacyDb().prepare(`
      INSERT INTO departments 
        (name, code, parent_id, department_type, manager_user_id, data_owner_user_id, source_system, external_id, status, effective_from, effective_to, created_by) 
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      name, code, parent_id || null, department_type || null, 
      manager_user_id || null, data_owner_user_id || null, 
      source_system || 'MDM_SYS', external_id || null, 
      status || 'active', effective_from || null, effective_to || null,
      req.session.userId
    );
    
    // Update path
    const id = result.lastInsertRowid;
    let path = `/${id}/`;
    if (parent_id) {
      const parent = legacyDb().prepare('SELECT path FROM departments WHERE id=?').get(parent_id);
      if (parent && parent.path) {
        path = `${parent.path}${id}/`;
      }
    }
    legacyDb().prepare('UPDATE departments SET path=? WHERE id=?').run(path, id);
    
    res.json({ id });
  });
});

router.put('/departments/:id', requireOrgPermission('admin:access'), (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      const {
        name, code, parent_id, sort_order, department_type, manager_user_id, data_owner_user_id,
        final_responsible_person_id, data_owner_person_id,
        source_system, external_id, status, effective_from, effective_to
      } = req.body;
      const repo = await identityRepository();
      await repo.updateDepartment(Number(req.params.id), {
        name,
        code,
        parent_id: parent_id || null,
        sort_order: sort_order || 0,
        department_type: department_type || null,
        manager_user_id: manager_user_id || null,
        data_owner_user_id: data_owner_user_id || null,
        final_responsible_person_id: final_responsible_person_id || null,
        data_owner_person_id: data_owner_person_id || null,
        source_system: source_system || 'MDM_SYS',
        external_id: external_id || null,
        status: status || 'active',
        effective_from: effective_from || null,
        effective_to: effective_to || null,
        updated_by: requestPersonId(req)
      });
      return res.json({ success: true });
    }, '身份 MySQL 读取模型不可用');
  }

  return runDbAction(res, () => {
    const { 
      name, code, parent_id, sort_order, department_type, manager_user_id, data_owner_user_id, 
      source_system, external_id, status, effective_from, effective_to 
    } = req.body;
    
    let path = `/${req.params.id}/`;
    if (parent_id) {
      const parent = legacyDb().prepare('SELECT path FROM departments WHERE id=?').get(parent_id);
      if (parent && parent.path) {
        path = `${parent.path}${req.params.id}/`;
      }
    }

    const stmt = legacyDb().prepare(`
      UPDATE departments 
      SET name=?, code=?, parent_id=?, path=?, sort_order=?, department_type=?, 
          manager_user_id=?, data_owner_user_id=?, source_system=?, external_id=?, 
          status=?, effective_from=?, effective_to=?, updated_by=?, updated_at=CURRENT_TIMESTAMP
      WHERE id=?
    `);
    stmt.run(
      name, code, parent_id || null, path, sort_order || 0, department_type || null, 
      manager_user_id || null, data_owner_user_id || null, source_system || 'MDM_SYS', 
      external_id || null, status || 'active', effective_from || null, effective_to || null,
      req.session.userId, req.params.id
    );
    res.json({ success: true });
  });
});

router.delete('/departments/:id', requireOrgPermission('admin:access'), (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      const repo = await identityRepository();
      await repo.deleteDepartment(Number(req.params.id));
      return res.json({ success: true });
    }, '身份 MySQL 读取模型不可用');
  }

  return runDbAction(res, () => {
    legacyDb().prepare('DELETE FROM departments WHERE id=?').run(req.params.id);
    res.json({ success: true });
  });
});

router.get('/users', requireAuth, requireOrgPermission('identity:read'), (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      const repo = await identityRepository();
      return res.json(await repo.listUsers());
    }, '身份 MySQL 读取模型不可用');
  }

  const users = legacyDb().prepare(`
    SELECT u.id, u.name, u.employee_no, u.department_id, u.post, u.role, u.created_at, d.name as dept_name
    FROM users u
    LEFT JOIN departments d ON u.department_id = d.id
    ORDER BY u.employee_no
  `).all();
  res.json(users);
});

router.get('/roster', requireAuth, requireOrgPermission('identity:read'), (req, res) => {
  if (!useMysqlIdentityReadModel()) return res.status(409).json({ code: 'MYSQL_IDENTITY_REQUIRED', error: '花名册需要MySQL人员目录' });
  return runAsyncAction(res, async () => {
    const repo = await identityRepository();
    const permissions = req.effectivePermissions || new Set();
    const roles = permissions.has('directory:maintain') && requestPersonId(req)
      ? await repo.getUserRoleCodes(requestPersonId(req)) : [];
    const contacts = permissions.has('directory:maintain') && requestPersonId(req) &&
      !roles.some(role => (role.code || role.role_code) === 'admin');
    const roster = await repo.listRoster();
    res.set('Cache-Control', 'no-store');
    return res.json({ rows: contacts ? roster : roster.map(({mobile,email,...person}) => person), source: 'person', publication: null });
  }, '花名册暂时无法读取');
});

// GET /api/users/roles-summary — all users with legacy role + RBAC roles
router.get('/users/roles-summary', requireAuth, requireOrgPermission('identity:read'), (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      const repo = await identityRepository();
      return res.json(await repo.listUserRoleSummaries());
    }, '身份 MySQL 读取模型不可用');
  }

  return runDbAction(res, () => {
    const users = legacyDb().prepare(`
      SELECT u.id, u.name, u.employee_no, u.post, u.role, u.department_id, u.created_at,
             d.name as dept_name,
             COALESCE(GROUP_CONCAT(r.role_code), '') as rbac_role_codes,
             COALESCE(GROUP_CONCAT(r.role_name), '') as rbac_role_names
      FROM users u
      LEFT JOIN departments d ON u.department_id = d.id
      LEFT JOIN user_roles ur ON u.id = ur.user_id
      LEFT JOIN roles r ON ur.role_id = r.role_id
      GROUP BY u.id
      ORDER BY u.employee_no
    `).all();
    res.json(users.map(u => ({
      id: u.id,
      name: u.name,
      employee_no: u.employee_no,
      department_id: u.department_id,
      dept_name: u.dept_name || null,
      post: u.post,
      role: u.role,
      created_at: u.created_at,
      rbac_role_codes: u.rbac_role_codes || '',
      rbac_role_names: u.rbac_role_names || ''
    })));
  });
});

// GET /api/org/users/assignable — minimal user picker for conflict assignment
router.get('/users/assignable', requireAuth, (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      if (!await requestHasAnyPermissionWithMysqlIdentity(req, ['governance:assign-work', 'governance:handle-assigned-conflict'])) {
        return res.status(403).json({ error: '权限不足' });
      }
      const repo = await identityRepository();
      return res.json(await repo.listAssignableUsers({ roleCode: 'data_conflict_handler' }));
    }, '身份 MySQL 读取模型不可用');
  }

  return runDbAction(res, () => {
    if (!requestHasAnyPermission(req, ['governance:assign-work', 'governance:handle-assigned-conflict'])) {
      return res.status(403).json({ error: '权限不足' });
    }
    const rows = legacyDb().prepare(`
      SELECT u.id, u.name, u.department_id, d.name AS dept_name
      FROM users u
      LEFT JOIN departments d ON u.department_id = d.id
      ORDER BY d.name, u.name
    `).all();
    res.json(rows.map(row => ({
      id: row.id,
      name: row.name,
      department_id: row.department_id,
      dept_name: row.dept_name || null
    })));
  });
});

// GET /api/org/persons/assignable — person picker for guidance delegation and executor assignment
router.get('/persons/assignable', requireAuth, (req, res) => {
  const permissions = ['governance:assign-work', 'governance:review-department', 'governance:handle-assigned-conflict'];
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      if (!await requestHasAnyPermissionWithMysqlIdentity(req, permissions)) {
        return res.status(403).json({ error: '权限不足' });
      }
      const repo = await identityRepository();
      return res.json(await repo.listAssignableUsers());
    }, '身份 MySQL 读取模型不可用');
  }

  return runDbAction(res, () => {
    if (!requestHasAnyPermission(req, permissions)) {
      return res.status(403).json({ error: '权限不足' });
    }
    const rows = legacyDb().prepare(`
      SELECT u.id, u.id AS person_id, u.name, u.department_id, d.name AS dept_name
      FROM users u
      LEFT JOIN departments d ON u.department_id = d.id
      ORDER BY d.name, u.name
    `).all();
    res.json(rows.map(row => ({
      id: row.id,
      personId: row.person_id || row.id,
      name: row.name,
      department_id: row.department_id,
      dept_name: row.dept_name || null
    })));
  });
});

function rejectLegacyIdentityWrite(req, res) {
  return res.status(410).json({
    code: 'LEGACY_IDENTITY_API_RETIRED',
    error: '旧身份写接口已停用，请使用 /api/org/accounts。'
  });
}

router.post('/users', requireAuth, rejectLegacyIdentityWrite);
router.put('/users/:id', requireAuth, rejectLegacyIdentityWrite);
router.post('/users/:id/password', requireAuth, rejectLegacyIdentityWrite);
router.put('/users/:id/roles', requireAuth, rejectLegacyIdentityWrite);

router.post('/users', requireOrgPermission('admin:access'), (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      const { name, employee_no, department_id, post, role, password, role_ids } = req.body;
      if (!name || !employee_no) return res.status(400).json({ error: '姓名和工号为必填' });
      const passwordSetup = resolveCreatePassword(password);
      if (passwordSetup.error) return res.status(400).json({ error: passwordSetup.error });
      const repo = await identityRepository();
      const created = await repo.createUser({
        name,
        employee_no,
        department_id: department_id || null,
        post: post || null,
        role,
        password_hash: hashPassword(passwordSetup.password),
        must_change_password: passwordSetup.mustChangePassword,
        role_ids,
        assigned_by: requestPersonId(req)
      });
      const body = { id: created.id };
      if (passwordSetup.initialPassword) body.initial_password = passwordSetup.initialPassword;
      return res.json(body);
    }, '身份 MySQL 读取模型不可用');
  }

  return runDbAction(res, () => {
    const { name, employee_no, department_id, post, role, password, role_ids } = req.body;
    if (!name || !employee_no) return res.status(400).json({ error: '姓名和工号为必填' });
    const compatibleRole = chooseCompatibleRole(role, role_ids, 'submitter');
    const passwordSetup = resolveCreatePassword(password);
    if (passwordSetup.error) return res.status(400).json({ error: passwordSetup.error });
    const hash = hashPassword(passwordSetup.password);
    const stmt = legacyDb().prepare('INSERT INTO users (name, employee_no, department_id, post, role, password_hash, must_change_password) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const result = legacyDb().transaction(() => {
      const created = stmt.run(name, employee_no, department_id || null, post || null, compatibleRole, hash, passwordSetup.mustChangePassword);
      syncUserRoles(created.lastInsertRowid, role_ids, compatibleRole, req.session.userId);
      return created;
    })();
    const body = { id: result.lastInsertRowid };
    if (passwordSetup.initialPassword) body.initial_password = passwordSetup.initialPassword;
    res.json(body);
  });
});

router.put('/users/:id', requireOrgPermission('admin:access'), (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      const { name, department_id, post, role, role_ids } = req.body;
      const payload = { name, role, role_ids, assigned_by: requestPersonId(req) };
      if (Object.prototype.hasOwnProperty.call(req.body, 'department_id')) payload.department_id = department_id || null;
      if (Object.prototype.hasOwnProperty.call(req.body, 'post')) payload.post = post || null;
      const repo = await identityRepository();
      const updated = await repo.updateUser(Number(req.params.id), payload);
      if (!updated) return res.status(404).json({ error: '用户不存在' });
      return res.json({ success: true });
    }, '身份 MySQL 读取模型不可用');
  }

  return runDbAction(res, () => {
    const existing = legacyDb().prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: '用户不存在' });

    const { name, department_id, post, role, role_ids } = req.body;
    const compatibleRole = chooseCompatibleRole(role, role_ids, existing.role);
    const stmt = legacyDb().prepare('UPDATE users SET name=?, department_id=?, post=?, role=? WHERE id=?');
    legacyDb().transaction(() => {
      stmt.run(name || existing.name, department_id || null, post || null, compatibleRole, req.params.id);
      if (Array.isArray(role_ids)) syncUserRoles(req.params.id, role_ids, compatibleRole, req.session.userId);
    })();
    res.json({ success: true });
  });
});

router.post('/users/:id/password', requireOrgPermission('admin:access'), (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      const { password } = req.body;
      const passwordSetup = resolveResetPassword(password);
      if (passwordSetup.error) return res.status(400).json({ error: passwordSetup.error });
      const repo = await identityRepository();
      const updated = await repo.resetUserPassword(
        Number(req.params.id),
        hashPassword(passwordSetup.password),
        passwordSetup.mustChangePassword
      );
      if (!updated) return res.status(404).json({ error: '用户不存在' });
      const body = { success: true };
      if (passwordSetup.initialPassword) body.initial_password = passwordSetup.initialPassword;
      return res.json(body);
    }, '身份 MySQL 读取模型不可用');
  }

  return runDbAction(res, () => {
    const { password } = req.body;
    const existing = legacyDb().prepare('SELECT id FROM users WHERE id=?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: '用户不存在' });
    const passwordSetup = resolveResetPassword(password);
    if (passwordSetup.error) return res.status(400).json({ error: passwordSetup.error });
    const hash = hashPassword(passwordSetup.password);
    legacyDb().prepare('UPDATE users SET password_hash=?, must_change_password=? WHERE id=?').run(hash, passwordSetup.mustChangePassword, req.params.id);
    const body = { success: true };
    if (passwordSetup.initialPassword) body.initial_password = passwordSetup.initialPassword;
    res.json(body);
  });
});

// `exactIdentity` carries the already-validated {personId, accountId, authVersion} of the
// MySQL identity read model. It is the only path allowed to write a session, so the local
// identity repository cannot silently degrade an unrepresentable authorization version to 0.
// The legacy SQLite branch keeps its historical shape: it has no auth version column and
// requireAuth skips identifier validation outside the MySQL read model.
function writeLoginSession(req, user, exactIdentity = null) {
  return new Promise((resolve, reject) => {
    req.session.regenerate(error => {
      if (error) return reject(error);
      const personId = exactIdentity ? exactIdentity.personId : (user.personId || user.person_id || user.id);
      if (user.identityKind === 'system_admin') req.session.identityKind = 'system_admin';
      else req.session.personId = personId;
      req.session.accountId = exactIdentity ? exactIdentity.accountId : (user.accountId || user.account_id || null);
      req.session.authVersion = exactIdentity
        ? exactIdentity.authVersion
        : identityInteger(user.authVersion || user.auth_version) || 0;
      if (!req.session.accountId) {
        req.session.userId = personId;
        req.session.employeeNo = user.employeeNo || user.employee_no || null;
        req.session.userRole = user.role;
        req.session.userName = user.personName || user.person_name || user.name;
        req.session.departmentId = user.current_department_id || user.department_id;
      }
      resolve();
    });
  });
}

async function loginWithMysqlIdentity(req, res) {
  // R07: the credential shape is checked before any account lookup and before any hashing, so a
  // malformed submission is a client error instead of reaching bcrypt and surfacing as 503.
  if (loginCredentialProblem(req.body || {})) return res.status(400).json({ ...CREDENTIAL_INVALID });
  const loginName = String(req.body.loginName || req.body.employee_no || '').trim();
  const { password } = req.body;
  const repo = await identityRepository();
  const user = typeof repo.getUserByLoginName === 'function'
    ? await repo.getUserByLoginName(loginName)
    : await repo.getUserByEmployeeNo(loginName);
  if (!user) {
    recordLoginFailure(req);
    return res.status(401).json({ error: '工号或密码错误' });
  }
  const passwordMatched = await verifyPasswordAsync(password, user.password_hash);
  if (!passwordMatched) {
    recordLoginFailure(req);
    return res.status(401).json({ error: '工号或密码错误' });
  }

  // R08 exact-identity boundary. A session is written only when person, account and
  // authorization version are all representable without rounding. Values that cannot be
  // converted exactly are refused here rather than truncated, defaulted, back-filled or
  // replaced by a newly created identity. Credentials are already proven at this point,
  // so the refusal adds no account-existence channel.
  const systemAdminIdentity = user.identityKind === 'system_admin';
  const exactIdentity = {
    personId: systemAdminIdentity ? null : identityInteger(user.personId ?? user.person_id ?? user.id),
    accountId: identityInteger(user.accountId ?? user.account_id),
    authVersion: identityInteger(user.authVersion ?? user.auth_version)
  };
  if (exactIdentity.accountId === null || exactIdentity.authVersion === null ||
      (!systemAdminIdentity && exactIdentity.personId === null)) {
    return res.status(503).json({ code: 'IDENTITY_UNAVAILABLE', error: '账号身份标识无法精确表示，已拒绝登录' });
  }

  await writeLoginSession(req, user, exactIdentity);
  await repo.recordSuccessfulLogin(user.identityRef || exactIdentity.personId);
  await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
  clearLoginFailures(req);
  return res.json({
    id: user.identityRef || exactIdentity.personId,
    personId: systemAdminIdentity ? null : exactIdentity.personId,
    ...(user.identityKind === 'system_admin' ? { identityKind: 'system_admin' } : {}),
    accountId: exactIdentity.accountId,
    employeeNo: user.employeeNo || user.employee_no,
    name: user.personName || user.name,
    mustChangePassword: Boolean(user.must_change_password),
    governanceModelVersion: ACCESS_MODEL_VERSION
  });
}

router.post('/login', loginRateLimit, (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => loginWithMysqlIdentity(req, res), '身份 MySQL 读取模型不可用');
  }

  return runAsyncAction(res, async () => {
    if (loginCredentialProblem(req.body || {})) return res.status(400).json({ ...CREDENTIAL_INVALID });
      const { employee_no, password } = req.body;
    const user = legacyDb().prepare('SELECT * FROM users WHERE employee_no=?').get(employee_no);
    if (!user) {
      recordLoginFailure(req);
      return res.status(401).json({ error: '工号或密码错误' });
    }
    const passwordMatched = await verifyPasswordAsync(password, user.password_hash);
    if (!passwordMatched) {
      recordLoginFailure(req);
      return res.status(401).json({ error: '工号或密码错误' });
    }

    await writeLoginSession(req, user);
    clearLoginFailures(req);
    return res.json({ id: user.id, personId: user.id, accountId: null, employeeNo: user.employee_no, name: user.name, role: user.role });
  });
});

router.post('/logout', (req, res) => {
  req.session.destroy(error => {
    if (error) return res.status(503).json({ code: 'SESSION_STORE_UNAVAILABLE', error: '登出暂未完成，请稍后重试' });
    const cookie = req.app.locals.sessionCookie;
    if (cookie) res.clearCookie(cookie.name, cookie.options);
    res.json({ success: true });
  });
});

function currentUserPayloadFromSqlite(req) {
  const { permSet } = getUserEffectivePermissions(req.session.userId);
  const rbacRoles = getUserRoleCodes(req.session.userId, req.session.userRole);
  const department = req.session.departmentId
    ? legacyDb().prepare('SELECT name FROM departments WHERE id=?').get(req.session.departmentId)
    : null;
  return {
    id: req.session.userId,
    name: req.session.userName,
    role: req.session.userRole,
    departmentId: req.session.departmentId,
    departmentName: department && department.name || null,
    rbacRoles,
    roleCodes: rbacRoles.map(role => role.code),
    permissions: Array.from(permSet)
  };
}

async function currentUserPayload(req, options) {
  if (!useMysqlIdentityReadModel()) return currentUserPayloadFromSqlite(req);
  const repo = await identityRepository();
  const payload = await repo.getCurrentUserPayload(req.session, options);
  if (!payload) {
    const error = new Error('用户不存在');
    error.statusCode = 401;
    throw error;
  }
  return payload;
}

router.get('/session', (req, res, next) => {
  if (!req.session || (!requestPersonId(req) && req.session.identityKind !== 'system_admin')) {
    return res.json({ authenticated: false });
  }
  return requireAuth(req, res, next);
}, (req, res) => {
  return runAsyncAction(res, async () => {
    return res.json({ authenticated: true, user: await currentUserPayload(req,{includeDirectoryAccess:true}) });
  }, useMysqlIdentityReadModel() ? '身份 MySQL 读取模型不可用' : null);
});

router.get('/me', requireAuth, (req, res) => {
  return runAsyncAction(res, async () => {
    res.json(await currentUserPayload(req));
  }, useMysqlIdentityReadModel() ? '身份 MySQL 读取模型不可用' : null);
});

// GET /api/users/:id/roles — get user's assigned roles
router.get('/users/:id/roles', requireAuth, requireOrgPermission('identity:read'), (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      const repo = await identityRepository();
      return res.json(await repo.getAssignedRoles(req.params.id));
    }, '身份 MySQL 读取模型不可用');
  }

  return runDbAction(res, () => {
    const roles = legacyDb().prepare(`
      SELECT r.role_id, r.role_code, r.role_name, r.is_system
      FROM user_roles ur JOIN roles r ON ur.role_id = r.role_id
      WHERE ur.user_id=?
      ORDER BY r.is_system DESC, r.role_code
    `).all(req.params.id);
    res.json(roles);
  });
});

// PUT /api/users/:id/roles — set user roles (replace all)
router.put('/users/:id/roles', requireAuth, requireOrgPermission('identity:assign-role'), (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      const { role_ids } = req.body;
      if (!Array.isArray(role_ids) || role_ids.length === 0) {
        return res.status(400).json({ error: '至少需要一个角色' });
      }

      const repo = await identityRepository();
      const updated = await repo.replaceUserRoles(Number(req.params.id), role_ids, requestPersonId(req));
      if (!updated) return res.status(404).json({ error: '用户不存在' });
      return res.json({ success: true });
    }, '身份 MySQL 读取模型不可用');
  }

  return runDbAction(res, () => {
    const { role_ids } = req.body;
    if (!Array.isArray(role_ids) || role_ids.length === 0) {
      return res.status(400).json({ error: '至少需要一个角色' });
    }

    const user = legacyDb().prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
    if (!user) return res.status(404).json({ error: '用户不存在' });

    legacyDb().transaction(() => {
      const compatibleRole = chooseCompatibleRole(null, role_ids, user.role);
      syncUserRoles(req.params.id, role_ids, compatibleRole, req.session.userId);
      legacyDb().prepare('UPDATE users SET role=? WHERE id=?').run(compatibleRole, req.params.id);
    })();

    res.json({ success: true });
  });
});

// GET /api/permissions — all permission definitions grouped by resource
router.get('/permissions', requireAuth, requireOrgPermission('identity:read'), (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      const repo = await identityRepository();
      return res.json(await repo.getPermissionsGrouped());
    }, '身份 MySQL 读取模型不可用');
  }

  return runDbAction(res, () => {
    const perms = legacyDb().prepare('SELECT * FROM permissions ORDER BY resource, action').all();
    const grouped = {};
    for (const p of perms) {
      if (!grouped[p.resource]) grouped[p.resource] = [];
      grouped[p.resource].push(p);
    }
    res.json(grouped);
  });
});

// GET /api/me/password-status — check if using default password
router.get('/me/password-status', requireAuth, (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      const repo = await identityRepository();
      const status = await repo.getPasswordStatus(req.session.userId);
      if (!status) return res.status(404).json({ error: '用户不存在' });
      return res.json(status);
    }, '身份 MySQL 读取模型不可用');
  }

  return runDbAction(res, () => {
    const user = legacyDb().prepare('SELECT must_change_password FROM users WHERE id=?').get(req.session.userId);
    if (!user) return res.status(404).json({ error: '用户不存在' });
    res.json({ is_default_password: Boolean(user.must_change_password) });
  });
});

// POST /api/me/password — change own password
router.post('/me/password', requireAuth, (req, res) => {
  if (useMysqlIdentityReadModel()) {
    return runAsyncAction(res, async () => {
      const { current_password, new_password } = req.body;
      if (!current_password || !new_password) return res.status(400).json({ error: '缺少当前密码或新密码' });

      const repo = await identityRepository();
      const user = await repo.getPasswordCredential(req.session.userId);
      if (!user) return res.status(404).json({ error: '用户不存在' });
      if (!verifyPassword(current_password, user.password_hash)) return res.status(403).json({ error: '当前密码不正确' });

      if (verifyPassword(new_password, user.password_hash)) {
        return res.status(400).json({ code: 'PASSWORD_REUSE_NOT_ALLOWED', error: '新密码不能与当前密码相同' });
      }

      const strengthError = validatePasswordStrength(new_password, user);
      if (strengthError) return res.status(400).json({ error: strengthError });

      const updated = await repo.updateOwnPassword(req.session.userId, hashPassword(new_password));
      if (!updated) return res.status(404).json({ error: '用户不存在' });
      return res.json({ success: true });
    }, '身份 MySQL 读取模型不可用');
  }

  return runDbAction(res, () => {
    const { current_password, new_password } = req.body;
    if (!current_password || !new_password) return res.status(400).json({ error: '缺少当前密码或新密码' });

    const user = legacyDb().prepare('SELECT employee_no, password_hash FROM users WHERE id=?').get(req.session.userId);
    if (!user) return res.status(404).json({ error: '用户不存在' });
    if (!verifyPassword(current_password, user.password_hash)) return res.status(403).json({ error: '当前密码不正确' });

    if (verifyPassword(new_password, user.password_hash)) {
      return res.status(400).json({ code: 'PASSWORD_REUSE_NOT_ALLOWED', error: '新密码不能与当前密码相同' });
    }

    const strengthError = validatePasswordStrength(new_password, user);
    if (strengthError) return res.status(400).json({ error: strengthError });

    const hash = hashPassword(new_password);
    legacyDb().prepare('UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?').run(hash, req.session.userId);
    res.json({ success: true });
  });
});

router.setIdentityRepositoryFactory = setIdentityRepositoryFactory;
router.resetIdentityRepositoryFactory = resetIdentityRepositoryFactory;

module.exports = router;
