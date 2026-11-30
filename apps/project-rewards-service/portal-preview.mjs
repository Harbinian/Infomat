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
    cp(fileURLToPath(new URL('server.mjs', source)), join(preview, 'server.mjs'))
  ]);
  const entries = JSON.parse(await readFile(new URL('services.json', source), 'utf8'));
  const pmoIndex = entries.findIndex(item => item.id === 'pmo');
  const rewardEntry = {
    id: 'project-rewards-demo', name: '里程碑奖励（演练）', label: '信息化一期',
    category: 'collaboration', description: '查看五个里程碑、考核及结算演练和个人奖励。',
    port: rewards.address().port, path: '/', access: 'loopback',
    icon: 'gantt', color: 'blue', tags: ['项目', '里程碑', '奖励', 'PMO'], pageMarker: '<title>里程碑奖励'
  };
  entries.splice(pmoIndex + 1, 0, rewardEntry);
  await writeFile(join(preview, 'services.json'), JSON.stringify(entries));
  const { createPortalServer, createStatusReader } = await import(pathToFileURL(join(preview, 'server.mjs')).href);
  const portal = createPortalServer({ statusReader: createStatusReader({ items: [rewardEntry] }) });
  await new Promise((resolve, reject) => portal.once('error', reject).listen(portalPort, '127.0.0.1', resolve));
  console.log(`门户演练 http://127.0.0.1:${portal.address().port}/#collaboration`);
  console.log(`奖励演练 http://127.0.0.1:${rewards.address().port}/`);
  console.log(`演练库 ${database}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { portal.close(); rewards.close(); });
} catch (error) {
  rewards.close();
  throw error;
}
