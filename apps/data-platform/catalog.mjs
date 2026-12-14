import { createHash } from 'node:crypto';

export const digest = (data) => createHash('sha256').update(data).digest('hex');
export const isDigest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const layers = ['object', 'attribute', 'physical', 'offline', 'json'];
const natures = [
  'object_flow',
  'value_flow',
  'structural_projection',
  'correspondence',
  'validation_reference',
  'unspecified',
];
const statuses = ['direct', 'candidate', 'mapped'];
const compare = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
const byId = (a, b) => compare(a.id, b.id);
const text = (value) => typeof value === 'string' && value.trim().length > 0;

export class HubError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
function check(ok, message) {
  if (!ok) throw new HubError(message);
}
function record(value, required, optional = []) {
  check(
    value &&
      required.every((key) => text(value[key])) &&
      Object.keys(value).every((key) => required.includes(key) || optional.includes(key)),
    '元数据条目缺项或含未登记的内容。'
  );
  return Object.fromEntries(
    [...required, ...optional].filter((k) => value[k] !== undefined).map((k) => [k, value[k]])
  );
}
function index(records, name) {
  const map = new Map(records.map((item) => [item.id, item]));
  check(map.size === records.length, name + '标识重复。');
  return map;
}

// Snapshots retain independent occurrence IDs. Only explicit edges can connect them.
export function buildCatalog({ sources, nodes, edges, gaps, meta = {} }) {
  check(
    [sources, nodes, edges, gaps].every(Array.isArray) && sources.length && nodes.length,
    '没有可用的元数据批次。'
  );
  sources = sources.map((s) => record(s, ['id', 'label', 'digest'])).sort(byId);
  const inputs = index(sources, '来源');
  check(
    sources.every((s) => isDigest(s.digest)),
    '来源摘要无效。'
  );
  nodes = nodes
    .map((n) => {
      const item = record(
        n,
        ['id', 'layer', 'system', 'table', 'name', 'label', 'sourceId'],
        ['excluded', 'parent', 'usage', 'dataType', 'locator']
      );
      check(
        layers.includes(item.layer) &&
          inputs.has(item.sourceId) &&
          typeof item.excluded === 'boolean' &&
          ['parent', 'usage', 'dataType', 'locator'].every((k) => !(k in item) || text(item[k])),
        '对象的来源、层级或类型无效。'
      );
      check(item.usage !== 'all_empty' || item.excluded, '全空列不能自动进入可用范围。');
      return item;
    })
    .sort(byId);
  const assets = index(nodes, '资产');
  const identities = new Set();
  for (const n of nodes) {
    if (n.layer === 'attribute') {
      const owner = assets.get(n.parent);
      check(
        owner?.layer === 'object' && owner.system === n.system && owner.sourceId === n.sourceId,
        '地图字段未绑定到同一版本的对象。'
      );
    } else check(!n.parent, '只有地图字段使用对象层级。');
    if (n.layer === 'physical') {
      const key = JSON.stringify([n.system, n.table, n.name]);
      check(!identities.has(key), '物理列的系统、表和字段组合不唯一。');
      identities.add(key);
    }
  }
  edges = edges
    .map((e) => {
      const edge = record(e, [
        'id',
        'source',
        'target',
        'kind',
        'nature',
        'direction',
        'status',
        'sourceId',
        'evidence',
      ]);
      check(inputs.has(e.sourceId) && assets.has(e.source) && assets.has(e.target), '关系来源或端点缺失。');
      check(
        natures.includes(e.nature) &&
          statuses.includes(e.status) &&
          ['forward', 'reverse', 'association', 'unspecified'].includes(e.direction),
        '关系类型或方向未登记。'
      );
      const ends = [assets.get(e.source).layer, assets.get(e.target).layer];
      const objectEdge = ends.every((layer) => layer === 'object');
      check(!ends.includes('object') || objectEdge, '单据关系不能混用对象与字段层级。');
      check(
        e.nature !== 'structural_projection' || ends.every((layer) => layer === 'physical'),
        '列投影仅限物理字段。'
      );
      check(
        (e.nature === 'object_flow') === objectEdge && (e.status === 'mapped') === objectEdge,
        '地图关系与字段关系层级不符。'
      );
      check(
        e.status !== 'direct' || ['structural_projection', 'correspondence'].includes(e.nature),
        '结构依据不能确认业务取值。'
      );
      return edge;
    })
    .sort(byId);
  index(edges, '关系');
  gaps = gaps
    .map((g) => {
      const gap = record(g, ['nodeId', 'reason', 'sourceId']);
      check(inputs.has(g.sourceId) && assets.has(g.nodeId), '待核实项无法定位。');
      return gap;
    })
    .sort(
      (a, b) => compare(a.nodeId, b.nodeId) || compare(a.sourceId, b.sourceId) || compare(a.reason, b.reason)
    );
  const body = { format: 'infomat-catalog-v1', sources, nodes, edges, gaps, meta };
  return { version: digest(JSON.stringify(body)), ...body };
}

