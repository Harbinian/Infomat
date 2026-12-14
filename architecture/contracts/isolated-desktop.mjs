import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export async function desktop(name, test) {
  const { chromium } = await import(
    process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright'
  );
  const root = fileURLToPath(new URL('../../artifacts/infomat-portal/', import.meta.url));
  await mkdir(root, { recursive: true });
  const output = await mkdtemp(join(root, name + '-'));
  const edge = await chromium.launchServer({ channel: 'msedge', host: '127.0.0.1', port: 0, headless: true });
  let browser;
  try {
    browser = await chromium.connect(edge.wsEndpoint());
    const context = await browser.newContext({
      viewport: { width: 1699, height: 828 },
      deviceScaleFactor: 1,
      serviceWorkers: 'block',
    });
    const page = await context.newPage();
    const issues = [];
    page.setDefaultTimeout(6500);
    page.on('pageerror', (e) => issues.push(e.message));
    const capture = async (label) => {
      assert.deepEqual(
        await page.evaluate(() => [
          innerWidth,
          innerHeight,
          devicePixelRatio,
          visualViewport.scale,
          document.documentElement.scrollWidth - innerWidth,
        ]),
        [1699, 828, 1, 1, 0]
      );
      await page.screenshot({ path: join(output, label + '.png') });
    };
    await test(page, capture, issues);
    assert.deepEqual(issues, []);
    console.log('PASS', name, browser.version(), output);
  } finally {
    await browser?.close();
    await edge.kill();
  }
}
