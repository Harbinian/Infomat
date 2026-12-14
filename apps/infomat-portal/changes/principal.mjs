// Startup is the privilege ceiling. An observed withdrawal stays in force until a controlled reload.
import { createPublicKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { verifyAssertion } from '../shared-kernel.mjs';
import { authenticate, ChangeError, check, nonempty, validatedActor } from './security.mjs';

const columns = new Set(['id', 'department', 'line', 'name', 'roles', 'tables']);

function validateAssignment(entry) {
  check(entry && Object.keys(entry).every((key) => columns.has(key)));
  validatedActor(entry);
  check(!/\s/.test(entry.id) && (entry.name === undefined || nonempty(entry.name)));
  check(
    new Set(entry.roles).size === entry.roles.length && new Set(entry.tables).size === entry.tables.length
  );
  check(!entry.tables.includes('*') || entry.tables.length === 1);
  Object.freeze(entry.roles.sort());
  Object.freeze(entry.tables.sort());
  return Object.freeze(entry);
}

function assignmentMap(text) {
  const rows = JSON.parse(text);
  check(Array.isArray(rows));
  const entries = rows.map(validateAssignment);
  const subjects = new Map(entries.map((actor) => [actor.id, actor]));
  check(subjects.size === entries.length);
  return subjects;
}

async function portalPrincipal(env) {
  const issuer = env.PORTAL_IDENTITY_ISSUER;
  check(env.CHANGE_IDENTITY_SECRET === undefined && env.CHANGE_IDENTITY_SECRET_FILE === undefined);
  check(nonempty(issuer, 2048) && issuer.trim() === issuer);
  check(nonempty(env.PORTAL_IDENTITY_KEY_FILE, 4096) && nonempty(env.CHANGE_ASSIGNMENTS_FILE, 4096));
  const pem = await readFile(env.PORTAL_IDENTITY_KEY_FILE, 'utf8');
  // createPublicKey also accepts a private key. The verifier must only be given a public key.
  check(/^-----BEGIN PUBLIC KEY-----[a-zA-Z0-9+/=\r\n]+-----END PUBLIC KEY-----$/.test(pem.trim()));
  const key = createPublicKey(pem);
  check(key.asymmetricKeyType === 'ed25519');
  const path = env.CHANGE_ASSIGNMENTS_FILE;
  let previous = await readFile(path, 'utf8');
  const subjects = assignmentMap(previous);
  check(subjects.size > 0);
  const assignments = Object.freeze([...subjects.values()]);
  async function withdrawChanges() {
    try {
      const text = await readFile(path, 'utf8');
      if (text === previous) return;
      const current = assignmentMap(text);
      for (const [id, entry] of subjects) {
        if (!isDeepStrictEqual(entry, current.get(id))) subjects.delete(id);
      }
      previous = text;
    } catch {
      throw new ChangeError(503, 'ASSIGNMENTS_UNAVAILABLE');
    }
  }

  async function identify(headers, now = Date.now()) {
    let claims;
    try {
      claims = verifyAssertion(headers['x-infomat-change-identity'], key, {
        issuer,
        audience: 'infomat-changes',
        now: Math.floor(now / 1000),
      });
    } catch {
      throw new ChangeError(401, 'UNAUTHENTICATED');
    }
    // Only the signed subject selects an assignment. Portal roles cannot confer approval authority.
    await withdrawChanges();
    const actor = subjects.get(claims.sub);
    check(
      actor && (claims.client_ip === undefined || typeof claims.client_ip === 'string'),
      403,
      'FORBIDDEN'
    );
    return validatedActor({ ...actor, client_ip: claims.client_ip });
  }
  return { kind: 'portal', assignments, identify };
}

export async function loadPrincipal(env) {
  try {
    const kind = env.CHANGE_AUTH_MODE ?? 'hmac';
    if (kind === 'portal') return await portalPrincipal(env);
    const secret = env.CHANGE_IDENTITY_SECRET;
    check(kind === 'hmac' && env.CHANGE_ASSIGNMENTS_FILE === undefined);
    check(nonempty(secret, 4096) && secret.length >= 32);
    return {
      kind,
      assignments: Object.freeze([]),
      identify: (headers, now = Date.now()) => authenticate(headers, secret, now),
    };
  } catch {
    // Neither parser diagnostics nor filesystem exceptions belong in a startup response.
    throw new ChangeError(500, 'INVALID_AUTH_CONFIG');
  }
}
