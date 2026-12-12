import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const types = new Map(Object.entries({'.html':'text/html; charset=utf-8','.svg':'image/svg+xml','.png':'image/png',
  '.md':'text/plain; charset=utf-8','.json':'application/json; charset=utf-8','.zip':'application/zip'}));
const security = {"Content-Security-Policy":"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
  'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cache-Control':'no-cache'};

export function applyWorkspace(bytes) {
  const html=bytes.toString('utf8');
  return Buffer.from(html.replace(/<head>/i,'<head><script src="/view-bridge.js"></script>')
    .replace(/<\/head>/i,'<link rel="stylesheet" href="/workspace.css"></head>')
    .replace(/<\/body>/i,'<script src="/workspace.js" defer></script></body>'));
}

export async function openFrozenMap(root) {
  const manifest = JSON.parse(await readFile(path.join(root,'site-manifest.json'),'utf8'));
  const routes = new Map();
  for (const [url,entry] of Object.entries(manifest.files)) {
    const absolute = path.resolve(root,entry.file), type=types.get(path.extname(entry.file));
    if (!type || !absolute.startsWith(root + path.sep)) throw new Error('地图清单含不支持的静态文件。');
    const source=await readFile(absolute);
    if (source.length !== entry.bytes || createHash('sha256').update(source).digest('hex') !== entry.sha256) throw new Error('地图快照与清单不一致。');
    // Frozen pages also declare CSP in markup. Both policies must admit the local workspace assets.
    let body = source;
    if (type.startsWith('text/html')) {
      // The local /matrix handoff selects the paired service and keeps the exact field identifier.
      const page = source.toString('utf8').replaceAll("url.protocol='http:';url.port='9992';url.searchParams.set('field',id)", "url.searchParams.set('field',id)")
        .replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/gi, meta =>
        meta.replace(/(script-src|style-src) 'unsafe-inline'/g, "$1 'self' 'unsafe-inline'"));
      body = applyWorkspace(page);
    }
    routes.set(url,{type,body,etag:'"'+createHash('sha256').update(body).digest('hex')+'"'});
  }
  const redirects = { '/legacy-map':manifest.homepage,'/lineage':manifest.lineage,'/overview':manifest.overview,'/bom':manifest.bom,
    '/fields':manifest.keyfields,'/crud':manifest.crud };
  return {manifest, redirects, serve(req,res,url) {
    const location=redirects[url.pathname.replace(/\/$/,'')];
    if(location) {
      const target=new URL(location,url);
      target.search=url.search;
      res.writeHead(302,{...security,Location:target.pathname+target.search+target.hash}); res.end(); return true;
    }
    const entry=routes.get(url.pathname);
    if(!entry) return false;
    if(req.headers['if-none-match']===entry.etag){res.writeHead(304,{...security,ETag:entry.etag});res.end();return true;}
    res.writeHead(200,{...security,'Content-Type':entry.type,'Content-Length':entry.body.length,ETag:entry.etag});
    res.end(req.method==='HEAD'?undefined:entry.body);return true;
  }};
}
