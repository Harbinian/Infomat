/** @typedef {import('./contracts.js').components['schemas']['Entry']} Entry */
/** @typedef {import('./contracts.js').components['schemas']['Action']} Action */
/** @param {string} value */
const normalize = (value) => value.normalize('NFKC').replace(/\s+/g, '').toLocaleLowerCase();
/** @param {Entry[]} entries */
export function searchIndex(entries) {
  const index = entries.map((entry) => ({
    entry,
    name: normalize(entry.name),
    summary: normalize(entry.summary),
    actions: entry.actions.map((action) => ({
      action,
      label: normalize(action.label),
      keys: action.keywords.map(normalize),
    })),
  }));
  return (/** @type {string} */ value) => {
    const q = normalize(value);
    if (!q) return [];
    /** @type {{entry:Entry,action?:Action,score:number,exact?:boolean}[]} */
    const results = [];
    for (const { entry, name, summary, actions } of index) {
      let match = false;
      for (const { action, label, keys } of actions) {
        const exact = keys.includes(q);
        const score = keys.some((k) => k.startsWith(q)) ? 100 : label.includes(q) ? 80 : 0;
        if (score) {
          results.push({ entry, action, score, exact });
          match = true;
        }
      }
      if (!match) {
        const score = name.includes(q) || String(entry.port) === q ? 60 : summary.includes(q) ? 30 : 0;
        if (score) results.push({ entry, score });
      }
    }
    return results.sort((a, b) => b.score - a.score || Number(!!b.exact) - Number(!!a.exact));
  };
}
/** @param {Entry} entry */
export function destination(entry, route = entry.path, loc = location) {
  const base = new URL(entry.base_url);
  if (
    base.origin === loc.origin &&
    (['/workspace', '/workspace/organization-directory'].includes(base.pathname) ||
      /^\/workspace\/apps\/[a-z][a-z0-9-]*$/.test(base.pathname))
  ) {
    const target = new URL(base.pathname + route, loc.origin);
    if (target.origin !== loc.origin || !target.pathname.startsWith(base.pathname + '/'))
      throw Error('Invalid portal path');
    return target.href;
  }
  if (entry.access === 'fixed' && !entry.host) throw Error('Missing fixed host');
  if (base.protocol === 'http:' && !base.hostname.endsWith('.localhost'))
    base.hostname =
      entry.access === 'fixed'
        ? (entry.host ?? '')
        : entry.access === 'loopback'
          ? '127.0.0.1'
          : loc.hostname;
  const origin = entry.access === 'portal' ? loc.origin : base.origin;
  const result = new URL(route, origin);
  if (result.origin !== origin) throw Error('Unexpected entry origin');
  return result.href;
}

/** @param {Entry} entry */
export function fieldAction(entry) {
  const route =
    entry.id === 'data-map' ? '/trace' : entry.id === 'field-responsibility-review' ? '/matrix' : null;
  return entry.actions.find((action) => action.route === route);
}
