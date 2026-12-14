import { verifyContract } from '../domains/contract.mjs';
import { serveDomain } from '../domains/host.mjs';
import { text } from '../projections/cdm.mjs';
import { createTraceability } from './model.mjs';

const contract = verifyContract(
  new URL('./contracts/', import.meta.url),
  '01563798b24ec92d5eff8e85beedbe33eb57b162d65aa855b415ef068b53cdc7'
);
function lookup(view, op, q, fail) {
  const field = op === 'supplier' ? 'supplierId' : op;
  if (!text(q[field], 128)) fail(400);
  const items = view.get(op, { [field]: q[field] });
  if (!items.length) fail(404);
  return { items };
}
function summary(view) {
  const { nodes, edges, inspections, corrections } = view.rows();
  return { rows: nodes, totals: { edges, inspections, corrections } };
}

export function createTracePilot({ root, ledger, workshop, expectedHead, capacity = 4096 }) {
  const scope = { ledger, workshop };
  return serveDomain({
    root,
    scope,
    expectedHead,
    contract,
    capacity,
    create: () => createTraceability({ ...scope, capacity }),
    lookup,
    summary,
  });
}
