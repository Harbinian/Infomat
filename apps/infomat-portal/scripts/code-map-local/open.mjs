// This file runs from a Windows user-only installation, not from the source tree.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { issueAssertion } from './runtime/shared-kernel.mjs';

const root = import.meta.dirname;
const docker = 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe';
const context = ['--context', 'desktop-linux'];
const origin = 'https://code-map.engineering.invalid';
const run = (file, args) =>
  execFileSync(file, args, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: 15000,
  }).trim();
const call = (...args) => run(docker, [...context, ...args]);
const digest = (s) => createHash('sha256').update(s).digest('hex');
const load = (file) => JSON.parse(readFileSync(join(root, file), 'utf8'));

function authorize() {
  const policy = load('runtime/policy.json');
  const sid = run('C:\\Windows\\System32\\whoami.exe', ['/user', '/fo', 'csv', '/nh']).match(
    /"(S-1-5-[0-9-]+)"$/
  )?.[1];
  if (!sid || sid !== policy.sid) throw Error('Access denied');
  if (!/^[0-9a-f]{64}$/.test(policy.source) || !/^sha256:[0-9a-f]{64}$/.test(policy.image))
    throw Error('Invalid policy');
  const inspect = (format) => call('container', 'inspect', '--format', format, policy.source);
  const current = inspect(
    '{{.Name}} {{.State.Status}} {{.Image}} {{len .Mounts}} {{range .Mounts}}{{.Type}} {{.Destination}} {{.RW}}{{end}}'
  );
  if (current !== '/infomat-code-map-18080 exited ' + policy.image + ' 1 bind /data false')
    throw Error('Source changed');
  const source = inspect('{{range .Mounts}}{{.Source}}{{end}}');
  if (digest(source) !== policy.mountHash) throw Error('Unexpected data mount');
  run('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-File',
    join(root, 'check-access.ps1'),
    '-DataDirectory',
    source,
  ]);
  if (call('ps', '--filter', 'publish=18080', '--format', '{{.ID}}')) throw Error('Public port present');
  return policy;
}

async function connect(policy) {
  const id = 'infomat-map-session-' + randomUUID();
  const keys = generateKeyPairSync('ed25519');
  const args = [
    ...context,
    'run',
    '--rm',
    '--interactive',
    '--init',
    '--pull',
    'never',
    '--name',
    id,
    '--network',
    'none',
    '--log-driver',
    'none',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--user',
    '1000:1000',
    '--volumes-from',
    policy.source + ':ro',
    '--mount',
    'type=bind,source=' + join(root, 'runtime') + ',target=/opt/portal,readonly',
    '--tmpfs',
    '/run/infomat:rw,nosuid,nodev,noexec,size=1m,mode=0700,uid=1000,gid=1000',
    '--entrypoint',
    'node',
    policy.image,
    '/opt/portal/gateway.mjs',
  ];
  const child = spawn(docker, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  // Application audit events are emitted on stderr. Never expose request bodies or tokens.
  child.stderr.resume();
  const pending = new Map();
  let closed = false;
  const exited = new Promise((resolve) => {
    child.once('close', resolve);
    child.once('error', () => resolve(1));
  });
  const stop = () => {
    for (const request of pending.values()) request.reject(Error('Session closed'));
    pending.clear();
    if (!closed) {
      closed = true;
      child.stdin.end();
    }
  };
  child.stdin.on('error', stop);
  child.on('close', stop);
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', (line) => {
    try {
      const response = JSON.parse(line);
      const key = response.ready ? 'start' : response.id;
      const request = pending.get(key);
      if (!request) return stop();
      pending.delete(key);
      request.resolve(response);
    } catch {
      stop();
    }
  });
  function exchange(key, record) {
    if (closed) throw Error('Session closed');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(stop, 45000);
      pending.set(key, {
        resolve(row) {
          clearTimeout(timer);
          resolve(row);
        },
        reject(err) {
          clearTimeout(timer);
          reject(err);
        },
      });
      child.stdin.write(JSON.stringify(record) + '\n');
    });
  }
  async function close() {
    stop();
    let timer;
    try {
      const done = await Promise.race([
        exited,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), 8000);
        }),
      ]);
      if (done === null) call('container', 'stop', '--timeout', '5', id);
      if (done !== 0) throw Error('Unexpected session exit');
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    await exchange('start', { key: keys.publicKey.export({ format: 'jwk' }) });
    const flags = call(
      'container',
      'inspect',
      '--format',
      '{{.Image}} {{.HostConfig.NetworkMode}} {{.HostConfig.LogConfig.Type}} {{len .HostConfig.PortBindings}} {{.HostConfig.ReadonlyRootfs}} {{.Config.User}} {{range .Mounts}}{{if eq .Destination "/data"}}{{.RW}}{{end}}{{end}}',
      id
    );
    if (flags !== policy.image + ' none none 0 true 1000:1000 false') throw Error('Unexpected container');
  } catch (err) {
    await close();
    throw err;
  }
  return {
    id,
    close,
    exited,
    request(path, method = 'GET', identified = true) {
      const seq = randomUUID();
      const assertion = identified
        ? issueAssertion(
            { iss: 'infomat-local-windows', aud: 'infomat-portal', sub: policy.sid, roles: ['developer'] },
            keys.privateKey
          )
        : undefined;
      return exchange(seq, { id: seq, path, method, assertion });
    },
  };
}

