// Compile the real application entry points in fresh local directories. No runtime data or .env.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const parent = resolve('artifacts/quality');
mkdirSync(parent, { recursive: true });
const target = mkdtempSync(join(parent, 'build-'));
for (const name of ['apps/mdm-platform/frontend', 'pmo/gantt-react']) {
  const root = resolve(name);
  const resolver = createRequire(join(root, 'package.json'));
  const { build } = await import(pathToFileURL(resolver.resolve('vite')).href);
  const outDir = join(target, name);
  await build({
    root,
    envFile: false,
    envDir: false,
    logLevel: 'error',
    build: { outDir, emptyOutDir: false, copyPublicDir: false },
  });
  const entry = join(outDir, 'index.html');
  if (!existsSync(entry) || !statSync(entry).size) throw Error('Missing output: ' + name);
  console.log('Compiled', name);
}
