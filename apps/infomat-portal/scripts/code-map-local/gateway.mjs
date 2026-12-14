// The gateway consumes only the private launcher's stdin. No host or container TCP listener.
import { createPublicKey, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { configuredIngress } from './ingress.mjs';
import { verifyAssertion } from './shared-kernel.mjs';

const socket = '/run/infomat/map.sock';
const issuer = 'infomat-local-windows';
const domain = 'engineering.invalid';
const principal = JSON.parse(await readFile('/opt/portal/policy.json', 'utf8')).sid;
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const reply = (row) => process.stdout.write(JSON.stringify(row) + '\n');
const failure = (status) => ({ status, headers: { 'cache-control': 'no-store' }, body: '' });

async function initialize(message) {
  if (process.getuid() !== 1000 || !/^S-1-5-[\d-]+$/.test(principal)) throw Error('Invalid account');
  const key = createPublicKey({ key: message.key, format: 'jwk' });
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Invalid session');
  const gateway = await configuredIngress(
    { PORTAL_GATEWAY_DOMAIN: domain, PORTAL_CODE_MAP_SOCKET: socket },
    { identity: { issuer, key }, host: '127.0.0.1', items: [{ id: 'code-map', access: 'host', port: 18080 }] }
  );
  process.chdir('/run/infomat');
  await import('./prepare-code-map-socket.mjs');
  await import('file:///run/infomat/private-viewer.mjs');
  for (let i = 0; i < 80; i++) {
    const s = await stat(socket).catch(() => null);
    if (s?.isSocket() && s.uid === 1000 && (s.mode & 0o077) === 0) return { gateway, key };
    await delay(25);
  }
  throw Error('No private socket');
}

async function serve({ gateway, key }, { path, method, assertion }) {
  let claims;
  try {
    claims = verifyAssertion(assertion, key, { issuer, audience: 'infomat-portal' });
  } catch {
    return failure(401);
  }
  if (claims.sub !== principal || claims.roles.length !== 1 || claims.roles[0] !== 'developer')
    return failure(403);
  if (
    method !== 'GET' ||
    typeof path !== 'string' ||
    path.length > 4096 ||
    !/^\/(?:|index\.html|favicon\.ico|style\.css|app\.js|launch\.js|vendor\/(?:cytoscape|cytoscape-dagre|dagre)\.min\.js|vendor\/cytoscape-dagre\.js|health|api\/(?:map|launch-facts|launch-evidence|source|raw-dependencies|report))(?:\?[^#\\\r\n]*)?$/.test(
      path
    )
  )
    return failure(403);
  const request = Object.assign(Readable.from([]), {
    headers: { host: 'code-map.' + domain, 'x-infomat-identity': assertion },
    method,
    url: path,
  });
  let status = 502,
    headers = {};
  const chunks = [];
  const response = Object.assign(
    new Writable({
      write(chunk, encoding, done) {
        chunks.push(chunk);
        done();
      },
    }),
    {
      writeHead(code, values) {
        status = code;
        headers = values;
        this.statusCode = code;
        this.headersSent = true;
        return this;
      },
    }
  );
  await gateway.handle(request, response, randomUUID());
  if (!response.writableFinished || response.errored) return failure(502);
  if (status !== 200 && status !== 204) return failure(status);
  return { status, headers, body: Buffer.concat(chunks).toString('base64') };
}

// Closing the pipe also ends the private viewer and its tmpfs.
try {
  let session;
  for await (const line of lines) {
    if (line.length > 16384) throw Error('Request too large');
    const input = JSON.parse(line);
    if (!session) {
      session = await initialize(input);
      reply({ ready: true });
    } else {
      reply({ id: input.id, ...(await serve(session, input)) });
    }
  }
  process.exit(0);
} catch {
  process.stderr.write('Code map gateway unavailable\n');
  process.exit(1);
}
