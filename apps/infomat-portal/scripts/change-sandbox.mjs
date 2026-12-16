// Invoked via stdin in the candidate container only. The parent provides a new TLS-only MySQL user.
// The synthetic DaaS is mounted read-only into this test, never copied into the portal image.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { createServer as secureServer } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { issueAssertion } from './shared-kernel.mjs';
import { createCorrectionServer } from '/simulation/server.mjs';

const check = (ok, code) => {
  if (!ok) throw Error(code);
};
const settings = '/run/changes/';
const fake = () => randomBytes(32).toString('hex');
const token = fake(),
  webhookSecret = fake(),
  encryption = process.env.SANDBOX_KEY;
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const issuer = 'synthetic-authority',
  host = 'portal.isolation.invalid';
const audience = 'infomat-changes',
  origin = 'https://' + host;
const roles = [
  'APPLICANT',
  'DIGITAL',
  'OWNER',
  'DEPT_HEAD',
  'IT',
  'PLANNER',
  'VERIFIER',
  'HR',
  'LEADER',
  'GM',
  'AUDITOR',
];
const assignments = roles.map((role) => ({
  id: role,
  roles: [role],
  line: 'demo',
  tables: ['demo_orders'],
  department:
    role === 'DIGITAL'
      ? '数字工程室'
      : ['PLANNER', 'IT'].includes(role)
        ? '经营发展部'
        : role === 'HR'
          ? '行政人事部'
          : 'OPS',
  name: role === 'GM' ? '马成文' : undefined,
}));
const set = (name, value) => writeFileSync(settings + name, value + '\n', { mode: 0o600 });
const fixedEnv = {
  PATH: process.env.PATH,
  NODE_OPTIONS: '--dns-result-order=ipv4first',
  PORTAL_GATEWAY_DOMAIN: 'isolation.invalid',
  PORTAL_IDENTITY_ISSUER: issuer,
  PORTAL_IDENTITY_KEY_FILE: settings + 'public.pem',
  PORTAL_BIND_HOST: '127.0.0.1',
  PORTAL_PORT: '8080',
  CHANGE_AUTH_MODE: 'portal',
  CHANGE_REQUIRE_TLS: '1',
  CHANGE_ASSIGNMENTS_FILE: settings + 'assignments.json',
  CHANGE_DB_HOST: 'localhost',
  CHANGE_DB_INSTANCE: process.env.SANDBOX_INSTANCE,
  CHANGE_DB_CA_FILE: '/ephemeral/db-ca.pem',
  NODE_EXTRA_CA_CERTS: '/ephemeral/daas-ca.pem',
  CHANGE_DB_PASSWORD_FILE: settings + 'db-password',
  CHANGE_DAAS_TOKEN_FILE: settings + 'daas-token',
  CHANGE_WEBHOOK_SECRET_FILE: settings + 'webhook-secret',
  CHANGE_ENCRYPTION_KEY_FILE: settings + 'encryption-key',
  CHANGE_ENABLED: '1',
  CHANGE_MODE: 'preview',
};
let phase = 'INIT',
  child,
  commands = 0,
  callbacks = 0,
  accepted = 0;
const result = { port: 8080, modes: [], rejected: [], tls: true };
const identity = (sub, aud = audience) => {
  const [header, data] = issueAssertion({ iss: issuer, sub, aud, roles: ['admin'] }, privateKey).split('.');
  const claims = { ...JSON.parse(Buffer.from(data, 'base64url')), client_ip: '192.0.2.1' };
  const input = header + '.' + Buffer.from(JSON.stringify(claims)).toString('base64url');
  return input + '.' + sign(null, Buffer.from(input), privateKey).toString('base64url');
};

