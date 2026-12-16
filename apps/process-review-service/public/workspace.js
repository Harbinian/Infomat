export const reviewSections = [
  ['overview', '评审总览'],
  ['feedback', '待办事项'],
  ['opinions', '我的意见'],
];
export const materialSections = [
  ['materials', '本轮材料'],
  ['history', '历史快照'],
];

export function workspaceSection(route) {
  if (reviewSections.some(([id]) => route === id)) return 'overview';
  if (materialSections.some(([id]) => route === id)) return 'materials';
  return route === 'batch-versions' ? 'batches' : route;
}

export function responsibilityLink(params, origin = globalThis.location?.origin || 'http://127.0.0.1') {
  const url = new URL('/matrix', origin);
  if (url.protocol === 'https:' && url.hostname.startsWith('process-review.')) {
    url.hostname = url.hostname.replace(/^process-review\./, 'lineage-review.');
    url.port = '';
  } else url.port = '9992';
  url.search = new URLSearchParams(params).toString();
  return url.href;
}

export function initialSection({ pathname, search }) {
  if (pathname === '/intake') return 'intake';
  const sections = pathname === '/materials' ? materialSections : reviewSections;
  const requested = new URLSearchParams(search).get('view');
  return sections.find(([id]) => id === requested)?.[0] || sections[0][0];
}

// A filename, date or shared business name does not identify a preceding version.
export function previousSnapshots(material, byId) {
  const snapshots = [];
  const visited = new Set([material.id]);
  let previousId = material.predecessorId;
  while (previousId) {
    const previous = byId.get(previousId);
    if (!previous || visited.has(previousId)) return { snapshots, incomplete: true };
    visited.add(previousId);
    snapshots.push(previous);
    previousId = previous.predecessorId;
  }
  return { snapshots, incomplete: false };
}
