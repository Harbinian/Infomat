// Runs only inside the temporary, disconnected viewer container.
import { writeFileSync } from 'node:fs';
import { request, createServer } from 'node:http';
import { once } from 'node:events';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

assert.equal(process.env.INFOMAT_MAP_FIXTURE, '1');
const fixture = { metadata: { snapshot: 'isolated', counts: { files: 0 } }, files: [] };
writeFileSync('/data/map.json', JSON.stringify(fixture), { flag: 'wx' });
const hardened = process.argv.includes('--private');
const path = '/run/infomat/map.sock';
if (hardened) {
  process.chdir('/run/infomat');
  await import('file:///data/scripts/prepare-code-map-socket.mjs');
  await import('file:///run/infomat/private-viewer.mjs');
}
const { configuredIngress } = await import('file:///data/ingress.mjs');
const { issueAssertion } = await import('file:///data/shared-kernel.mjs');
const pair = generateKeyPairSync('ed25519');
const identity = { issuer: 'isolation', key: pair.publicKey };
const config = { PORTAL_GATEWAY_DOMAIN: 'test.invalid' };
if (hardened) config.PORTAL_CODE_MAP_SOCKET = path;
const gateway = await configuredIngress(config, {
  host: '127.0.0.1',
  identity,
  items: [{ id: 'code-map', access: 'host', port: 8080 }],
});
if (hardened) {
  const { probeService } = await import('file:///data/webpage-status.mjs');
  const status = await probeService(
    { id: 'code-map', port: 18080, path: '/', pageMarker: '代码地图' },
    { codeMapSocket: gateway.codeMapSocket }
  );
  assert.equal(status.state, 'reachable');
}
const app = createServer((req, res) => gateway.handle(req, res, randomUUID()));
app.listen(0, '127.0.0.1');
await once(app, 'listening');
try {
  const cases = [];
  async function check(port, path, role, method = 'GET') {
    const headers = { host: 'code-map.test.invalid', origin: 'https://code-map.test.invalid' };
    if (role)
      headers['x-infomat-identity'] = issueAssertion(
        { roles: [role], sub: 'fixture', iss: identity.issuer, aud: 'infomat-portal' },
        pair.privateKey
      );
    const req = request({ hostname: '127.0.0.1', port, path, method, headers });
    req.end();
    const [res] = await once(req, 'response');
    const body = [];
    for await (const chunk of res) body.push(chunk);
    if (res.statusCode === 200) {
      const text = Buffer.concat(body).toString();
      if (path === '/api/map') assert.deepEqual(JSON.parse(text), fixture);
      else assert.match(text, /<html/i);
    }
    cases.push({
      via: port === 8080 ? 'source' : 'gateway',
      path,
      role: role || 'anonymous',
      method,
      status: res.statusCode,
    });
    return res.statusCode;
  }
  for (const path of ['/', '/api/map']) {
    for (const role of [null, 'employee']) {
      if (hardened) {
        await assert.rejects(check(8080, path, role), { code: 'ECONNREFUSED' });
        cases.push({ via: 'source', path, role: role || 'anonymous', status: 'ECONNREFUSED' });
      } else await check(8080, path, role);
    }
    for (const [role, status] of [
      [null, 401],
      ['employee', 403],
      ['operator', 403],
      ['developer', 200],
      ['admin', 200],
    ])
      assert.equal(await check(app.address().port, path, role), status);
  }
  assert.equal(await check(app.address().port, '/api/map', 'developer', 'POST'), 403);
  await new Promise((resolve) => process.stdout.write(JSON.stringify(cases), resolve));
} finally {
  app.closeAllConnections();
  app.close();
}
if (hardened) process.exit(0);
