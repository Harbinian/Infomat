import { check, shape, symbol, windowBounds } from './cdm.mjs';
import { inspect, registerDetails, resolve } from './inspection.mjs';

export function qualityState() {
  return {
    nodes: new Map(),
    incoming: new Map(),
    outgoing: new Map(),
    ancestors: new Map(),
    descendants: new Map(),
    lookups: new Map(),
    inspections: new Map(),
    corrected: new Set(),
    byNode: new Map(),
  };
}

export function applyQuality(state, { type, data, seq, at, id }) {
  if (type === 'quality-node') {
    const detailed = Object.hasOwn(data ?? {}, 'details');
    shape(data, ['nodeId', 'code', 'kind', ...(detailed ? ['details'] : [])]);
    const { nodeId, code, kind } = data;
    check(symbol(nodeId) && symbol(kind) && !state.nodes.has(nodeId), 'DAG');
    check(state.materials.has(code), 'UNKNOWN_CODE');
    if (detailed) registerDetails(state, data);
    state.nodes.set(nodeId, { ...data, seq, at, id });
    state.incoming.set(nodeId, new Map());
    state.outgoing.set(nodeId, new Map());
    state.ancestors.set(nodeId, new Set());
    state.descendants.set(nodeId, new Set());
  } else if (type === 'quality-inspection') {
    inspect(state, { data, seq, at, id });
  } else if (type === 'quality-link') {
    shape(data, ['from', 'to', 'kind']);
    const { from, to, kind } = data;
    check(
      symbol(kind) &&
        from !== to &&
        state.nodes.has(from) &&
        state.nodes.has(to) &&
        !state.outgoing.get(from).has(to) &&
        !state.descendants.get(to).has(from),
      'DAG'
    );
    const edge = { from, to, kind, seq, at, id };
    state.outgoing.get(from).set(to, edge);
    state.incoming.get(to).set(from, edge);
    // A bridge links every ancestor of its source to every descendant of its
    // target, even when the downstream subgraph arrived first.
    const ancestors = [from, ...state.ancestors.get(from)];
    const descendants = [to, ...state.descendants.get(to)];
    for (const a of ancestors)
      for (const b of descendants) {
        state.descendants.get(a).add(b);
        state.ancestors.get(b).add(a);
      }
  } else return false;
  return true;
}

export function trace(state, id, { direction = 'both', from, to } = {}) {
  check(['upstream', 'downstream', 'both'].includes(direction));
  const inWindow = windowBounds(from, to);
  if (!state.nodes.has(id) || (to && state.nodes.get(id).at >= to)) return null;
  const selected = new Set([id]);
  const edges = new Map();
  function visit(adjacency, reach) {
    // A time filter can disconnect a path. Visit only edges linked inside that
    // window; using the full precomputed closure would retain unrelated rows.
    const seen = from || to ? new Set([id]) : new Set([id, ...reach.get(id)]);
    for (const current of seen) {
      for (const [next, edge] of adjacency.get(current)) {
        if (!inWindow(edge.at)) continue;
        seen.add(next);
        selected.add(next);
        edges.set(edge.id, edge);
      }
    }
  }
  if (direction !== 'downstream') visit(state.incoming, state.ancestors);
  if (direction !== 'upstream') visit(state.outgoing, state.descendants);
  const bySeq = (a, b) => a.seq - b.seq;
  return {
    seq: state.seq,
    at: state.at,
    root: id,
    direction,
    nodes: structuredClone(Array.from(selected, (key) => state.nodes.get(key)).sort(bySeq)),
    edges: Array.from(edges.values(), (edge) => ({ ...edge })).sort(bySeq),
    inspections: [...selected]
      .flatMap((key) => state.byNode.get(key) ?? [])
      .filter((row) => inWindow(row.at))
      .sort(bySeq)
      .map((row) => ({ ...row })),
  };
}

export function traceBy(state, query, options) {
  // Do not collapse distinct nodes that happen to share a supplier or lot.
  return resolve(state, query)
    .map((id) => trace(state, id, options))
    .filter(Boolean);
}
