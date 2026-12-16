// Run as an isolated Node process. Only public static GETs can leave this test.
// Never dump response bodies, console text, headers, screenshots, or query strings.
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createPortalServer } from '../server.mjs';
import catalog from '../portal-catalog.json' with { type: 'json' };
import { visibleCatalog } from '../catalog.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const servers = [];
const visible = new Set(visibleCatalog(catalog).entries.map((entry) => entry.legacy_id));
const entries = catalog.entries.filter((e) => e.port !== 3130 && visible.has(e.legacy_id));
const nativeRequest = http.request;
const ip = '192.168.222.222';
const profile = { subject: 'person:1:1:1', name: '测试' };
const secret = randomBytes(32).toString('hex');
const handle = randomBytes(32).toString('hex');
const problems = new Set();
let browser;
async function listen(server) {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

const ports = new Set([3001, 5173, 9998, 3088, 3090, 9997, 9992, 9999]);
const asset =
  /^\/(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9._-]*\.(?:m?js|css|png|svg|ico|woff2?)$/;
function publicFile(port, path) {
  if (!ports.has(port) || /\/(?:api|ops|project-rewards|documents?|uploads?|exports?)\//i.test(path))
    return false;
  if (
    port === 5173 &&
    (path === '/@react-refresh' ||
      /^\/(?:src\/(?:[\w-]+\/)*[\w.-]+\.jsx|node_modules\/\.vite\/deps\/[\w.-]+\.js)$/.test(path))
  )
    return true;
  if (asset.test(path)) return true;
  return (
    entries.some((e) => e.port === port && path === e.path) ||
    (port === 9997 && ['/atlas', '/_view/', '/_view/atlas'].includes(path))
  );
}

function appBase(entry) {
  if (entry.access === 'portal') return '/workspace';
  const id = entry.legacy_id === 'material-readiness' ? 'orders' : entry.legacy_id;
  return '/workspace/apps/' + id;
}

function fixture(path) {
  if (path.endsWith('/snapshot.json'))
    return {
      batchId: 'sample',
      snapshotDate: '2026-01-01',
      datasets: [
        {
          id: 'fixture',
          label: '示例',
          object: 'sample',
          kind: 'technical',
          source: 'u8',
          anchors: [],
          fields: [],
          notes: [],
          rows: 0,
        },
      ],
    };
  if (path.endsWith('/api/session'))
    return { users: [], currentUser: null, csrfToken: '', mode: 'local-isolated', archiveMode: 'disabled' };
  if (path.endsWith('/api/fields'))
    return {
      responsibilityOnly: true,
      fields: [],
      collection: { tasks: {}, batches: [] },
      positionCatalog: { options: [] },
    };
  if (path.endsWith('/tasks.json') || path.endsWith('/roster.json')) return [];
  return { ok: true, batches: [], items: [], rows: [], fields: [], controlled: [], errors: [], total: 0 };
}

try {
  // The reference report and the atlas frame embed business data in HTML.
  // Substitute those documents before a connection to a real upstream can be made.
  const substitutes = await listen(
    http.createServer((req, res) => {
      if (req.url === '/blocked') return res.writeHead(451).end();
      if (req.url === '/functions.css')
        return res.writeHead(200, { 'Content-Type': 'text/css' }).end('main{display:block}');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (req.url === '/functions')
        return res.end(
          '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>部门职能</title>' +
            '<link rel="stylesheet" href="functions.css"><main id="top">部门职能<a href="#top">回到顶部</a></main>' +
            '<script type="application/json" id="reference-data">[]</script></html>'
        );
      res.end(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
          '<script src="/view-bridge.js"></script><link rel="stylesheet" href="/workspace.css">' +
          '<link rel="stylesheet" href="/atlas-ui.css"></head><body data-map-view="atlas">' +
          '<main id="atlas-main">合成视图</main></body></html>'
      );
    })
  );
  // Guard the in-process ingress independently of the browser. Reconstruct each
  // approved outbound request from its path only, dropping all incoming headers.
  http.request = (opts, receive) => {
    const port = Number(opts.port);
    const path = String(opts.path).split('?')[0];
    const sensitive = Object.keys(opts.headers || {}).some((key) =>
      /cookie|authorization|identity|session|credential|csrf|token/i.test(key)
    );
    if (opts.hostname !== '127.0.0.1' || opts.method !== 'GET' || sensitive || !publicFile(port, path)) {
      problems.add(sensitive ? 'upstream-credentials' : 'unapproved-upstream-' + port);
      return nativeRequest({ hostname: '127.0.0.1', port: substitutes, path: '/blocked' }, receive);
    }
    if (port === 9999 || (port === 9997 && path.startsWith('/_view/'))) {
      const target = port === 9997 ? '/atlas' : path === '/functions.css' ? path : '/functions';
      return nativeRequest({ hostname: '127.0.0.1', port: substitutes, path: target }, receive);
    }
    return nativeRequest({ hostname: '127.0.0.1', port, path, method: 'GET', agent: false }, receive);
  };
  const portal = createPortalServer({
    probeHost: '127.0.0.1',
    lanHosts: [ip],
    accounts: {
      async login({ password }) {
        assert(password === secret);
        return { ...profile, cookie: handle };
      },
      async current(value) {
        assert(value === handle);
        return profile;
      },
      async logout() {},
    },
    statusReader: async () => ({ scope: 'webpage', services: [] }),
  });
  const port = await listen(portal);
  const origin = 'http://' + ip + ':' + port;
  const proxy = await listen(
    http.createServer((req, res) => {
      const url = new URL(req.url, 'http://' + req.headers.host);
      const auth = /^\/workspace\/api\/session\/(?:login|logout)$/.test(url.pathname);
      if (url.origin !== origin || (req.method !== 'GET' && !(auth && req.method === 'POST')))
        return res.writeHead(403).end();
      const forward = nativeRequest(
        {
          hostname: '127.0.0.1',
          port,
          method: req.method,
          path: url.pathname + url.search,
          headers: { ...req.headers, host: url.host },
        },
        (reply) => {
          res.writeHead(reply.statusCode, reply.headers);
          reply.pipe(res);
        }
      );
      forward.on('error', () => res.destroy());
      req.pipe(forward);
    })
  );
  browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    proxy: { server: 'http://127.0.0.1:' + proxy, bypass: '<-loopback>' },
  });
  const context = await browser.newContext({
    viewport: { width: 1699, height: 828 },
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
  });
  context.setDefaultTimeout(10000);
  const reports = new Map();
  const home = await context.newPage();
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const page = request.frame().page();
    const report = reports.get(page);
    const path = url.pathname;
    if (url.origin !== origin) {
      problems.add((report?.id || 'portal') + ':outside-origin');
      return route.abort();
    }
    if (page === home) {
      if (
        (request.method() === 'GET' && !path.startsWith('/workspace/apps/')) ||
        (request.method() === 'POST' && /^\/workspace\/api\/session\/(?:login|logout)$/.test(path))
      )
        return route.continue();
    } else if (report && request.method() === 'GET') {
      if (path === '/favicon.ico') return route.fulfill({ status: 204 });
      if (report.id === 'reference-data' && path === '/workspace/api/catalog') return route.continue();
      if (!path.startsWith(report.base + '/')) {
        problems.add(report.id + ':escaped-' + request.resourceType());
        return route.abort();
      }
      if (['fetch', 'xhr'].includes(request.resourceType()) || path.endsWith('.json')) {
        report.mocked++;
        return route.fulfill({ json: fixture(path) });
      }
      if (
        ['document', 'script', 'stylesheet', 'font', 'image'].includes(request.resourceType()) ||
        (request.resourceType() === 'other' && /\/favicon\.(?:ico|svg|png)$/.test(path))
      )
        return route.continue();
    }
    problems.add((report?.id || 'portal') + ':blocked-' + request.resourceType());
    await route.abort();
  });
  await home.goto(origin + '/');
  await home.locator('#account').fill('100001');
  await home.locator('#password').fill(secret);
  await home.locator('#submit').click();
  await home.locator('#logout').waitFor();
  await home.locator('[data-service="orders"]').waitFor();
  assert.equal(await home.locator('article[data-service]').count(), entries.length + 1);
  assert.equal(await home.locator('[data-service="mdm"]').count(), 0);
  assert.deepEqual(
    await home.evaluate(() => [innerWidth, innerHeight, devicePixelRatio, visualViewport.scale]),
    [1699, 828, 1, 1]
  );
  const menu = await home.evaluate(() => fetch('/workspace/api/catalog').then((r) => r.json()));
  assert.equal(menu.entries.length, 11);
  assert.equal(
    menu.entries.find((e) => e.port === 3130).base_url,
    origin + '/workspace/organization-directory'
  );
  for (const toggle of await home.locator('details.tier:not([open]) > summary').all()) await toggle.click();
  for (const entry of entries) {
    const id = entry.legacy_id;
    const base = appBase(entry);
    const url = origin + base + entry.path;
    const report = { id, base, scripts: 0, styles: 0, mocked: 0, consoleErrors: 0, exceptions: 0 };
    const page = await context.newPage();
    reports.set(page, report);
    page.on('pageerror', () => report.exceptions++);
    page.on('console', (msg) => {
      if (msg.type() === 'error') report.consoleErrors++;
    });
    page.on('response', (response) => {
      const kind = response.request().resourceType();
      const type = response.headers()['content-type'] || '';
      if (response.status() >= 400) problems.add(id + ':' + kind + '-' + response.status());
      if (kind === 'script') {
        report.scripts++;
        if (!/javascript/i.test(type)) problems.add(id + ':script-mime');
      }
      if (kind === 'stylesheet') {
        report.styles++;
        if (!/text\/css/i.test(type)) problems.add(id + ':style-mime');
      }
    });
    try {
      const href = await home.locator('[data-service="' + id + '"] h3 a').getAttribute('href');
      if (href !== url || menu.entries.find((e) => e.legacy_id === id)?.base_url !== origin + base)
        problems.add(id + ':menu-path');
      await home.locator('[data-service="' + id + '"] .card-tools button').click();
      const actions = await home
        .locator('dialog[open] .action-links')
        .first()
        .locator('a')
        .evaluateAll((nodes) => nodes.map((node) => node.href));
      report.actions = actions.length;
      if (
        actions.length !== entry.actions.length ||
        entry.actions.some(
          (action, index) => actions[index] !== origin + base + (action.compatibility?.route ?? action.route)
        )
      )
        problems.add(id + ':action-path');
      await home.keyboard.press('Escape');
      const response = await page.goto(url, { waitUntil: 'load', timeout: 15000 });
      if (!response.ok() || !(await response.text()).includes(entry.pageMarker))
        problems.add(id + ':page-marker');
      await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
      const check = await page.evaluate(
        ({ base, origin }) => {
          const links = [
            ...document.querySelectorAll('a[href],form[action],link[href],script[src],iframe[src],img[src]'),
          ];
          const escaped = links.filter((node) => {
            const value = node.href || node.src || node.action;
            if (typeof value !== 'string' || !/^https?:/.test(value)) return false;
            const target = new URL(value);
            return target.origin !== origin || !target.pathname.startsWith('/workspace/');
          });
          return {
            rendered: !!document.body?.innerText.trim(),
            mounted: location.origin === origin && location.pathname.startsWith(base + '/'),
            blankStyles: [...document.querySelectorAll('link[rel=stylesheet]')].filter((n) => !n.sheet)
              .length,
            inlineStyles: [...document.querySelectorAll('style')].filter((n) => n.sheet?.cssRules.length)
              .length,
            frames: document.querySelectorAll('iframe[src]').length,
            links: links.length,
            escaped: escaped.length,
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        },
        { base, origin }
      );
      Object.assign(report, check);
      if (!check.mounted || !check.rendered || check.escaped || check.blankStyles || check.overflow > 0)
        problems.add(id + ':layout-links');
      if ((id !== 'functions' && !report.scripts) || !(report.styles || check.inlineStyles))
        problems.add(id + ':assets');
      if (id === 'data-map') {
        const frame = page.frames().find((frame) => frame.parentFrame() === page.mainFrame());
        report.bridge = Boolean(
          frame && (await frame.evaluate(() => typeof globalThis.mapFrameAddress?.push === 'function'))
        );
        if (
          !check.frames ||
          !report.bridge ||
          !frame.url().startsWith(origin + base + '/') ||
          !(await page.locator('iframe[src]').first().getAttribute('src')).startsWith(base + '/_view/')
        )
          problems.add(id + ':atlas-frame');
      }
      if (report.consoleErrors || report.exceptions) problems.add(id + ':console');
    } catch (error) {
      problems.add(id + ':' + error.name);
    } finally {
      await page.close();
      console.log('LAN_STATIC', JSON.stringify(report));
    }
  }
  await home.locator('#logout').click();
  await home.locator('#account').waitFor();
  await context.close();
  console.log(
    'LAN_STATIC_RESULT',
    JSON.stringify({
      entries: reports.size,
      substituted: ['functions', 'atlas-frame', 'data-requests'],
      problems: [...problems],
    })
  );
  assert.equal(problems.size, 0);
} finally {
  http.request = nativeRequest;
  await browser?.close();
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
}
