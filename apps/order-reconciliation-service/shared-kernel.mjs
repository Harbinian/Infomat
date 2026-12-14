// Shared HTTP boundary. Only trusted issuers can populate an identity.
import { createPublicKey, randomUUID, sign, verify } from 'node:crypto';

export function httpError(status, code) {
  return Object.assign(new Error(code), { status, statusCode: status, code });
}
export function hasRole(principal, role) {
  return (
    typeof role === 'string' &&
    role.length > 0 &&
    Array.isArray(principal?.roles) &&
    principal.roles.includes(role)
  );
}
export function requestId(req) {
  const supplied = req.headers?.['x-request-id'];
  return typeof supplied === 'string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(supplied) ? supplied : randomUUID();
}
export function audit(event, { actor, requestId, action, result, resource } = {}, sink = process.stderr) {
  // Do not serialize request objects, error bodies, headers or credentials.
  const item = { time: new Date().toISOString(), event, actor, requestId, action, result, resource };
  sink.write(
    JSON.stringify(item, (_, value) => (typeof value === 'string' ? value.slice(0, 180) : value)) + '\n'
  );
}
export function setting(env, name, pattern, fallback) {
  const value = env[name] || fallback;
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error('Invalid ' + name);
  return value;
}
export function sendFailure(res, error, trace) {
  const known =
    Number.isInteger(error?.status) &&
    error.status >= 400 &&
    error.status < 600 &&
    /^[A-Z][A-Z0-9_]+$/.test(error.code);
  res.writeHead(known ? error.status : 500, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify({ error: known ? error.code : 'INTERNAL_ERROR', requestId: trace }));
}
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
export function issueAssertion({ sub, roles, aud, iss }, key, now = Math.floor(Date.now() / 1000)) {
  const input =
    encode({ alg: 'EdDSA', typ: 'JWT' }) +
    '.' +
    encode({ sub, roles, aud, iss, iat: now, exp: now + 60, jti: randomUUID() });
  return input + '.' + sign(null, Buffer.from(input), key).toString('base64url');
}
export function verifyAssertion(token, publicKey, { audience, issuer, now = Math.floor(Date.now() / 1000) }) {
  const fail = () => {
    throw httpError(401, 'INVALID_ASSERTION');
  };
  try {
    if (!audience || !issuer || typeof token !== 'string' || token.length > 8192) fail();
    const parts = token.split('.');
    if (
      parts.length !== 3 ||
      parts.some((p) => !p || Buffer.from(p, 'base64url').toString('base64url') !== p)
    )
      fail();
    const [head, body, sig] = parts;
    const key = publicKey?.type === 'public' ? publicKey : createPublicKey(publicKey);
    if (
      key.asymmetricKeyType !== 'ed25519' ||
      !verify(null, Buffer.from(head + '.' + body), key, Buffer.from(sig, 'base64url'))
    )
      fail();
    const header = JSON.parse(Buffer.from(head, 'base64url').toString());
    if (header.alg !== 'EdDSA' || header.crit !== undefined || header.b64 !== undefined) fail();
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
    const { sub, iss, aud, roles, jti, iat, exp, nbf } = claims;
    if (
      iss !== issuer ||
      aud !== audience ||
      ![sub, jti].every((s) => typeof s === 'string' && /^[^\s\x00-\x1f]{1,150}$/.test(s)) ||
      !Array.isArray(roles) ||
      roles.some((r) => typeof r !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(r)) ||
      ![iat, exp, now].every(Number.isSafeInteger) ||
      iat > now ||
      exp <= now ||
      exp <= iat ||
      exp - iat > 300 ||
      (nbf !== undefined && (!Number.isSafeInteger(nbf) || nbf > now))
    )
      fail();
    return claims;
  } catch {
    fail();
  }
}
