import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createRewardsServer } from './server.mjs';

const { values } = parseArgs({ options: { 'copy-demo-db': { type: 'string' } } });
const demoSource = values['copy-demo-db'];
if (demoSource && !isAbsolute(demoSource)) throw new Error('请指定演练库的绝对路径。');
const source = new URL('../infomat-portal/', import.meta.url);
const preview = await mkdtemp(join(tmpdir(), 'infomat-rewards-portal-'));
const database = join(preview, 'rewards-demo.sqlite');
if (demoSource) {
  const original = new DatabaseSync(demoSource, { readOnly: true });
  try {
    const hasSeed = original.prepare("SELECT 1 FROM movements WHERE person_id = 'demo-01' AND actor_id = 'demo-seed'").get();
    if (!hasSeed) throw new Error('复制来源须为已建立合成名单的奖励演练库。');
    await backup(original, database);
  } finally {
    original.close();
  }
}
const rewardPort = Number(process.env.PROJECT_REWARDS_DEMO_PORT || 8092);
const portalPort = Number(process.env.PROJECT_REWARDS_PORTAL_PREVIEW_PORT || 8192);
const rewards = createRewardsServer({ database });
await new Promise((resolve, reject) => rewards.once('error', reject).listen(rewardPort, '127.0.0.1', resolve));
try {
  await Promise.all([
    cp(fileURLToPath(new URL('public/', source)), join(preview, 'public'), { recursive: true }),
    ...['server.mjs', 'portal-session.mjs', 'lan-entry.mjs', 'directory-client.mjs', 'account-client.mjs', 'catalog.mjs', 'registry.mjs','ingress.mjs','private-transport.mjs','app-assets.mjs','map-links.mjs','shared-kernel.mjs','webpage-status.mjs'].map(file =>
      cp(fileURLToPath(new URL(file, source)), join(preview, file)))
  ]);
  const manifest = JSON.parse(await readFile(new URL('portal-catalog.json', source), 'utf8'));
  const entries = manifest.entries;
  const pmoIndex = entries.findIndex(item => item.legacy_id === 'pmo');
  const rewardEntry = {
    id: 'project-rewards-demo', name: '里程碑奖励（演练）', label: '信息化一期',
    category: 'collaboration', description: '查看五个里程碑、考核及结算演练和个人奖励。',
    port: rewards.address().port, path: '/', access: 'loopback',
    icon: 'gantt', color: 'blue', tags: ['项目', '里程碑', '奖励', 'PMO'], pageMarker: '<title>里程碑奖励'
  };
  const {label: _label, description: _description, tags: _tags, ...display} = rewardEntry;
  entries.splice(pmoIndex + 1, 0, {...display, legacy_id:rewardEntry.id,tier:'special_work',
    summary:rewardEntry.description,base_url:'http://localhost:'+rewardEntry.port,
    boundary:{owns:['合成数据演练'],not_owns:['正式结算']},
    actions:[{label:rewardEntry.name,route:'/',keywords:rewardEntry.tags}]});
  await writeFile(join(preview, 'portal-catalog.json'), JSON.stringify(manifest));
  const { createPortalServer, createStatusReader } = await import(pathToFileURL(join(preview, 'server.mjs')).href);
  const portal = createPortalServer({ directoryOnly: true, statusReader: createStatusReader({ items: [rewardEntry] }) });
  await new Promise((resolve, reject) => portal.once('error', reject).listen(portalPort, '127.0.0.1', resolve));
  console.log(`门户演练 http://127.0.0.1:${portal.address().port}/#collaboration`);
  console.log(`奖励演练 http://127.0.0.1:${rewards.address().port}/`);
  console.log(`演练库 ${database}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { portal.close(); rewards.close(); });
} catch (error) {
  rewards.close();
  throw error;
}
