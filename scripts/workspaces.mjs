// npm run check:workspaces [-- <id>] reads the two public manifests and repository entry points.
// npm run map:workspaces validates first, then creates a fresh offline HTML file under artifacts/.
// Neither command starts services, resolves environment variables, connects to a database or edits inputs.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateCatalog, legacyCatalog, validateManifest } from '../apps/infomat-portal/catalog.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (name) => readFileSync(join(root, name), 'utf8');
const exists = (name) => statSync(join(root, name), { throwIfNoEntry: false })?.isFile() ?? false;
const portal = 'apps/infomat-portal';
const localFile = 'artifacts/workspace-map/local-sources.json';
const kinds = {
  portal: '门户',
  service: '独立服务',
  embedded: '挂载页面',
  offline: '离线工具',
  worker: '后台进程',
  paused: '暂缓启用',
  local: '仅本机',
  reference: '静态参考',
};
const requireValue = (value, message) => {
  if (!value) throw new Error(message);
};
const text = (value) => typeof value === 'string' && value.trim();
const safePath = (path) => text(path) && path.split('/').every((part) => /^[\w-][\w.-]*$/.test(part));

export function loadWorkspace() {
  const dirs = readdirSync(join(root, 'apps'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.'))
    .map((entry) => 'apps/' + entry.name)
    .filter((dir) =>
      ['README.md', 'package.json', 'index.html', 'Dockerfile', 'server.mjs', 'server.js', 'server.cjs'].some(
        (file) => exists(dir + '/' + file)
      )
    );
  return {
    ...JSON.parse(read('apps/workspaces.json')),
    entries: legacyCatalog(validateManifest(JSON.parse(read(portal + '/portal-catalog.json')))),
    references: exists(localFile) ? JSON.parse(read(localFile)) : {},
    dirs,
    read,
    exists,
  };
}

// Only short-form Compose port bindings in the public files. Never expand a private override.
function publishedPorts(yaml) {
  const ports = [];
  let indent;
  for (const line of yaml.split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const level = line.search(/\S/);
    if (level <= indent) indent = undefined;
    if (/^\s*ports\s*:/.test(line)) indent = level;
    if (indent === undefined) continue;
    const defaults = line.replace(/\$\{[A-Z0-9_]+:-([\d.]+)\}/g, '$1');
    for (const match of defaults.matchAll(/(?:^|["'\s[])(?:[\d.]+:)?(\d+):\d+(?:\/tcp)?(?=["'\s,\]]|$)/g)) {
      ports.push(Number(match[1]));
    }
  }
  return [...new Set(ports)];
}

function checkPortal(source) {
  const docker = source.read(portal + '/Dockerfile');
  const included = source.read(portal + '/.dockerignore').split(/\r?\n/);
  const server = source.read(portal + '/server.mjs');
  const client = source.read(portal + '/public/app.js');
  const preview = source.read('apps/project-rewards-service/portal-preview.mjs');
  const modules = Array.from(server.matchAll(/from '\.\/([\w-]+\.mjs)'/g), (match) => match[1]);
  requireValue(
    docker.includes('COPY . ./') &&
      included[0] === '*' &&
      included
        .slice(1)
        .every(
          (rule) =>
            !rule ||
            /^!(?:package(?:-lock)?\.json|[\w-]+\.mjs|changes\/(?:\*\.mjs)?|portal-catalog\.json|public\/(?:\*\*)?)$/.test(
              rule
            )
        ),
    '核对门户打包白名单'
  );
  for (const file of new Set(['package.json', 'server.mjs', ...modules, 'portal-catalog.json'])) {
    if (file.endsWith('.mjs')) requireValue(preview.includes("'" + file + "'"), '门户演练缺少 ' + file);
    requireValue(included.includes('!' + file) && source.exists(portal + '/' + file), '门户镜像缺少 ' + file);
  }
  requireValue(included.includes('!public/**'), '门户镜像缺少页面资源');
  requireValue(client.includes('/api/catalog') && client.includes('.tiers'), '门户未读取分层目录');
  for (const path of ['index.html', 'reference-data/index.html']) {
    const html = source.read(portal + '/public/' + path);
    for (const asset of ['workspace-ui.css', 'workspace-ui.js']) {
      requireValue(
        html.includes('"/' + asset + '"') &&
          source.exists(portal + '/public/' + asset) &&
          server.includes("['/" + asset + "', ['" + asset + "'"),
        '门户公共资源缺失 ' + asset
      );
    }
  }
}

export function inspect(source) {
  const entries = validateCatalog(source.entries);
  const owners = new Map();
  const ids = new Set();
  const roots = new Set();
  const workspaces = source.apps.map((app) => {
    const { id, kind, compose, input, output, limit, verify } = app;
    let { root: folder, main } = app;
    requireValue(text(id) && /^[a-z][a-z0-9-]*$/.test(id) && !ids.has(id), '工作空间标识无效或重复 ' + id);
    ids.add(id);
    requireValue(
      Object.hasOwn(kinds, kind) && Array.isArray(app.routes) && [input, output, limit, verify].every(text),
      '工作空间说明不完整 ' + id
    );
    const routes = app.routes.map((key) => {
      const entry = entries.find((e) => e.id === key);
      requireValue(entry && !owners.has(key), '门户入口缺失或重复归属 ' + key);
      requireValue((entry.access === 'portal') === (kind === 'portal'), '门户内置入口归属错误 ' + key);
      owners.set(key, id);
      return {
        id: key,
        name: entry.name,
        port: entry.port,
        path: entry.path,
        access: entry.access,
        tags: entry.tags,
      };
    });
    const title = app.title || routes[0]?.name;
    requireValue(text(title), '缺少显示名称 ' + id);
    let present = false;
    let ports = [];
    if (kind === 'reference') {
      requireValue(!folder && !main && !compose && routes.length, '参考入口信息不完整 ' + id);
      const file = source.references[id];
      if (file) {
        requireValue(
          safePath(file) && /^artifacts\/[^/]+\/[\w-]+\.(mjs|ps1|html)$/.test(file),
          '本机参考路径无效 ' + id
        );
        folder = file.slice(0, file.lastIndexOf('/'));
        main = file.slice(folder.length + 1);
        present = source.exists(file);
        requireValue(present && source.exists(folder + '/README.md'), '本机参考入口已失效 ' + id);
      }
    } else {
      requireValue(safePath(folder) && /^(apps|pmo)\//.test(folder) && safePath(main), '维护路径无效 ' + id);
      requireValue(!roots.has(folder), '重复维护目录 ' + folder);
      roots.add(folder);
      present = source.exists(folder + '/' + main);
      if (kind !== 'local' || present || source.dirs.includes(folder)) {
        requireValue(present && source.exists(folder + '/README.md'), '缺少启动文件或说明 ' + folder);
        if (compose) {
          requireValue(
            ['compose.yaml', 'compose.production.yaml'].includes(compose) &&
              source.exists(folder + '/' + compose),
            '缺少公开 Compose 文件 ' + id
          );
          ports = publishedPorts(source.read(folder + '/' + compose));
          for (const route of routes) {
            requireValue(ports.includes(route.port), '门户与 Compose 宿主端口不符 ' + route.id);
          }
        }
      }
    }
    return {
      id,
      title,
      kind,
      type: kinds[kind],
      root: folder,
      main,
      compose,
      present,
      ports,
      routes,
      input,
      output,
      limit,
      verify,
    };
  });
  for (const entry of entries) {
    requireValue(owners.has(entry.id), '门户入口未分配 ' + entry.id);
    requireValue(
      !ids.has(entry.id) || owners.get(entry.id) === entry.id,
      '门户标识与其他工作空间冲突 ' + entry.id
    );
  }
  for (const id of Object.keys(source.references)) {
    requireValue(
      workspaces.some((w) => w.kind === 'reference' && w.id === id),
      '无对应入口的本机参考 ' + id
    );
  }
  for (const dir of source.dirs) requireValue(roots.has(dir), '应用目录未登记 ' + dir);
  const seen = new Set();
  for (const link of source.links) {
    const [from, to, label, detail] = link;
    const key = JSON.stringify([from, to, label]);
    requireValue(
      link.length === 4 &&
        ids.has(from) &&
        ids.has(to) &&
        from !== to &&
        text(label) &&
        text(detail) &&
        !seen.has(key),
      '关系无效或重复 ' + from + ' → ' + to
    );
    seen.add(key);
  }
  for (const app of workspaces.filter((w) => w.kind === 'embedded')) {
    requireValue(
      source.links.some(([, to]) => to === app.id),
      '缺少挂载关系 ' + app.id
    );
  }
  checkPortal(source);
  return { entries: [...owners.keys()], workspaces, links: source.links };
}

export function renderMap(result) {
  const safe = JSON.stringify(result).replaceAll('<', '\\u003c');
  return read('scripts/workspace-map.html').replace('/*WORKSPACES*/', () => safe);
}

function main([mode, key, ...extra]) {
  requireValue(
    ['check', 'map'].includes(mode) && !extra.length && !(mode === 'map' && key),
    '用法  node scripts/workspaces.mjs check [id]  或  node scripts/workspaces.mjs map'
  );
  const result = inspect(loadWorkspace());
  const { entries, workspaces, links } = result;
  console.log(
    '离线核对通过  ·  ' +
      workspaces.length +
      ' 个维护对象  ·  ' +
      entries.length +
      ' 个门户入口  ·  ' +
      links.length +
      ' 条跨应用关系'
  );
  if (key) {
    const app = workspaces.find((w) => w.id === key || w.routes.some((r) => r.id === key));
    requireValue(app, '未找到工作空间或门户入口');
    console.log([app.title, app.type, app.root, app.main, app.compose].filter(Boolean).join('  ·  '));
    for (const route of app.routes) console.log(route.name, route.port + route.path, route.access);
    console.log(app.input + ' → ' + app.output + '\n' + app.limit + '\n' + app.verify);
    for (const [from, to, type, detail] of links) {
      if ([from, to].includes(app.id)) console.log(from + ' → ' + to, type, detail);
    }
  }
  if (mode === 'map') {
    const html = renderMap(result);
    const base = join(root, 'artifacts', 'workspace-map');
    mkdirSync(base, { recursive: true });
    const file = join(mkdtempSync(join(base, 'map-')), 'index.html');
    writeFileSync(file, html, { flag: 'wx' });
    console.log(file);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof SyntaxError ? '目录 JSON 格式错误，请在本机核对源文件。' : error.message);
    process.exitCode = 1;
  }
}
