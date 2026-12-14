import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { isIP } from 'node:net';

export class ChangeError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}
export function check(ok, status = 422, code = 'INVALID_INPUT') {
  if (!ok) throw new ChangeError(status, code);
}
export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const mac = (key, text) => createHmac('sha256', key).update(text).digest('hex');
export const uuid = (value) =>
  typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
export const validHash = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export const nonempty = (s, max = 100) =>
  typeof s === 'string' && !!s.trim() && s.length <= max && !/[\x00-\x1f]/.test(s);

function match(expected, actual) {
  return validHash(actual) && timingSafeEqual(Buffer.from(expected), Buffer.from(actual));
}

// Bind each ciphertext to its storage key so moving a snapshot between actors or rows fails.
export function envelope(key) {
  check(Buffer.isBuffer(key) && key.length === 32, 500, 'INVALID_ENCRYPTION_KEY');
  function seal(context, bytes) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(context));
    const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  }
  function open(context, bytes) {
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
  }
  return { seal, open };
}

const roles = new Set([
  'APPLICANT',
  'DIGITAL',
  'DEPT_HEAD',
  'OWNER',
  'IT',
  'PLANNER',
  'LEADER',
  'GM',
  'VERIFIER',
  'HR',
  'AUDITOR',
]);
export const isDigital = (actor) => actor.department === '数字工程室' && actor.roles.includes('DIGITAL');
export const isManager = (actor) => actor.name === '马成文' && actor.roles.includes('GM');
export function authenticate(headers, secret, now) {
  const ticket =
    headers.authorization?.match(/^Bearer ([\w.-]+)$/)?.[1] ??
    headers.cookie?.match(/(?:^|;\s*)__Host-Change=([\w.-]+)(?:;|$)/)?.[1];
  const [data, signature, ...extra] = (ticket || '').split('.');
  check(data && !extra.length && match(mac(secret, data), signature), 401, 'UNAUTHENTICATED');
  let claims;
  try {
    claims = JSON.parse(Buffer.from(data, 'base64url'));
  } catch {
    throw new ChangeError(401, 'UNAUTHENTICATED');
  }
  const { aud, iat, exp } = claims || {};
  check(
    aud === 'infomat-changes' &&
      Number.isSafeInteger(iat) &&
      Number.isSafeInteger(exp) &&
      iat <= now &&
      exp > now &&
      exp - iat <= 900000,
    403,
    'FORBIDDEN'
  );
  return validatedActor(claims);
}

export function validatedActor({ id, department, line, name, roles: assigned, tables, client_ip }) {
  check(
    [id, department, line].every((x) => nonempty(x)) &&
      Array.isArray(assigned) &&
      assigned.length &&
      assigned.every((r) => roles.has(r)) &&
      (!assigned.includes('DIGITAL') || isDigital({ department, roles: assigned })) &&
      (!assigned.includes('GM') || isManager({ name, roles: assigned })) &&
      (client_ip === undefined || (typeof client_ip === 'string' && isIP(client_ip))) &&
      Array.isArray(tables) &&
      tables.length &&
      tables.every((x) => nonempty(x, 128)),
    403,
    'FORBIDDEN'
  );
  return {
    id,
    department,
    line,
    name: nonempty(name) ? name : undefined,
    roles: assigned,
    tables,
    client_ip,
  };
}

export function verifyWebhook(headers, bytes, secret, now) {
  const stamp = headers['x-change-timestamp'];
  check(
    /^\d{13}$/.test(stamp) &&
      Math.abs(now - Number(stamp)) <= 300000 &&
      match(
        createHmac('sha256', secret)
          .update(stamp + '.')
          .update(bytes)
          .digest('hex'),
        headers['x-change-signature']
      ),
    401,
    'INVALID_SIGNATURE'
  );
}

export function accessScope(actor) {
  const has = (role) => actor.roles.includes(role);
  const global =
    has('AUDITOR') ||
    isManager(actor) ||
    isDigital(actor) ||
    ((has('IT') || has('PLANNER')) && actor.department === '经营发展部') ||
    (has('HR') && actor.department === '行政人事部');
  return {
    global,
    department: has('DEPT_HEAD') || has('VERIFIER'),
    line: has('LEADER'),
    owner: has('OWNER'),
  };
}
export const permitted = (actor, table) => actor.tables.includes('*') || actor.tables.includes(table);
export function canRead(t, actor) {
  const scope = accessScope(actor);
  return (
    permitted(actor, t.payload.table) &&
    (t.applicant.id === actor.id ||
      (t.state !== 'DRAFT' &&
        (scope.global ||
          (scope.department && t.applicant.department === actor.department) ||
          (scope.line && t.applicant.line === actor.line) ||
          (scope.owner && t.owners.includes(actor.department)))))
  );
}
