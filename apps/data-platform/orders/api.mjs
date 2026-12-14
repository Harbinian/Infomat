import { createReadGateway } from '../inventory/api.mjs';
import { isTime } from '../inventory/store.mjs';
import { symbol } from '../projections/cdm.mjs';
import { verifyLock } from './contracts/version.mjs';

const { openapi: document } = verifyLock();
function respond(view, grant, op, params, traceId, _sign, fail) {
  const { revision, mode, asOf } = view;
  const meta = { traceId, contract: document.info.version, revision, mode, asOf };
  const { ledger, at, orderId, lineId } = params;
  if (
    !symbol(ledger) ||
    (op !== 'changes' && (!symbol(orderId) || !symbol(lineId))) ||
    (op === 'history' && (!isTime(at) || at.startsWith('0000')))
  )
    fail(400);
  if (!grant.allows({ category: ledger })) fail(404);
  if (op !== 'changes') {
    const item = view.get(params);
    if (!item) fail(404);
    return { meta, item };
  }
  const after = Number(params.after),
    limit = Number(params.limit ?? 30);
  if (!/^(0|[1-9][0-9]*)$/.test(params.after) || !Number.isSafeInteger(after)) fail(400);
  const rows = view.changes(ledger);
  if (after > (rows.at(-1)?.position ?? 0)) fail(409);
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const i = Math.floor((lo + hi) / 2);
    if (rows[i].position <= after) lo = i + 1;
    else hi = i;
  }
  const changes = rows.slice(lo, lo + limit);
  return { meta, changes, next: changes.at(-1)?.position ?? after, more: lo + changes.length < rows.length };
}
export const createOrderServer = (options) => createReadGateway(options, { document, respond });
