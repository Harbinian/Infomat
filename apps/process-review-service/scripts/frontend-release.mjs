import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { frontendAssets, frontendVersionPattern } from '../frontend-release.mjs';

const [action, rootArgument, version, sourceArgument] = process.argv.slice(2);
if (!['stage', 'activate'].includes(action) || !rootArgument || !frontendVersionPattern.test(version ?? '')) {
  console.error('用法：node scripts/frontend-release.mjs stage|activate <发布目录> <版本> [前端资源目录]');
  process.exit(1);
}

const root = path.resolve(rootArgument);
const releases = path.join(root, 'releases');
const prefix = `/_frontend/${version}/`;
const extensions = new Set(['.html', '.js', '.css', '.svg', '.png', '.ico', '.woff2']);

async function stage() {
  const source = await realpath(sourceArgument || fileURLToPath(new URL('../public/', import.meta.url)));
  const relative = path.relative(source, releases);
  if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))) {
    throw new Error('发布目录须与前端资源目录分开。');
  }
  await mkdir(releases, { recursive: true });
  const releaseDirectory = await realpath(releases);
  if (releaseDirectory === source || releaseDirectory.startsWith(`${source}${path.sep}`)) {
    throw new Error('发布目录须与前端资源目录分开。');
  }
  const target = path.join(releaseDirectory, version);
  if (await stat(target, { throwIfNoEntry: false })) throw new Error('版本已存在，请使用新的版本号。');

  const assets = new Set();
  for (const entry of await readdir(source, { withFileTypes: true, recursive: true })) {
    if (entry.name.startsWith('.') || (!entry.isDirectory() && (!entry.isFile() || !extensions.has(path.extname(entry.name))))) {
      throw new Error(`前端资源目录含有不支持的文件：${entry.name}`);
    }
    if (entry.isFile()) assets.add(path.relative(source, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
  }
  const index = await readFile(path.join(source, 'index.html'), 'utf8');
  const pinned = index.replace(/(\b(?:src|href)=")\/(?!vendor\/)([^"/][^"]*)"/g, (match, attribute, asset) => {
    if (!assets.has(asset)) throw new Error(`首页引用缺少前端资源：${asset}`);
    return `${attribute}${prefix}${asset}"`;
  });
  if (!pinned.includes(`src="${prefix}app.js"`)) throw new Error('首页缺少可固定版本的前端入口。');

  const staging = await mkdtemp(path.join(releaseDirectory, '.staging-'));
  if (path.dirname(await realpath(staging)) !== releaseDirectory) throw new Error('暂存路径超出发布目录。');
  try {
    await cp(source, staging, { recursive: true });
    await writeFile(path.join(staging, 'index.html'), pinned);
    await rename(staging, target);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  console.log(`前端版本已准备：${version}`);
}

async function activate() {
  const directory = await frontendAssets(root).releasePath(version);
  if (!directory || !(await readFile(path.join(directory, 'index.html'), 'utf8')).includes(`src="${prefix}app.js"`)) {
    throw new Error('前端版本尚未准备完成。');
  }
  const temporary = path.join(root, `.active-${randomUUID()}`);
  try {
    await writeFile(temporary, `${version}\n`, { flag: 'wx' });
    await rename(temporary, path.join(root, 'active'));
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(`新打开的页面将使用前端版本：${version}`);
}

try {
  if (action === 'stage') await stage();
  else await activate();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
