import assert from 'node:assert/strict';
import { once } from 'node:events';
import { json } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright'
);
const local = createRequire(new URL('../../apps/structured-output-service/package.json', import.meta.url));
const { createProcessVersionFixture } = local('./scripts/process-version-fixtures');
const { createWorkbenchGraphFixture } = local('./scripts/workbench-graph-fixture');
const { migrateDocument } = local('./public/process-governance-migration');
const { app, processGovernanceValidationResult, createEmptyProcessGovernanceDocument } = createRequire(
  import.meta.url
)('../../apps/structured-output-service/server.js');
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
let browser, edge;
try {
  edge = await chromium.launchServer({ channel: 'msedge', headless: true, host: '127.0.0.1', port: 0 });
  browser = await chromium.connect(edge.wsEndpoint());
  const context = await browser.newContext({
    viewport: { width: 1699, height: 828 },
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
  });
  const errors = [];
  await context.route('**/*', (route) => {
    if (
      route
        .request()
        .url()
        .startsWith(origin + '/')
    )
      return route.continue();
    errors.push('non-local request');
    return route.abort();
  });
  const draft = createEmptyProcessGovernanceDocument();
  draft.process.process_name = '隔离流程回读';
  draft.process.purpose = '核对下载前后的草稿字段';
  for (let i = 0; i <= 9; i++) {
    const version = 'process-governance-v' + i;
    let input =
      i === 0 ? draft : i < 7 ? createProcessVersionFixture(version) : createWorkbenchGraphFixture(version);
    const source = structuredClone(input);
    const validate = (doc) =>
      assert.equal(processGovernanceValidationResult(doc).valid, true, doc.schema_version);
    validate(source);
    let expected = migrateDocument(structuredClone(source), {
      fileName: 'draft.json',
      preserveFixedActorRoles: true,
    })[0];
    validate(expected);
    assert.equal(expected.schema_version, 'process-governance-v9');
    if (i > 0) assert.equal(expected.migration.source_schema_version, version);
    for (let pass = 0; pass < 2; pass++) {
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(origin);
      assert.deepEqual(
        await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio, visualViewport.scale]),
        [1699, 828, 1, 1]
      );
      await page.locator('input[aria-label=导入文件]').setInputFiles({
        name: 'draft.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(input)),
      });
      await page.getByRole('button', { name: '放弃未下载内容并继续' }).click();
      await page.getByText(expected.process.process_name, { exact: true }).first().waitFor();
      if (pass === 1 || i === 0)
        await page.getByText('当前内容与导入文件一致', { exact: false }).first().waitFor();
      if (pass === 1 && i === 8) {
        await page
          .locator('input[aria-label=导入文件]')
          .setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{') });
        await page
          .getByText(/文件不是有效 JSON/)
          .first()
          .waitFor();
      }
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: /下载草稿/ }).click(),
      ]);
      const actual = await json(await download.createReadStream());
      validate(actual);
      // Check source facts independently of the migration implementation.
      for (const key of ['process_ref', 'process_name', 'owning_department', 'purpose', 'scope']) {
        assert.equal(actual.process[key], source.process[key]);
      }
      function facts(doc) {
        return {
          actors: doc.behaviors.map((b) => [b.behavior_ref, b.behavior_name, b.current_actor_role]),
          data: doc.data_objects.map((d) => [d.data_ref, d.data_name]),
          relations: doc.flow_relations,
        };
      }
      assert.deepEqual(facts(actual), facts(source));
      if (i > 0 && i < 7) {
        assert(
          actual.data_objects[0].behavior_links.some(
            (link) => link.operation === 'create' && link.behavior_ref === source.behaviors[0].behavior_ref
          )
        );
      }
      assert.deepEqual(
        { ...actual, export_meta: { ...actual.export_meta, exported_at: expected.export_meta.exported_at } },
        expected
      );
      assert.deepEqual(
        await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie]),
        [0, 0, '']
      );
      input = actual;
      expected = structuredClone(actual);
      await page.close();
    }
    console.log('PASS roundtrip', source.schema_version, expected.behaviors.length);
  }
  assert.deepEqual(errors, []);
  console.log('PASS Edge import, download, reopen and download', draft.schema_version);
} finally {
  await browser?.close();
  await edge?.kill();
  server.closeAllConnections();
  server.close();
}
