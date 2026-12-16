// The map shell indexes views by their original paths, including aliases in
// the embedded manifest. Only translate at browser and iframe boundaries.
function navigation(source, root, matrix) {
  const render =
    'function mapPublicAddress(value) {' +
    'const url = new URL(value, location.href);' +
    'if (url.origin !== location.origin) return url.href;' +
    'return (url.pathname === "/matrix" ? ' +
    JSON.stringify(matrix) +
    ' : ' +
    JSON.stringify(root) +
    ' + url.pathname) + url.search + url.hash;' +
    '}\n';
  return source
    .replace('function route(href) {', render + 'function route(href) {')
    .replace(
      'const alias = aliases[',
      root
        ? 'if (url.pathname.startsWith("' +
            root +
            '/")) url.pathname = url.pathname.slice(' +
            root.length +
            ');\n    const alias = aliases['
        : 'const alias = aliases['
    )
    .replace(
      "href:link.getAttribute('href')",
      "href:link.getAttribute('href').replace(" +
        JSON.stringify(matrix) +
        ",'/matrix')" +
        (root ? ".replace('" + root + "/','/')" : '')
    )
    .replace(/link\.href = ([^;]+);/g, 'link.href = mapPublicAddress($1);')
    .replace(
      "history[method]({mapEntry:active.id}, '', active.url)",
      "history[method]({mapEntry:active.id}, '', mapPublicAddress(active.url))"
    )
    .replace("entry.frame.src = '/_view'", "entry.frame.src = '" + root + "/_view'");
}

function bridge(source, root) {
  return source
    .replace("const prefix = '/_view';", "const prefix = '" + root + "/_view';")
    .replace(
      'url.pathname = url.pathname.slice(prefix.length);',
      "url.pathname = '" + root + "' + url.pathname.slice(prefix.length);"
    )
    .replace(
      "replace(null, '', url);",
      "url.pathname = '" + root + "' + url.pathname; replace(null, '', url);"
    );
}

// Each substitution below targets a known static asset. In particular, a
// trailing '/matrix' or '/governance' in an API request is not a page route.
export function mapLinks(source, { id, path, prefix, lan, port }) {
  // The optional HTTPS gateway already uses its own registered virtual hosts.
  if (!lan && !port) return source;
  const file = path.split(/[?#]/, 1)[0];
  const base = (target) =>
    lan
      ? target === 'portal'
        ? '/workspace'
        : '/workspace/apps/' + target
      : 'http://' + target + '.localhost:' + port;
  const root = lan ? prefix : '';
  const matrix = base('lineage-review') + '/matrix';
  const map = base('data-map');
  const snapshot = base('portal') + '/reference-data/';

  if (id === 'process-review') {
    if (/\/(?:views|review-context)\.js$/.test(file)) {
      return source.replaceAll("http://${globalThis.location?.hostname||'127.0.0.1'}:9992/matrix", matrix);
    }
    if (file.endsWith('/workspace.js')) {
      return source.replace(
        /const url = new URL\('\/matrix', origin\);[\s\S]*?else url\.port = '9992';/,
        "const url = new URL('" + matrix + "', origin);"
      );
    }
    return source;
  }
  if (!['data-map', 'lineage-review'].includes(id)) return source;

  if (file === '/field-presentation.js' || file === '/navigation.js') {
    source = source.replace(
      /new URL\('\/reference-data\/', (origin|location\.origin)\);[\s\S]*?else (?:url|snapshot)\.port = '8080';/,
      "new URL('" + snapshot + "', $1);"
    );
  }
  if (id === 'lineage-review' && file === '/review-model.js') {
    return source.replace(
      /if \(catalog\?\.responsibilityOnly\) (?:\{[\s\S]*?9997\);\s*\}|url\.port = String\(catalog\.dataMapPort \|\| 9997\);)/,
      "if (catalog?.responsibilityOnly) url.href = new URL('" + map + "' + path, url.origin).href;"
    );
  }
  if (id === 'data-map') {
    if (file === '/navigation.js') return navigation(source, root, matrix);
    if (file === '/view-bridge.js' && root) return bridge(source, root);
    if (file === '/catalog.js') {
      return source.replace(
        "link.href = url + '?'",
        "link.href = (url === '/matrix' ? '" + matrix + "' : '" + root + "' + url) + '?'"
      );
    }
    if (
      /^\/(?:workspace|trace|mes-trace|mes-process|mes-atlas|atlas-ui|atlas\/mes-coupling|architecture\/(?:app|governance))\.m?js$/.test(
        file
      )
    ) {
      return source
        .replace("const path = '/mes-process';", "const path = '" + root + "/mes-process';")
        .replaceAll("'/matrix?", "'" + matrix + '?')
        .replace(
          /'\/(architecture\/(?:example\.json|dataset)|(?:architecture|trace|atlas|governance)\?)/g,
          "'" + root + '/$1'
        )
        .replace(
          "['/mes-process','/atlas'].includes(target.pathname)",
          "['" + root + "/mes-process','" + root + "/atlas'].includes(target.pathname)"
        );
    }
  }

  if (!/^\s*(?:<!doctype html|<html)\b/i.test(source)) return source;
  // The shared asset adapter has already prefixed absolute HTML links.
  return source
    .replace(
      /(\shref=["'])(?:\/workspace\/apps\/(?:data-map|lineage-review))?\/(matrix|trace|architecture|reference-data\/)(?=[?#"'])/g,
      (full, attr, route) => {
        if (route === 'reference-data/') return attr + snapshot;
        if (route === 'matrix') return id === 'data-map' ? attr + matrix : full;
        return id === 'lineage-review' ? attr + map + '/' + route : full;
      }
    )
    .replaceAll("new URL('/matrix',location.href)", "new URL('" + matrix + "',location.href)");
}
