import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { check, isDigital, isManager, nonempty, permitted, uuid, validHash } from './security.mjs';
import { createGateway } from './gateway.mjs';
import { createStore } from './store.mjs';
import { loadPrincipal } from './principal.mjs';

const settings = [
  'CHANGE_DB_PASSWORD',
  'CHANGE_ENCRYPTION_KEY',
  'CHANGE_DAAS_TOKEN',
  'CHANGE_WEBHOOK_SECRET',
  'CHANGE_IDENTITY_SECRET',
];
const requireConfig = (ok) => check(ok, 500, 'INVALID_CONFIG');

export async function readSettings(source) {
  const env = { ...source };
  for (const name of settings) {
    const path = env[name + '_FILE'];
    if (path === undefined) continue;
    requireConfig(nonempty(path, 2048) && env[name] === undefined);
    try {
      env[name] = (await readFile(path, 'utf8')).replace(/\r?\n$/, '');
    } catch {
      check(false, 500, 'INVALID_SECRET_FILE');
    }
    requireConfig(nonempty(env[name], 4096));
  }
  const {
    CHANGE_DB_HOST: host,
    CHANGE_DB_PASSWORD: password,
    CHANGE_DB_PORT: port = '3306',
    CHANGE_DAAS_ORIGIN: origin,
    CHANGE_DAAS_TOKEN: token,
    CHANGE_ENCRYPTION_KEY: hex,
    CHANGE_WEBHOOK_SECRET: webhookSecret,
    CHANGE_DB_INSTANCE: instance,
  } = env;
  const loopback = host === '127.0.0.1';
  const secrets = settings.map((k) => env[k]).filter((x) => x !== undefined);
  requireConfig(
    nonempty(host, 253) &&
      (loopback || (!isIP(host) && /^[a-z0-9.-]+$/i.test(host))) &&
      /^[1-9]\d{0,4}$/.test(port) &&
      Number(port) <= 65535 &&
      validHash(hex) &&
      nonempty(password, 4096) &&
      nonempty(origin, 2048) &&
      nonempty(token, 4096) &&
      nonempty(webhookSecret, 4096) &&
      webhookSecret.length >= 32 &&
      new Set(secrets).size === secrets.length
  );
  const principal = await loadPrincipal(env);
  const portal = principal.kind === 'portal';
  const mode = env.CHANGE_MODE ?? (portal ? 'preview' : 'active');
  requireConfig(['preview', 'active', 'drain'].includes(mode) && (!instance || uuid(instance)));
  if (portal) requireConfig(uuid(instance) && /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(env.PORTAL_GATEWAY_DOMAIN));
  if (!loopback || env.CHANGE_REQUIRE_TLS === '1') {
    requireConfig(!loopback && uuid(instance) && origin.startsWith('https://'));
  }
  let ssl;
  if (!loopback) {
    ssl = { verifyIdentity: true, rejectUnauthorized: true };
    if (env.CHANGE_DB_CA_FILE) ssl.ca = await readFile(env.CHANGE_DB_CA_FILE, 'utf8');
  }
  const key = Buffer.from(hex, 'hex');
  const gateway = createGateway({ origin, token, key, requireTrace: true });
  return {
    gateway,
    principal,
    webhookSecret,
    key,
    mode,
    instance,
    expectedOrigin: portal ? 'https://portal.' + env.PORTAL_GATEWAY_DOMAIN : undefined,
    config: { host, port: Number(port), password, user: 'change_app', ssl, connectTimeout: 5000 },
  };
}

// Detect an incomplete assignment set without turning a portal role into a business role.
export function checkCoverage(catalog, subjects) {
  const tables = new Set(catalog.tables.map((t) => t.id));
  check(
    subjects.every((s) => s.tables.every((id) => id === '*' || tables.has(id))),
    500,
    'UNKNOWN_ASSIGNED_TABLE'
  );
  const applicants = subjects.filter((s) => s.roles.includes('APPLICANT'));
  check(applicants.length, 500, 'NO_APPLICANT');
  let postCoverage = true;
  for (const table of catalog.tables) {
    const group = subjects.filter((s) => permitted(s, table.id));
    for (const applicant of applicants.filter((s) => permitted(s, table.id))) {
      const candidates = (role, department) =>
        group.filter(
          (s) =>
            s.id !== applicant.id &&
            s.roles.includes(role) &&
            (!department || s.department === department) &&
            (role !== 'LEADER' || s.line === applicant.line)
        );
      const reviewers = candidates('DIGITAL').filter(isDigital);
      const managers = candidates('GM').filter((g) => isManager(g) && reviewers.some((r) => r.id !== g.id));
      check(managers.length, 500, 'INCOMPLETE_APPROVAL_COVERAGE');
      // Verification and corrective work follow execution. They are not approval steps.
      const heads = candidates('DEPT_HEAD', applicant.department);
      const verifiers = candidates('VERIFIER', applicant.department);
      postCoverage &&= Boolean(
        table.owners.every((d) => candidates('OWNER', d).length) &&
        candidates('LEADER').length &&
        candidates('HR', '行政人事部').length &&
        candidates('IT', '经营发展部').length &&
        candidates('PLANNER', '经营发展部').length &&
        managers.every((g) =>
          heads.some((h) => h.id !== g.id && verifiers.some((v) => v.id !== g.id && v.id !== h.id))
        )
      );
    }
  }
  return { postCoverage };
}

export async function openRuntime(env, { preflight = false } = {}) {
  const { instance, config, key, ...options } = await readSettings(env);
  const store = await createStore(config, key);
  try {
    const stats = await store.inspect(instance);
    const report = {
      mode: options.mode,
      auth: options.principal.kind,
      instance_pinned: !!instance,
      ...stats,
    };
    // Reconciliation must still run if the catalog service is degraded.
    if (preflight || options.mode !== 'drain') {
      const catalog = await options.gateway.inspect(randomUUID());
      report.catalog_tables = catalog.tables.length;
      if (options.principal.kind === 'portal') {
        const { postCoverage } = checkCoverage(catalog, options.principal.assignments);
        report.post_execution_coverage = postCoverage ? 'checked' : 'incomplete';
        if (options.mode === 'active') check(postCoverage, 500, 'INCOMPLETE_POST_EXECUTION_COVERAGE');
        report.assignment_coverage = 'checked';
      } else report.assignment_coverage = 'external';
    }
    return { ...options, store, report };
  } catch (error) {
    await store.close();
    throw error;
  }
}
