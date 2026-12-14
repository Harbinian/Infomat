export const paths = Object.freeze({
  person: '/employees',
  transfer: '/employees/transfer',
  department: '/org-tree',
  batch: '/imports',
  audit: '/audit',
  attendance: '/tools/rd-hours',
});

export function landing(pathname, canMaintain) {
  const target = Object.keys(paths).find((key) => paths[key] === pathname.replace(/\/$/, '')) || 'person';
  const denied = !canMaintain && ['transfer', 'batch', 'audit'].includes(target);
  return { target: denied ? 'person' : target, denied };
}

// Keep unresolved parents and cycles visible without inferring new reporting lines.
export function organizationTree(directory, keyword = '') {
  const root = [],
    unresolved = [];
  const indexed = new Map(
    directory.departments.map((row) => [row.id, { row, kind: 'department', children: [] }])
  );
  const nodes = [
    ...indexed.values(),
    ...directory.offices.map((row) => ({ row, kind: 'office', children: [] })),
  ];
  for (const node of nodes) {
    const parentId = node.kind === 'office' ? node.row.department_id : node.row.parent_id;
    const parent = indexed.get(parentId);
    const visited = new Set([node]);
    let next = parent;
    while (next && !visited.has(next)) {
      visited.add(next);
      next = indexed.get(next.row.parent_id);
    }
    if (parent && !next) {
      node.parent = parent;
      parent.children.push(node);
    } else if (parentId || node.kind === 'office') unresolved.push(node);
    else root.push(node);
    node.parentName = parent?.row.name || '';
  }
  if (keyword) {
    const visible = new Set();
    for (const node of nodes) {
      if (
        ![node.row.name, node.row.code, node.parentName]
          .join(' ')
          .toLocaleLowerCase('zh-CN')
          .includes(keyword)
      )
        continue;
      for (let current = node; current && !visible.has(current); current = current.parent)
        visible.add(current);
    }
    for (const node of nodes) node.children = node.children.filter((item) => visible.has(item));
    return {
      root: root.filter((item) => visible.has(item)),
      unresolved: unresolved.filter((item) => visible.has(item)),
    };
  }
  return { root, unresolved };
}
