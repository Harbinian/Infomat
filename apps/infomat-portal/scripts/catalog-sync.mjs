// Regenerate the compatibility artifact or verify the live digest. No deployments.
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { validateManifest, legacyCatalog, publishedAction } from '../catalog.mjs';
import { auditCatalog, gatewayArgs, revision } from './catalog-check.mjs';
import { isDeepStrictEqual } from 'node:util';
const { args, gatewayDomain } = gatewayArgs(process.argv.slice(2));
if (gatewayDomain !== undefined && (args[0] !== '--live' || args.length > 2 || args[1]?.startsWith('--')))
  throw Error('Use --live [LOOPBACK_URL] --gateway-domain DOMAIN');
const catalog = new URL('../portal-catalog.json', import.meta.url);
const projection = new URL('../services.json', import.meta.url);
const index = new URL('../ACTIONS.md', import.meta.url);
const doc = validateManifest(JSON.parse(await readFile(catalog, 'utf8')));
const rows = legacyCatalog(doc);
const digest = revision(doc);
const actions = [
  '# 工作门户业务动作索引',
  '',
  '由 [portal-catalog.json](portal-catalog.json) 生成。目录修改后从仓库根执行 `npm run sync:catalog`。可见范围仅指门户展示，办理权限由目标应用核验。静态快照沿用门户地址。',
  '',
  '| 层级 | 应用 | 端口 | 业务动作 | 关键词 | 当前路径 | 升级并核验后的路径 | 可见范围 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
];
for (const t of [...doc.tiers].sort((a, b) => a.order - b.order)) {
  for (const entry of doc.entries.filter((e) => e.tier === t.id)) {
    for (const candidate of entry.actions) {
      const a = publishedAction(candidate);
      const cells = [
        t.label,
        entry.name,
        String(entry.port),
        a.label,
        a.keywords.join('、'),
        '`' + a.route + '`',
        candidate.compatibility ? '`' + candidate.route + '`' : '—',
        t.default_visible ? '全部' : t.visible_roles.join('、'),
      ];
      actions.push(
        '| ' + cells.map((c) => c.replaceAll('|', '\\|').replace(/[\r\n]/g, ' ')).join(' | ') + ' |'
      );
    }
  }
}
const table = actions.join('\n') + '\n';
async function update(target, content) {
  const tmp = new URL('projection.' + randomUUID() + '.tmp', projection);
  await writeFile(tmp, content, { flag: 'wx' });
  try {
    await rename(tmp, target);
  } catch (e) {
    await unlink(tmp);
    throw e;
  }
}
if (args.includes('--write')) {
  await update(projection, JSON.stringify(rows, null, 2) + '\n');
  await update(index, table);
}
if ((await readFile(index, 'utf8')).replaceAll('\r\n', '\n') !== table)
  throw Error('Stale ACTIONS.md. Run npm run sync:catalog');
if (!isDeepStrictEqual(JSON.parse(await readFile(projection, 'utf8')), rows))
  throw Error('Stale services.json. Run npm run sync:catalog');
const flag = args.indexOf('--live');
if (flag >= 0) {
  const result = await auditCatalog(doc, new URL(args[flag + 1] || 'http://127.0.0.1:8080'), gatewayDomain);
  console.log(JSON.stringify(result));
  if (!result.matches) process.exitCode = 1;
}
console.log('Catalog', rows.length, digest);
