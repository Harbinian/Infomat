// Optional desktop pass of verify-handoffs.mjs. Edge sees HTTPS app origins.
// The test stands in for the TLS terminator and forwards only synthetic GETs to loopback.
import assert from 'node:assert/strict';
import { json } from 'node:stream/consumers';
import { get } from 'node:http';
import { once } from 'node:events';
import { generateKeyPairSync } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPortalServer } from '../../apps/infomat-portal/server.mjs';
import { createIngress } from '../../apps/infomat-portal/ingress.mjs';
import { legacyCatalog } from '../../apps/infomat-portal/catalog.mjs';

const domain = 'workspace.invalid';
const portal = 'https://portal.' + domain;
const roles = 'https://lineage-review.' + domain;
const atlas = 'https://data-map.' + domain;

async function forward(url, port) {
  assert.ok([atlas, roles, portal].includes(url.origin), url.origin);
  assert.ok(!url.username && !url.password);
  const req = get({
    hostname: '127.0.0.1',
    port,
    path: url.pathname + url.search,
    headers: { host: url.host },
  });
  req.setTimeout(6000, () => req.destroy(Error('Loopback timeout')));
  const [response] = await once(req, 'response');
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  const headers = { ...response.headers };
  for (const key of ['connection', 'keep-alive', 'transfer-encoding']) delete headers[key];
  return { status: response.statusCode, headers, body: Buffer.concat(chunks) };
}

export async function verifyFieldNavigation({ map, web, id, root, table, column }) {
  assert.equal(process.env.MAP_SYNTHETIC_TEST, '1');
  const target = new URL('../../apps/infomat-portal/portal-catalog.json', import.meta.url);
  const doc = JSON.parse(await readFile(target, 'utf8'));
  for (const entry of doc.entries) {
    if (entry.legacy_id === 'data-map') entry.port = map.port;
    else if (entry.legacy_id === 'lineage-review') entry.port = web.port;
    else continue;
    entry.base_url = 'http://localhost:' + entry.port;
    entry.actions.reverse();
  }
  const catalogFile = join(root, 'portal.json');
  await writeFile(catalogFile, JSON.stringify(doc), { flag: 'wx' });
  const identity = { issuer: 'fixture', key: generateKeyPairSync('ed25519').publicKey };
  const gateway = createIngress({ domain, identity, host: '127.0.0.1', items: legacyCatalog(doc) });
  const server = createPortalServer({
    directoryOnly: true,
    catalogFile,
    gateway,
    identity,
    statusReader: async () => {
      throw Error('Unexpected status probe');
    },
  });
  const { chromium } = await import(
    process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright'
  );
  let edge, browser;
  const issues = [];
  const trace = atlas + '/trace?field=' + id;
  const matrix = roles + '/matrix?field=' + id;
  const snapshot =
    portal + '/reference-data/?' + new URLSearchParams({ field: column, object: table, fieldId: id });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    for (const [from, to] of [
      [atlas + '/matrix?field=' + id, matrix],
      [roles + '/trace?field=' + id, trace],
    ]) {
      const res = await forward(new URL(from), port);
      assert.equal(res.status, 302);
      assert.equal(res.headers.location, to);
    }
    edge = await chromium.launchServer({
      host: '127.0.0.1',
      port: 0,
      channel: 'msedge',
      headless: true,
      args: ['--disable-background-networking', '--disable-component-update'],
    });
    browser = await chromium.connect(edge.wsEndpoint());
    const ctx = await browser.newContext({
      viewport: { width: 1699, height: 828 },
      deviceScaleFactor: 1,
      serviceWorkers: 'block',
    });
    ctx.setDefaultTimeout(7500);
    await ctx.route('**/*', async (route) => {
      const req = route.request();
      try {
        assert.equal(req.method(), 'GET');
        const url = new URL(req.url());
        const reply = await forward(url, port);
        if (reply.status >= 400) issues.push([url.hostname, url.pathname, reply.status]);
        await route.fulfill(reply);
      } catch (e) {
        issues.push(e.message);
        await route.abort().catch(() => {});
      }
    });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => issues.push(e.message));
    async function follow(selector, expected) {
      const link = page.locator(selector);
      await link.waitFor({ state: 'attached' });
      const href = await link.evaluate((a) => a.href);
      assert.equal(href, expected);
      await page.goto(href);
    }
    async function checkDownload(path) {
      const url = new URL(path, page.url());
      const expected = await forward(url, port);
      assert.equal(expected.status, 200);
      const view = url.origin === atlas ? page.frameLocator('iframe:visible') : page;
      const [file] = await Promise.all([
        page.waitForEvent('download'),
        view.locator('a[href="' + path + '"]:visible').click({ timeout: 4000 }),
      ]);
      assert.match(file.suggestedFilename(), /\.json$/);
      const actual = await json(await file.createReadStream());
      const reference = JSON.parse(expected.body);
      delete actual.exportedAt;
      delete reference.exportedAt;
      assert.deepEqual(actual, reference);
      return actual;
    }
    await page.goto(matrix);
    assert.deepEqual(
      await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio, visualViewport.scale]),
      [1699, 828, 1, 1]
    );
    await page.waitForSelector('#field-trace[href*="FIELD-"]', { state: 'attached' });
    assert.equal(await page.getAttribute('#population-analysis', 'href'), snapshot);
    assert.equal(await page.getAttribute('#field-space', 'href'), atlas + '/architecture?field=' + id);
    const rolesFile = await checkDownload('/api/responsibilities/export');
    assert.equal(rolesFile.sourceCatalogs[0].history.length, 1);
    assert.match(JSON.stringify(rolesFile), /historical-role/);
    assert.doesNotMatch(JSON.stringify(rolesFile), /historical-rule|map-only/);
    await follow('#map-trace', trace);
    const lineageFile = await checkDownload('/api/lineage/export');
    assert.doesNotMatch(JSON.stringify(lineageFile), /historical-role/);
    console.log('PASS role history and lineage browser downloads vs gateway JSON');
    await page.waitForSelector('#population-analysis[href*="fieldId="]', { state: 'attached' });
    assert.equal(await page.getAttribute('a[href^="/matrix"]', 'href'), '/matrix?field=' + id);
    await follow('#population-analysis', snapshot);
    await page.waitForSelector('#related a');
    assert.equal(await page.locator('#object-control').inputValue(), 'u8-sales');
    assert.ok((await page.locator('#field-context').innerText()).includes(column));
    const links = await page.locator('#related a').evaluateAll((rows) => rows.map((a) => a.href).sort());
    assert.deepEqual(links, [trace, matrix].sort());
    await follow('#related a[href*="/matrix?"]', matrix);
    await page.waitForSelector('#field-trace[href*="FIELD-"]', { state: 'attached' });
    assert.equal(await page.getAttribute('#field-trace', 'href'), trace);
    assert.deepEqual(issues, []);
    const result = { browser: browser.version(), trace, matrix, snapshot, links, issues };
    await writeFile(join(root, 'desktop.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
    console.log('PASS Edge role, trace, snapshot, role and both gateway redirects', root);
  } catch (error) {
    console.error('Desktop errors', issues.slice(0, 6));
    throw error;
  } finally {
    await browser?.close();
    await edge?.kill();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