// Edge on Windows can disconnect before Playwright finishes waiting on its process handle.
async function closeBrowser(browser) {
  if (!browser) return;
  let timer;
  try {
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), 6000);
    });
    if (await Promise.race([browser.close().then(() => true), timeout])) return;
    if (browser.isConnected()) throw Error('Edge did not disconnect');
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const verify = process.argv.length === 3 && process.argv[2] === '--verify';
  if (!verify && process.argv.length !== 2) throw Error('Invalid arguments');
  const policy = authorize();
  const require = createRequire(import.meta.url);
  const { chromium } = require(policy.playwright);
  const session = await connect(policy);
  let browser;
  let stopped;
  try {
    const anonymous = await session.request('/', 'GET', false);
    const write = await session.request('/', 'POST');
    if (anonymous.status !== 401 || write.status !== 403) throw Error('Permissions');
    const health = await session.request('/health');
    if (health.status !== 200 || JSON.parse(Buffer.from(health.body, 'base64')).status !== 'ok')
      throw Error('No snapshot');
    browser = await chromium.launch({
      channel: 'msedge',
      headless: verify,
      args: [
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--host-resolver-rules=MAP * ~NOTFOUND',
      ],
    });
    const ctx = await browser.newContext({
      viewport: { width: 1699, height: 828 },
      deviceScaleFactor: 1,
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    await ctx.routeWebSocket('**/*', (socket) => socket.close());
    const page = await ctx.newPage();
    ctx.on('page', (other) => {
      if (other !== page) void other.close();
    });
    const seen = new Map();
    let faults = 0;
    page.on('pageerror', () => faults++);
    await ctx.route('**/*', async (route) => {
      try {
        const request = route.request();
        const url = new URL(request.url());
        if (
          url.origin !== origin ||
          url.username ||
          url.password ||
          request.frame() !== page.mainFrame() ||
          request.method() !== 'GET'
        )
          return await route.abort();
        const { status, headers, body } = await session.request(url.pathname + url.search);
        seen.set(url.pathname, status);
        delete headers['content-length'];
        await route.fulfill({ status, headers, body: Buffer.from(body, 'base64') });
      } catch {
        faults++;
        await route.abort().catch(() => {});
      }
    });
    const paths = ['/', '/api/map', '/api/launch-facts'];
    const loaded = verify ? paths.map((path) => page.waitForResponse(origin + path, { timeout: 60000 })) : [];
    await Promise.all([page.goto(origin + '/', { timeout: 60000 }), ...loaded]);
    if (verify) {
      await page.waitForFunction(
        () => document.querySelector('#filelist')?.childElementCount > 0,
        undefined,
        {
          timeout: 60000,
        }
      );
      const layout = await page.evaluate(() => [
        innerWidth,
        innerHeight,
        devicePixelRatio,
        visualViewport.scale,
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ]);
      const checks = {
        browser: browser.version(),
        layout,
        anonymous: anonymous.status,
        write: write.status,
        health: health.status,
        read: paths.map((path) => seen.get(path)),
        faults,
      };
      console.log(JSON.stringify(checks));
      if (faults || checks.read.some((code) => code !== 200) || layout.join(',') !== '1699,828,1,1,0')
        throw Error('Browser check');
      await ctx.close();
    } else {
      if (!page.isClosed() && browser.isConnected()) {
        const reason = await Promise.race([
          once(page, 'close').then(() => 'page'),
          once(browser, 'disconnected').then(() => 'browser'),
          session.exited.then(() => 'viewer'),
        ]);
        if (reason === 'viewer') throw Error('Unexpected viewer exit');
      }
    }
  } finally {
    stopped = await Promise.allSettled([session.close(), closeBrowser(browser)]);
  }
  if (stopped.some((result) => result.status === 'rejected')) throw Error('Cleanup failed');
  if (call('ps', '-aq', '--filter', 'name=^/' + session.id + '$')) throw Error('Session not removed');
  if (verify) console.log('Session removed and Edge disconnected');
}
main()
  .catch(() => {
    console.error(
      '无法打开代码地图。请核对 Windows 登录身份、Docker Desktop、快照挂载和 Edge。未启用网络回退。'
    );
    process.exitCode = 1;
  })
  .finally(() => {
    setImmediate(() => process.exit(process.exitCode ?? 0)).unref();
  });
