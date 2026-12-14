import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { once } from 'node:events';
import { createJournal } from '../gateway.mjs';
import { createAccess } from '../inventory/api.mjs';
import { sourcePump } from '../inventory/delivery.mjs';
import { check, symbol } from '../projections/cdm.mjs';
import { createOrderServer } from './api.mjs';
import { openOrders } from './feed.mjs';
import { createOrderClient } from './client.mjs';
import { orderChecks } from './reconcile.mjs';

// All adapters and ledger grants are supplied by the trusted, isolated host.
export async function createOrderPilot({
  root,
  materials,
  pull,
  summary,
  report = () => {},
  expectedHead,
  syncMs = 10000,
  checkMs = 300000,
}) {
  check(
    [pull, summary, report].every((f) => typeof f === 'function') &&
      [syncMs, checkMs].every((n) => Number.isInteger(n) && n > 0 && n < 2147483648),
    'CONFIG'
  );
  const feed = openOrders({ root, materials, expectedHead });
  const api = createJournal(join(root, 'api')),
    ops = createJournal(join(root, 'operations'));
  const observe = async (kind, e) => {
    const event = { kind, ...e };
    ops.audit(event);
    return report(event);
  };
  const pump = sourcePump({
    root,
    accept: feed.accept,
    heartbeat: feed.heartbeat,
    verifyPosition: feed.verifyPosition,
    report: (e) => observe('source', e),
    pull: async (after) => {
      const packet = await pull(after);
      return packet === null ? null : { seq: packet.seq, editions: packet.events };
    },
  });
  const checks = orderChecks({ feed, summary, intervalMs: checkMs, report: (e) => observe('check', e) });
  const access = createAccess(),
    grants = new Map();
  const server = createOrderServer({ access, read: feed.read, audit: api.audit });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  let closed = false,
    active = false;
  function connect({ app, ledgers, limit, key = randomBytes(32).toString('hex') }) {
    check(!closed && Array.isArray(ledgers) && ledgers.every(symbol), 'GRANT');
    const grant = access.grant({ app, categories: ledgers, key, limit }, feed);
    const client = createOrderClient({ origin, key: () => key });
    const stop = () => {
      if (grants.get(app)?.grant !== grant) return;
      access.revoke(app);
      grants.delete(app);
    };
    grants.set(app, { stop, grant });
    return { client, stop };
  }
  function start() {
    check(!closed, 'CLOSED');
    if (active) return;
    active = true;
    pump.start(syncMs, () => feed.heartbeat(false));
    checks.start();
  }
  async function close() {
    if (closed) return;
    closed = true;
    pump.stop();
    for (const { stop } of grants.values()) stop();
    await checks.stop();
    const stopped = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await stopped;
  }
  return {
    origin,
    connect,
    start,
    close,
    check: () => {
      check(!closed, 'CLOSED');
      return checks.run();
    },
    capture: () => {
      check(!closed, 'CLOSED');
      return pump.run();
    },
    evidence: feed.evidence,
    replay: feed.replay,
    deadLetters: feed.deadLetters,
    state: () => ({
      ...feed.state(),
      checks: checks.state(),
      closed,
      apiHead: api.head(),
      apiFile: api.file,
      opsHead: ops.head(),
      opsFile: ops.file,
    }),
  };
}
