import { httpError } from './shared-kernel.mjs';
import { mapLinks } from './map-links.mjs';

// The deployed PMO serves Vite's transformed modules. Its editing and
// hot-reload channels do not belong to the authenticated business gateway.
export const pmoClient = [
  'export function createHotContext(){ return { data:{}, accept(){}, dispose(){}, prune(){}, on(){}, off(){}, invalidate(){}, send(){} } }',
  'const styles=new Map();',
  'export function updateStyle(id,css){let el=styles.get(id);if(!el){el=document.createElement("style");document.head.append(el);styles.set(id,el)}el.textContent=css}',
  'export function removeStyle(id){styles.get(id)?.remove();styles.delete(id)}',
  'export function injectQuery(url){return url}',
].join('\n');

export function isAppAsset(headers, path, id, lan) {
  if ((!lan && !['data-map', 'lineage-review', 'process-review'].includes(id)) || id === 'functions')
    return false;
  if (path.startsWith('/api/') || headers['content-disposition'] || headers['content-range']) return false;
  return /^(?:text\/(?:html|css|javascript)|application\/javascript)(?:;|$)/i.test(
    headers['content-type'] || ''
  );
}

const sourcePaths = {
  pmo: /^(?:@vite|@id|@react-refresh|node_modules|src|project-rewards|procedure-management|deliverables|weekly-issues|echarts.min.js|favicon.svg)(?:[/?#]|$)/,
  authoring: /^workbench(?:[/?#]|$)/,
  'process-review': /^(?:_frontend|vendor|intake|review-home|materials)(?:[/?#]|$)/,
  'u8-query': /^quality-uniqueness(?:[/?#]|$)/,
  orders:
    /^(?:statistics|legacy-statistics|quantity-review|material-checks|material-readiness|chain-checks|processing-checks|supply-trace|work-in-progress|material-readiness-xlsx-worker\.js|foundation)(?:[/?#]|$)/,
};

function scriptPaths(source, id, prefix) {
  // Only named URL roots are rewritten. In particular, JSON pointers in
  // the process editor and values embedded in reports must stay intact.
  return source.replace(/(["'\x60])\/(?!\/)([a-zA-Z0-9_.@/-]*)([?#"'$\x60])/g, (whole, q, route, end) => {
    if (
      route.startsWith('api/') ||
      sourcePaths[id]?.test(route) ||
      (/^[a-zA-Z0-9_@./-]+\.(?:m?js|css|svg|png|woff2?)$/.test(route) && !route.startsWith('workspace/')) ||
      (!route && ['orders', 'u8-query', 'process-review', 'pmo'].includes(id))
    )
      return q + prefix + '/' + route + end;
    return whole;
  });
}

export async function appAsset(upstream, options) {
  if (upstream.headers['content-encoding'] && upstream.headers['content-encoding'] !== 'identity')
    throw httpError(502, 'APP_ASSET_ENCODING');
  let source = '';
  upstream.setEncoding('utf8');
  for await (const part of upstream) {
    source += part;
    if (source.length > 16 * 1024 * 1024) throw httpError(502, 'APP_ASSET_TOO_LARGE');
  }
  const { id, prefix, lan } = options;
  const type = upstream.headers['content-type'] || '';
  if (lan) {
    if (type.startsWith('text/html')) {
      source = source
        .replace(/(\s(?:href|src|action|poster)=["'])\/(?!\/)/gi, '$1' + prefix + '/')
        .replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi, (whole, tag, js, close) =>
          /type=["']application\/json/i.test(tag) ? whole : tag + scriptPaths(js, id, prefix) + close
        );
    } else if (type.startsWith('text/css')) {
      source = source.replace(/((?:url\(\s*|@import\s+)["']?)\/(?!\/)/gi, '$1' + prefix + '/');
    } else {
      source = scriptPaths(source, id, prefix);
      if (id === 'authoring') source = source.replaceAll('.src=`/${', '.src=`' + prefix + '/${');
      if (id === 'process-review')
        source = source.replaceAll(
          'new URL(import.meta.url).pathname',
          'new URL(import.meta.url).pathname.slice(' + prefix.length + ')'
        );
    }
  }
  if (['data-map', 'lineage-review', 'process-review'].includes(id)) source = mapLinks(source, options);
  return Buffer.from(source);
}
