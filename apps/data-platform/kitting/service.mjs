import { verifyContract } from '../domains/contract.mjs';
import { serveDomain } from '../domains/host.mjs';
import { check, symbol } from '../projections/cdm.mjs';
import { toScaled } from '../orders/book.mjs';
import { createKitting } from './model.mjs';
import { hash } from '../projections/journal.mjs';

const contract = verifyContract(
  new URL('./contracts/', import.meta.url),
  'd1ebe6d9006968b04d8a2742eadbc65d23dd90ceee140f741867b841cdd9df54'
);
function lookup(view, op, q, fail) {
  const lines = op === 'line' ? [q.line] : q.lines.split(',');
  if (lines.length > 100 || !lines.every(symbol) || new Set(lines).size !== lines.length) fail(400);
  const items = lines.map((line) => view.get(line));
  if (items.some((item) => !item)) fail(404);
  return op === 'line' ? { item: items[0] } : { items };
}
const amounts = ['required', 'reserved', 'stock', 'inbound', 'short'];
function flatten(components) {
  const totals = {};
  for (const [code, values] of components) {
    const suffix = hash(code).slice(0, 40);
    for (const field of amounts) totals[field + suffix] = values[field];
  }
  return totals;
}
export function componentControl(groups) {
  const components = new Map();
  for (const g of groups) {
    check(g.code && !components.has(g.code), 'SCOPE');
    components.set(g.code, Object.fromEntries(amounts.map((field) => [field, toScaled(g[field])])));
  }
  return flatten(components);
}
function summary(view) {
  const rows = view.rows(),
    components = new Map();
  for (const row of rows) {
    check(row.status !== 'unknown', 'INCOMPLETE');
    for (const item of row.items) {
      if (!components.has(item.code)) components.set(item.code, {});
      const values = components.get(item.code);
      for (const field of amounts) values[field] = (values[field] ?? 0) + toScaled(item[field]);
    }
  }
  return { rows: rows.length, totals: flatten(components) };
}

export function createKittingPilot({ ledger, warehouse, root, expectedHead, maxAgeMs }) {
  const scope = { ledger, warehouse };
  return serveDomain({
    root,
    scope,
    expectedHead,
    contract,
    maxAgeMs,
    create: () => createKitting(scope),
    lookup,
    summary,
  });
}
