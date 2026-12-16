// Exercise optional static bundles and the real visibility check without a business backend.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createPortalServer } from '../apps/infomat-portal/server.mjs';

const file = (name) => new URL('../' + name, import.meta.url);
const text = (name) => readFileSync(file(name), 'utf8').replaceAll('\r\n', '\n');
const foundation = 'packages/foundation/';
const control = 'apps/infomat-portal/public/changes/';
const platform = 'apps/data-platform/';
const declared = new Set(
  [...text(foundation + 'tokens.css').matchAll(/(--ui-[\w-]+)\s*:/g)].map((match) => match[1])
);

function verifyTokens(name) {
  const css = text(name).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /--ui-[\w-]+\s*:/, 'Private token override in ' + name);
  const uses = [...css.matchAll(/var\(\s*(--ui-[\w-]+)/g)];
  assert.ok(uses.length, 'Missing shared tokens in ' + name);
  for (const [, key] of uses) assert.ok(declared.has(key), name + ' references undefined token ' + key);
}
test('shared properties exist and are not redefined by workbenches', () => {
  for (const name of [
    foundation + 'components.css',
    'apps/infomat-portal/public/workspace-ui.css',
    control + 'styles.css',
    platform + 'public/styles.css',
  ]) {
    if (existsSync(file(name))) verifyTokens(name);
  }
});
test('approval views require a separate visibility grant even on a direct link', async (t) => {
  let allowed = false;
  const server = createPortalServer({
    directoryOnly: true,
    changes: { visible: async () => allowed },
    statusReader: async () => ({ scope: 'webpage', services: [] }),
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  async function get(route, status, method = 'GET') {
    const response = await fetch(base + route, {
      method,
      signal: AbortSignal.timeout(3500),
      redirect: 'error',
    });
    assert.equal(response.status, status, method + ' ' + route);
    return response;
  }
  const checkHidden = async () => {
    assert.doesNotMatch(await (await get('/', 200)).text(), /href="\/changes\/"/);
    for (const path of ['/changes/', '/changes/app.js', '/changes/styles.css']) {
      await get(path, 404);
      await get(path, 404, 'HEAD');
    }
  };
  await checkHidden();
  if (!existsSync(file(control)) && !existsSync(file('apps/infomat-portal/changes/api.mjs'))) return;
  allowed = true;
  assert.match(await (await get('/', 200)).text(), /href="\/changes\/"/);
  for (const [path, type, source] of [
    ['/changes/', 'text/html', control + 'index.html'],
    ['/changes/app.js', 'text/javascript', control + 'app.js'],
    ['/changes/styles.css', 'text/css', control + 'styles.css'],
    ['/foundation/ui.js', 'text/javascript', foundation + 'ui.js'],
    ['/foundation/tokens.css', 'text/css', foundation + 'tokens.css'],
    ['/foundation/components.css', 'text/css', foundation + 'components.css'],
  ]) {
    const resource = await get(path, 200);
    assert.equal(resource.headers.get('content-type').split(';')[0], type);
    assert.equal((await resource.text()).replaceAll('\r\n', '\n'), text(source));
  }
  allowed = false;
  await checkHidden();
});
test(
  'isolated catalog workbench serves only its public assets',
  { skip: !existsSync(file(platform + 'public/')) },
  () => {
    const env = Object.fromEntries(
      ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']
        .filter((k) => process.env[k])
        .map((k) => [k, process.env[k]])
    );
    execFileSync(process.execPath, [fileURLToPath(file(platform + 'verify-workbench.mjs')), '--static'], {
      env,
      windowsHide: true,
      timeout: 15000,
      stdio: 'inherit',
    });
  }
);
