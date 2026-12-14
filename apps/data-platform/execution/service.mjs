import { verifyContract } from '../domains/contract.mjs';
import { serveDomain } from '../domains/host.mjs';
import { symbol } from '../projections/cdm.mjs';
import { toScaled } from '../orders/book.mjs';
import { createExecution } from './model.mjs';
import { openInbox } from './inbox.mjs';

const contract = verifyContract(
  new URL('./contracts/', import.meta.url),
  '7b722e4efffad990dc33f339dba6e1e5bfcdfd61e0fe951203999217b13d218b'
);
function lookup(view, op, q, fail) {
  if (!symbol(op === 'order' ? q.line : q.resourceId)) fail(400);
  const item = view.get(op, q);
  if (!item) fail(404);
  return { item };
}
function summary(view) {
  const { orders, resources, resourceEvents } = view.rows();
  const totals = {
    planned: 0,
    actual: 0,
    scrap: 0,
    reports: 0,
    transfers: 0,
    resources: resources.length,
    resourceEvents,
  };
  for (const item of orders) {
    for (const k of ['planned', 'actual', 'scrap']) totals[k] += toScaled(item[k]);
    totals.reports += item.reports.length;
    totals.transfers += item.transfers.length;
  }
  return { rows: orders.length, totals };
}

export async function createExecutionPilot({
  ledger,
  workshop,
  root,
  capacity = 4096,
  queueCapacity = capacity,
  expectedHead,
  expectedQueueHead,
}) {
  const scope = { ledger, workshop };
  const host = await serveDomain({
    root,
    scope,
    expectedHead,
    contract,
    capacity,
    maxAgeMs: 10000,
    create: () => createExecution({ ...scope, capacity }),
    lookup,
    summary,
  });
  try {
    const inbox = openInbox({
      root,
      scope,
      capacity: queueCapacity,
      commit: host.commit,
      hasBatch: host.hasBatch,
      expectedHead: expectedQueueHead,
    });
    return {
      ...host,
      enqueue: inbox.enqueue,
      drain: inbox.drain,
      queueState: inbox.queueState,
      close: async () => {
        inbox.stop();
        await host.close();
      },
    };
  } catch (error) {
    await host.close();
    throw error;
  }
}
