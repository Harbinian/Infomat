import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { readFileSync } from 'node:fs';
import { desktop } from './isolated-desktop.mjs';

function docker(args, input) {
  return execFileSync('docker', args, {
    input,
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
  });
}
async function isolated(image, test, hardened = false) {
  const label = 'infomat.isolated=' + randomUUID();
  const id = docker([
    'run',
    '--pull',
    'never',
    '--detach',
    '--rm',
    '--label',
    label,
    '--network',
    'none',
    '--read-only',
    '--security-opt',
    'no-new-privileges',
    '--cap-drop',
    'ALL',
    '--tmpfs',
    '/data:rw,nosuid,nodev,noexec,size=8m,mode=1777',
    ...(hardened
      ? [
          '--tmpfs',
          '/run/infomat:rw,nosuid,nodev,noexec,size=1m,uid=1000,mode=0700',
          '--entrypoint',
          'node',
          image,
          '-e',
          'setInterval(()=>{},30000)',
        ]
      : [image]),
  ])
    .toString()
    .trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  try {
    const inspected = docker([
      'inspect',
      '--format',
      '{{.Image}} {{.HostConfig.NetworkMode}} {{len .HostConfig.PortBindings}}',
      id,
    ])
      .toString()
      .trim();
    assert.match(inspected, / none 0$/);
    console.log(image, inspected);
    await test(
      (source, args = ['--input-type=module', '-']) => docker(['exec', '-i', id, 'node', ...args], source),
      hardened
    );
  } finally {
    const owned = docker(['ps', '-aq', '--no-trunc', '--filter', 'label=' + label])
      .toString()
      .trim();
    if (owned === id) docker(['rm', '-f', id]);
  }
}

async function functions(run) {
  const html = run(`
import assert from 'node:assert/strict';
const base='http://127.0.0.1:8080';
let content;
for(const path of ['/','/department-functions.html','/index.html']){
const res=await fetch(base+path);assert.equal(res.status,200);
const body=await res.text();content??=body;assert.equal(body===content,true);
}
process.stdout.write(content);`);
  const origin = 'http://departments.invalid';
  await desktop('functions', async (page, capture, issues) => {
    let saved;
    await page.route('**/*', (route) => {
      const req = route.request();
      if (req.method() === 'GET' && req.url() === origin + '/')
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
      if (saved && req.method() === 'GET' && req.url() === origin + '/download.html')
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: saved });
      issues.push('unexpected request');
      return route.abort();
    });
    await page.goto(origin);
    const data = await page.locator('#reference-data').evaluate((el) => JSON.parse(el.textContent));
    const nav = page.locator('#departments [data-department]');
    assert.equal(await nav.count(), data.departments.length);
    assert(data.departments.length > 1);
    async function download(id) {
      const [file] = await Promise.all([page.waitForEvent('download'), page.click('#' + id)]);
      return (await buffer(await file.createReadStream())).toString('utf8').replace(/^\uFEFF/, '');
    }
    async function check(items) {
      const result = JSON.parse(await download('export-button'));
      assert.equal(result.status, 'proposed');
      assert.equal(result.reviewStatus, 'source_reviewed_not_business_confirmed');
      assert.equal(result.source.sha256, data.source.sha256);
      assert.deepEqual(result.functions, items);
    }
    let count = 0;
    for (const [i, d] of data.departments.entries()) {
      await nav.nth(i).click();
      assert.equal(await nav.nth(i).getAttribute('aria-pressed'), 'true');
      await check(d.functions);
      count += d.functions.length;
    }
    await page.click('[data-view=table]');
    const rows = page.locator('#table-view tbody tr');
    assert.equal(await rows.count(), data.departments.at(-1).functions.length);
    await page.reload();
    await rows.first().waitFor();
    await rows.first().locator('[data-table-function]').first().click();
    await page.locator('#map-view').waitFor();
    await page.click('#focus-graph');
    await page.locator('#sankey-chart canvas, #sankey-chart svg').first().waitFor();
    await capture('map');
    await page.click('#overview-graph');
    const keyword = data.departments[0].functions[0].title;
    await page.fill('#search', keyword);
    await page.click('[data-view=table]');
    const result = JSON.parse(await download('export-button'));
    assert(result.functions.some((f) => f.id === data.departments[0].functions[0].id));
    assert.equal(await rows.count(), result.functions.length);
    await capture('table');
    await page.fill('#search', 'unmatched-' + randomUUID());
    assert(await page.isDisabled('#export-button'));
    assert.equal(await rows.count(), 0);
    await page.click('#table-view [data-clear]');
    await page.click('#source-button');
    await page.locator('#source-dialog').waitFor();
    assert.equal((await download('download-source')) === data.source.markdown, true);
    await page.click('#close-dialog');
    assert.equal((await download('download-review')) === data.review.reportMarkdown, true);
    saved = await download('download-page');
    assert(saved.includes('id="reference-data"'));
    await page.goto(origin + '/download.html');
    assert.equal(await nav.count(), data.departments.length);
    await nav.first().click();
    await check(data.departments[0].functions);
    console.log(
      'PASS departments',
      data.departments.length,
      'functions',
      count,
      'source, review, standalone page, filtered suggestions'
    );
  });
}

function codeMap(run, hardened) {
  const modules = [
    'ingress.mjs',
    'private-transport.mjs',
    'app-assets.mjs',
    'map-links.mjs',
    'lan-entry.mjs',
    'portal-session.mjs',
    'shared-kernel.mjs',
    'webpage-status.mjs',
    'scripts/prepare-code-map-socket.mjs',
  ].map((name) => [
    name,
    readFileSync(new URL('../../apps/infomat-portal/' + name, import.meta.url), 'utf8'),
  ]);
  modules.push([
    'verify-map-container.mjs',
    readFileSync(new URL('./verify-map-container.mjs', import.meta.url), 'utf8'),
  ]);
  run(
    `import {mkdirSync,writeFileSync} from 'node:fs';mkdirSync('/data/scripts');for(const [file,body] of ${JSON.stringify(modules)})writeFileSync('/data/'+file,body,{flag:'wx'});`
  );
  const result = run('', [
    '--input-type=module',
    '-e',
    `process.env.INFOMAT_MAP_FIXTURE='1';await import('file:///data/verify-map-container.mjs')`,
    '--',
    ...(hardened ? ['fixture', '--private'] : []),
  ]);
  const cases = JSON.parse(result);
  console.log(JSON.stringify(cases));
  const direct = cases.filter((c) => c.via === 'source');
  if (hardened) {
    assert.equal(direct.length, 4);
    assert(direct.every((c) => c.status === 'ECONNREFUSED'));
    console.log('PASS private socket, probe and gateway role matrix, no source TCP');
    return;
  }
  assert(direct.every((c) => [200, 401, 403].includes(c.status)));
  console.log('PASS gateway role matrix and write rejection');
  const denied = direct.every((c) => [401, 403].includes(c.status));
  console.log(denied ? 'SOURCE_ACCESS_DENIED' : 'BLOCKED source needs network isolation or authentication');
  if (!denied && process.argv.includes('--require-source-denial')) process.exitCode = 1;
}
if (!process.argv.includes('--code-map-only')) await isolated('infomat-dcmm/functions:20261125', functions);
await isolated('infomat-dcmm/code-map:20261125', codeMap);
await isolated('infomat-dcmm/code-map:20261125', codeMap, true);