function call(path, { actor, body, headers = {}, expected = 200 } = {}) {
  const binary = Buffer.isBuffer(body);
  const payload = binary ? body : body && JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: 8080,
        method: body ? 'POST' : 'GET',
        path,
        headers: {
          host,
          ...(actor ? { 'x-infomat-change-identity': identity(actor) } : {}),
          ...(body
            ? {
                'x-change-request': '1',
                origin,
                'content-type': binary ? 'application/octet-stream' : 'application/json',
              }
            : {}),
          ...headers,
        },
        signal: AbortSignal.timeout(5000),
      },
      (res) => {
        const chunks = [];
        res.on('data', (part) => chunks.push(part));
        res.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            check(res.statusCode === expected, 'HTTP_' + res.statusCode);
            resolve(res.headers['content-type']?.includes('application/json') ? JSON.parse(text) : text);
          } catch (error) {
            reject(error);
          }
        });
      }
    );
    req.on('error', reject);
    req.end(payload);
  });
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  const done = once(child, 'exit', { signal: AbortSignal.timeout(12000) });
  child.kill('SIGTERM');
  const [status] = await done;
  check(status === 0, 'STOP');
  child = null;
}
async function start(mode) {
  await stop();
  phase = 'BOOT_' + mode.toUpperCase();
  const env =
    mode === 'off' ? { PATH: process.env.PATH, PORTAL_PORT: '8080' } : { ...fixedEnv, CHANGE_MODE: mode };
  // This fixture supplies separate signed change identities, without a live account provider.
  const boot = "import { startPortal } from './server.mjs'; await startPortal({ directoryOnly: true });";
  child = spawn(process.execPath, ['--input-type=module', '-e', boot], { env, stdio: 'ignore' });
  for (let i = 0; i < 120; i++) {
    try {
      const health = await call('/api/health');
      if (health.service === 'infomat-portal' && health.status === 'ok') {
        result.modes.push(mode);
        return;
      }
    } catch {
      // A listening health endpoint is not expected until dependency checks have completed.
    }
    check(child.exitCode === null, 'PROCESS_EXIT');
    await delay(100);
  }
  throw Error('BOOT_TIMEOUT');
}
async function preflight(extra = {}, expected, ...options) {
  try {
    const { stdout: output } = await promisify(execFile)(
      process.execPath,
      ['changes/preflight.mjs', ...options],
      { env: { ...fixedEnv, ...extra }, timeout: 20000, encoding: 'utf8' }
    );
    check(!expected, 'FAIL_OPEN');
    return JSON.parse(output);
  } catch (error) {
    if (!error.stderr) throw error;
    const code = JSON.parse(error.stderr.trim().split('\n').at(-1)).error;
    check(expected && code === expected, code);
    result.rejected.push(code);
  }
}
async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function verify() {
  check(
    process.getuid() === 1000 &&
      !existsSync('test') &&
      !existsSync('changes/schema.sql') &&
      !existsSync('scripts'),
    'IMAGE_CONTENT'
  );
  set('db-password', process.env.SANDBOX_PASSWORD);
  set('daas-token', token);
  set('webhook-secret', webhookSecret);
  set('encryption-key', encryption);
  set('public.pem', publicKey.export({ type: 'spki', format: 'pem' }));
  set('assignments.json', JSON.stringify(assignments));
  phase = 'EMPLOYEE_CHECK';
  const links = assignments.map(({ id }, idx) => ({ subject: id, employee_no: 'SYNTH-' + idx }));
  const directory = {
    title: '当前完整员工名录',
    headers: ['工号', '姓名', '所属部门', '在职状态'],
    syncedAt: new Date().toISOString(),
    rows: assignments.map((who, idx) => [links[idx].employee_no, who.name ?? who.id, who.department, '在职']),
  };
  const files = {
    CHANGE_EMPLOYEE_LINKS_FILE: settings + 'links.json',
    CHANGE_EMPLOYEE_FEED_FILE: settings + 'directory.json',
  };
  set('links.json', JSON.stringify(links));
  set('directory.json', JSON.stringify(directory));
  result.personnel = await preflight(files, undefined, '--employees');
  check(result.personnel.checked === assignments.length, 'CHECK_COUNT');
  directory.rows[0][3] = '离职';
  set('directory.json', JSON.stringify(directory));
  await preflight(files, 'EMPLOYEE_INACTIVE', '--employees');
  const hook = createServer((req, res) => {
    callbacks++;
    const forward = request(
      {
        hostname: '127.0.0.1',
        port: 8080,
        path: '/api/changes/webhook',
        method: 'POST',
        headers: { ...req.headers, host },
      },
      (reply) => {
        if (reply.statusCode === 200) accepted++;
        res.writeHead(reply.statusCode);
        reply.pipe(res);
      }
    );
    forward.on('error', () => {
      res.writeHead(503);
      res.end();
    });
    req.pipe(forward);
  });
  const webhookUrl = await listen(hook);
  const handler = createCorrectionServer({ token, webhookUrl, webhookSecret });
  const daas = secureServer(
    { cert: readFileSync('/ephemeral/daas-ca.pem'), key: readFileSync('/ephemeral/daas-key.pem') },
    (req, res) => {
      if (req.method === 'POST') commands++;
      handler.emit('request', req, res);
    }
  );
  fixedEnv.CHANGE_DAAS_ORIGIN = (await listen(daas)).replace('http:', 'https:');
  phase = 'PREFLIGHT';
  result.before = await preflight();
  const probeEnv = { CHANGE_READ_PROBES_FILE: settings + 'probes.json' };
  set('probes.json', JSON.stringify([{ table: 'demo_orders', record_id: 'SO-001' }]));
  result.probes = (await preflight(probeEnv, undefined, '--records')).probes;
  check(result.probes.records === 1 && result.probes.masked_fields === 1 && !commands, 'PROBE_SCOPE');
  set('probes.json', JSON.stringify([{ table: 'demo_items', record_id: 'IT-001' }]));
  await preflight(probeEnv, 'UNASSIGNED_PROBE_TABLE', '--records');
  await preflight({ CHANGE_DB_INSTANCE: randomUUID() }, 'WRONG_CONTROL_INSTANCE');
  await preflight({ CHANGE_DB_HOST: '127.0.0.1' }, 'INVALID_CONFIG');
  await preflight({ NODE_EXTRA_CA_CERTS: '/ephemeral/db-ca.pem' }, 'DAAS_UNAVAILABLE');
  set('assignments.json', JSON.stringify(assignments.filter((s) => s.id !== 'DIGITAL')));
  await preflight({}, 'INCOMPLETE_APPROVAL_COVERAGE');
  set('assignments.json', JSON.stringify(assignments.filter((s) => s.id !== 'OWNER')));
  check((await preflight()).post_execution_coverage === 'incomplete', 'POST_COVERAGE');
  await preflight({ CHANGE_MODE: 'active' }, 'INCOMPLETE_POST_EXECUTION_COVERAGE');
  set('assignments.json', JSON.stringify(assignments));
  await start('preview');
  phase = 'IDENTITY';
  const api = '/api/changes/',
    actor = 'APPLICANT';
  check(!(await call('/')).includes('href="/changes/"'), 'PUBLIC_LINK');
  check((await call('/', { actor })).includes('href="/changes/"'), 'NO_LINK');
  await call('/changes/', { expected: 404 });
  await call('/changes/', { actor });
  await call(api + 'catalog', {
    expected: 401,
    headers: { 'x-infomat-change-identity': identity(actor, 'infomat-portal') },
  });
  await call(api + 'catalog', { expected: 403, actor: 'UNASSIGNED' });
  const catalog = await call(api + 'catalog', { actor });
  check(catalog.mode === 'preview' && !catalog.can_create && catalog.tables.length === 1, 'SCOPE');
  await call(api + 'tickets', { actor, body: {}, expected: 503 });
  await call(api + 'webhook', { body: {}, expected: 503 });
  check(!commands, 'PREVIEW_DISPATCH');
  await start('active');
  phase = 'APPLY';
  const withoutIP = issueAssertion({ iss: issuer, sub: actor, aud: audience, roles: [] }, privateKey);
  const denied = await call(api + 'tickets', {
    body: {},
    headers: { 'x-infomat-change-identity': withoutIP },
    expected: 403,
  });
  check(denied.error === 'CLIENT_IP_REQUIRED', 'CLIENT_IP');
  await call(api + 'tickets', {
    actor,
    body: {},
    headers: { origin: 'https://other.invalid' },
    expected: 403,
  });
  await call(api + 'webhook', { body: {}, expected: 401 });
  const snap = await call(api + 'snapshot?table=demo_orders&record_id=SO-001', { actor });
  check(snap.values.amount === '••••', 'MASK');
  const upload = async (who) =>
    (await call(api + 'files', { actor: who, body: Buffer.from('proof ' + who) })).file_hash;
  const trace = randomUUID();
  let { ticket } = await call(api + 'tickets', {
    actor,
    headers: { 'x-trace-id': trace },
    body: {
      table: 'demo_orders',
      record_id: 'SO-001',
      snapshot_token: snap.snapshot_token,
      field: 'quantity',
      after_value: 20,
      reason: 'ENTRY',
      inputs: {
        controlled: true,
        verified: true,
        risk: '1',
        urgency: 'NORMAL',
        evidence: await upload(actor),
      },
    },
  });
  const url = api + 'tickets/' + ticket.id;
  await call(url + '/submit', { actor, body: { version: ticket.version } });
  phase = 'APPROVE';
  check(!(await call(url, { actor: 'GM' })).actions.length, 'SKIP_REVIEW');
  for (const [who, action] of [
    ['DIGITAL', 'assess'],
    ['GM', 'approve'],
  ]) {
    const info = await call(url, { actor: who });
    const choice = info.actions[0],
      inputs = {};
    check(!commands && info.ticket.stage === who && choice?.id === action, 'ROUTE');
    for (const f of choice.fields) {
      if (f.type === 'file') inputs[f.id] = await upload(who);
      else if (f.type === 'checkbox') inputs[f.id] = true;
      else if (f.type === 'datetime-local')
        inputs[f.id] = new Date(Date.now() + (f.id === 'window_start' ? 7 : 9) * 3600000)
          .toISOString()
          .slice(0, 16);
      else inputs[f.id] = f.options[0].value;
    }
    const answer = await call(url + '/decide', {
      actor: who,
      body: { version: info.ticket.version, action: choice.id, inputs },
    });
    check(answer.ticket.stage === (who === 'DIGITAL' ? 'GM' : 'RELEASED'), 'NEXT_STAGE');
  }
  phase = 'EXECUTE';
  for (let i = 0; i < 80 && accepted === 0; i++) await delay(100);
  const detail = await call(url, { actor });
  const route = detail.events
    .filter((e) => ['submit', 'assess', 'approve'].includes(e.detail.action))
    .map((e) => e.operator_id);
  check(route.join(',') === 'APPLICANT,DIGITAL,GM' && detail.ticket.operator_id === 'GM', 'APPROVAL_TRACE');
  result.approval_path = route;
  check(
    detail.events.find((e) => e.kind === 'TICKET_SNAPSHOT')?.detail.client_ip === '192.0.2.1',
    'IP_AUDIT'
  );
  check(
    commands === 1 &&
      accepted === 1 &&
      detail.ticket.stage === 'VERIFY' &&
      detail.ticket.receipt?.trace_id === trace &&
      detail.events.some((e) => e.detail.webhook?.affected_rows === 1),
    'CALLBACK'
  );
  phase = 'REVOCATION';
  const headers = { 'x-infomat-change-identity': identity('VERIFIER') };
  const before = await call(url, { headers });
  check(
    before.actions.some((action) => action.id === 'verify'),
    'VERIFIER_SCOPE'
  );
  set('assignments.json', JSON.stringify(assignments.filter((a) => a.id !== 'VERIFIER')));
  await call(url, { headers, expected: 403 });
  await call(url + '/decide', {
    headers,
    body: { version: before.ticket.version, action: 'verify' },
    expected: 403,
  });
  await call('/changes/', { headers, expected: 404 });
  check(!(await call('/', { headers })).includes('href="/changes/"'), 'REVOKED_LINK');
  set('assignments.json', JSON.stringify(assignments));
  await call(api + 'catalog', { headers, expected: 403 });
  check((await call(url, { actor })).ticket.version === before.ticket.version, 'REVOKED_WRITE');
  result.revocation = { unchanged_ticket: true, blocked_existing_assertion: true, hidden_entry: true };
  await start('drain');
  await call(api + 'files', { actor, body: Buffer.from('not stored'), expected: 503 });
  check(!(await call(url, { actor: 'VERIFIER' })).actions.length, 'DRAIN_WRITE');
  await start('off');
  await call('/changes/', { expected: 404 });
  await call(api + 'catalog', { expected: 503 });
  phase = 'RESTORE';
  set('encryption-key', fake());
  await preflight({}, 'CONTROL_KEY_OR_DATA_MISMATCH');
  set('encryption-key', encryption);
  result.after = await preflight();
  check(
    result.after.ticket_sample === 1 &&
      result.after.object_sample === 1 &&
      !result.after.queued &&
      !result.after.executing,
    'UNSETTLED'
  );
  await start('active');
  const reopened = await call(url, { actor: 'VERIFIER' });
  check(
    reopened.actions.length && reopened.ticket.trace_id === trace && reopened.ticket.stage === 'VERIFY',
    'RECOVERY'
  );
  await delay(1200);
  await stop();
  check(commands === 1, 'DUPLICATE');
  result.commands = commands;
  result.callbacks = callbacks;
  result.accepted = accepted;
  result.reopened_stage = reopened.ticket.stage;
  hook.close();
  daas.close();
  handler.close();
}
try {
  await verify();
  process.stdout.write(JSON.stringify(result) + '\n', () => process.exit(0));
} catch (error) {
  if (child && child.exitCode === null) child.kill('SIGTERM');
  const code = /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'FAILED';
  process.stderr.write('REHEARSAL_FAILED ' + phase + ' ' + code + '\n', () => process.exit(1));
}
