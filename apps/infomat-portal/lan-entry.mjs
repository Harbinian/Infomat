import { isIPv4 } from 'node:net';
import { createPortalAccess } from './portal-session.mjs';
import { httpError } from './shared-kernel.mjs';

export const mount = '/workspace';
export const employeePath = '/organization-directory';

export const appsPath = '/apps';
export const appPath = (id) =>
  id === 'organization-directory'
    ? employeePath
    : appsPath + '/' + (id === 'material-readiness' ? 'orders' : id);

export function createLanEntries(hosts, port, accounts, directoryClient) {
  const entries = new Map();
  for (const ip of hosts) {
    if (!isIPv4(ip) || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip))
      throw Error('Invalid PORTAL_LAN_HOSTS');
    const authority = ip + ':' + port;
    const portalOrigin = 'http://' + authority;
    entries.set(authority, {
      portalOrigin,
      ip,
      access: createPortalAccess({
        gateway: { scheme: 'http', portalOrigin, origins: new Map() },
        accounts,
        directoryClient,
        cookiePath: mount + '/',
      }),
    });
  }
  return entries;
}

export function enterLan(req, res, lan) {
  const url = new URL(req.url, lan.portalOrigin);
  if (
    url.origin !== lan.portalOrigin ||
    !req.url.startsWith('/') ||
    req.url.startsWith('//') ||
    req.url.includes('\\')
  )
    throw httpError(400, 'INVALID_PATH');
  if (!url.pathname.startsWith(mount + '/')) {
    if (req.method === 'GET' && url.pathname !== '/api/health') {
      res.writeHead(303, { Location: mount + url.pathname + url.search });
      res.end();
      return false;
    }
    if (url.pathname !== '/api/health') throw httpError(404, 'UNKNOWN_PATH');
  } else {
    req.url = url.pathname.slice(mount.length) + url.search;
    if (req.url.startsWith('//')) throw httpError(400, 'INVALID_PATH');
  }
  return true;
}
export function lanCatalog(view, lan) {
  for (const item of view.entries) {
    if (item.access === 'portal') item.base_url = lan.portalOrigin + mount;
    else if (item.access === 'host') item.base_url = lan.portalOrigin + mount + appPath(item.legacy_id);
  }
}

export function lanAsset(type, body) {
  if (type.startsWith('text/html'))
    return body.toString().replaceAll(/(href|src)="\//g, '$1="' + mount + '/');
  if (type.startsWith('text/css'))
    return body.toString().replaceAll(/(url\(\s*["']?)\/(?!\/)/gi, '$1' + mount + '/');
  if (type.startsWith('text/javascript'))
    return body.toString().replaceAll(" from '/", " from '" + mount + '/');
  return body;
}

// Only rewrite the known static pages of the December 2026 directory.
// JSON, uploaded files, exports and documents are streamed without changes.
export async function directoryAsset(upstream, path, prefix) {
  let body = '';
  upstream.setEncoding('utf8');
  for await (const chunk of upstream) {
    body += chunk;
    if (body.length > 1024 * 1024) throw httpError(502, 'DIRECTORY_ASSET_INVALID');
  }
  if (path === '/') {
    if (!body.includes('id="login-form"') || !body.includes('id="logout"'))
      throw httpError(503, 'DIRECTORY_VERSION_MISMATCH');
    body = body
      .replace(
        /<section id="login"[\s\S]*?<\/section>/,
        '<section id="login" class="login-card"><h1>正在核对目录权限</h1><p id="login-status" role="status">若会话失效，请返回工作门户重新登录。</p><span id="login-form" hidden></span></section>'
      )
      .replace(/<button [^>]*id="logout"[^>]*>[^<]*<\/button>/, '<span id="logout" hidden></span>');
    if (body.includes('type="password"') || body.includes('<form id="login-form"'))
      throw httpError(503, 'DIRECTORY_VERSION_MISMATCH');
  }
  if (prefix) {
    if (path === '/' || path === '/research-attendance/')
      body = body.replaceAll(/(href|src)="\//g, '$1="' + prefix + '/');
    else body = body.replaceAll(/(['"\x60])\/api\//g, '$1' + prefix + '/api/');
  }
  return Buffer.from(body);
}