function count(items, key) {
  const counts = new Map();
  for (const item of items) counts.set(item[key], (counts.get(item[key]) || 0) + 1);
  return [...counts].map(([name, count]) => ({ [key]: name, count }));
}
function append(map, id, value) {
  if (!map.has(id)) map.set(id, []);
  map.get(id).push(value);
}
function sideOf(edge, id) {
  // Correspondence, verification and unresolved direction do not transmit a value.
  if (
    !['structural_projection', 'value_flow', 'object_flow'].includes(edge.nature) ||
    !['forward', 'reverse'].includes(edge.direction)
  )
    return 'related';
  const from = edge.direction === 'forward' ? edge.source : edge.target;
  return from === id ? 'downstream' : 'upstream';
}

export function createHub(catalog, products = []) {
  const { version, nodes, edges, sources, gaps } = catalog;
  const nodesById = index(nodes, '资产');
  const sourcesById = index(sources, '来源');
  const relations = new Map(),
    children = new Map(),
    issues = new Map(),
    consumers = new Map();
  const lookup = (id) => {
    if (!nodesById.has(id)) throw new HubError('未找到此版本下的资产。', 404);
    return nodesById.get(id);
  };
  const search = nodes.map((n) => {
    if (n.parent) append(children, n.parent, n);
    return [n.id, n.name, n.label, n.table, n.system, n.dataType].join(' ').toLowerCase();
  });
  for (const e of edges) {
    for (const id of new Set([e.source, e.target])) {
      const peer = lookup(id === e.source ? e.target : e.source);
      append(relations, id, { edge: e, peer, side: sideOf(e, id) });
    }
  }
  for (const g of gaps) append(issues, g.nodeId, g);
  const productIndex = index(products, '产品');
  const summaries = products.map(({ id, name, accepted, rejected, lineage }) => {
    const item = { id, name, accepted, rejected };
    for (const key of new Set(lineage.inputs.flatMap((t) => t.fieldIds))) {
      check(!lookup(key).excluded, '产品包含范围外字段。');
      append(consumers, key, item);
    }
    return item;
  });
  const historical = edges.filter(
    (e) => nodesById.get(e.source).excluded || nodesById.get(e.target).excluded
  );
  const summary = {
    version,
    layers: count(nodes, 'layer'),
    systems: count(nodes, 'system'),
    sources,
    products: summaries,
    scope: {
      legacyRelations: historical.length,
      allEmpty: nodes.filter((n) => n.usage === 'all_empty').length,
      fieldRelations: edges.filter((e) => e.status !== 'mapped').length - historical.length,
      physicalTables: new Set(
        nodes.filter((n) => n.layer === 'physical').map((n) => JSON.stringify([n.system, n.table]))
      ).size,
    },
    totals: {
      nodes: nodes.length,
      edges: edges.length,
      gaps: gaps.length,
      excluded: nodes.filter((n) => n.excluded).length,
    },
    statuses: Object.fromEntries(statuses.map((s) => [s, edges.filter((e) => e.status === s).length])),
  };

  function assets({ q = '', system = '', layer = '', limit = 30, offset = 0, includeExcluded = false } = {}) {
    check(
      typeof q === 'string' &&
        q.length <= 256 &&
        (!layer || layers.includes(layer)) &&
        Number.isSafeInteger(offset) &&
        offset >= 0 &&
        Number.isInteger(limit) &&
        limit >= 1 &&
        limit <= 100,
      '请核对检索条件和分页范围。'
    );
    const terms = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const matches = nodes.filter(
      (n, i) =>
        (!n.excluded || includeExcluded) &&
        (!layer || layer === n.layer) &&
        (!system || n.system === system) &&
        terms.every((term) => search[i].includes(term))
    );
    return { version, items: matches.slice(offset, offset + limit), total: matches.length, offset, limit };
  }
  function asset(id) {
    const node = lookup(id);
    return {
      version,
      node,
      parent: node.parent ? lookup(node.parent) : null,
      children: children.get(id) || [],
      relations: relations.get(id) || [],
      gaps: issues.get(id) || [],
      source: sourcesById.get(node.sourceId),
      products: consumers.get(id) || [],
    };
  }

  function trace(id, { direction = 'downstream', depth = 3, includeCandidates = false } = {}) {
    const root = lookup(id);
    check(
      ['upstream', 'downstream'].includes(direction) && Number.isInteger(depth) && depth >= 1 && depth <= 8,
      '请指定有效的追溯方向和 1 至 8 层深度。'
    );
    const items = [],
      seen = new Set([id]),
      queue = [{ node: root, depth: 0, tentative: false }];
    let truncated = false;
    for (const current of queue) {
      if (current.node.excluded) continue;
      for (const { edge, peer, side } of relations.get(current.node.id) || []) {
        if (
          side !== direction ||
          peer.excluded ||
          seen.has(peer.id) ||
          (!includeCandidates && edge.status === 'candidate')
        )
          continue;
        if (current.depth === depth || items.length === 250) {
          truncated = true;
          continue;
        }
        const step = {
          node: peer,
          depth: current.depth + 1,
          via: edge,
          from: current.node.id,
          tentative: current.tentative || edge.status === 'candidate',
          products: consumers.get(peer.id) || [],
        };
        seen.add(peer.id);
        items.push(step);
        queue.push(step);
      }
    }
    return { version, root: id, direction, items, truncated };
  }
  function product(id) {
    const item = productIndex.get(id);
    if (!item) throw new HubError('未找到该演练产品。', 404);
    return { version, ...item, columns: item.columns.map((col) => ({ ...col, node: lookup(col.fieldId) })) };
  }
  return { summary, assets, asset, trace, product };
}
