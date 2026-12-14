import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { createJournal } from '../gateway.mjs';
import { createAccess, createSupply } from './api.mjs';
import { openInventory } from './store.mjs';
import { sourcePump, subscription } from './delivery.mjs';
import { scheduleReconciliation } from './reconcile.mjs';
import { createInventoryClient } from './client.mjs';

// The host is trusted. Each adapter is injected explicitly: no live defaults or automatic SQL fallback.
export async function createPilot({
  root,
  units,
  pull,
  summary,
  report = () => {},
  syncMs = 10000,
  checkMs = 300000,
  expectedHead,
}) {
  if (
    typeof pull !== 'function' ||
    typeof summary !== 'function' ||
    typeof report !== 'function' ||
    ![syncMs, checkMs].every((n) => Number.isInteger(n) && n > 0 && n <= 2147483647)
  )
    throw new Error('请核对采集、对账和报告入口。');
  const store = openInventory({ root, units, expectedHead });
  const audit = createJournal(join(root, 'api'));
  const operations = createJournal(join(root, 'operations'));
  const observe = async (action, event) => {
    const entry = { action, ...event };
    operations.audit(entry);
    await report(entry);
  };
  const pump = sourcePump({
    root,
    pull,
    accept: store.accept,
    heartbeat: store.heartbeat,
    verifyPosition: store.verifyPosition,
    report: (r) => observe('ingest', r),
  });
  const checks = scheduleReconciliation({
    source: summary,
    intervalMs: checkMs,
    report: (e) => observe('reconcile', e),
    read: () => {
      const view = store.read();
      if (view?.mode !== 'current') throw new Error('最新批次不可用。');
      const enabled = view.items.filter((i) => i.status === 'enabled').length;
      return { rows: view.items.length, totals: { enabled, disabled: view.items.length - enabled } };
    },
  });
  const access = createAccess();
  const server = createSupply({ access, read: store.read, audit: audit.audit });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const apps = new Map();
  let started = false,
    closed = false;
  function failed() {
    store.heartbeat(false);
    operations.audit({ action: 'failure', at: new Date().toISOString(), error: 'WORKER_FAILED' });
  }
  function connect({ app, categories, limit, receive }) {
    if (
      closed ||
      store.read()?.mode !== 'current' ||
      (receive !== undefined && typeof receive !== 'function')
    )
      throw new Error('请核对来源时效与订阅处理。');
    apps.get(app)?.stop();
    const key = randomBytes(32).toString('hex');
    const grantId = access.grant({ app, key, categories, limit }, store.read());
    const client = createInventoryClient({ origin, key: () => key });
    const queue =
      receive &&
      subscription({
        root,
        app,
        grantId,
        read: store.read,
        authorize: access.authorize,
        deliver: receive,
        audit: (r) => observe('deliver', r),
      });
    const stop = () => {
      if (apps.get(app)?.grantId !== grantId) return;
      access.revoke(app);
      client.invalidate();
      queue?.stop();
      apps.delete(app);
    };
    const start = () =>
      queue?.start(syncMs, () => {
        // An unavailable source suspends delivery. A revoked category requires a new application grant.
        try {
          access.authorize(app, store.read());
        } catch {
          stop();
        }
        operations.audit({ action: 'suspended', app, at: new Date().toISOString() });
      });
    apps.set(app, { grantId, start, stop });
    if (started) start();
    return { client, stop };
  }
  function start() {
    if (started || closed) return;
    started = true;
    pump.start(syncMs, failed);
    checks.start();
    for (const instance of apps.values()) instance.start();
  }
  async function close() {
    if (closed) return;
    closed = true;
    for (const instance of apps.values()) instance.stop();
    pump.stop();
    await checks.stop();
    const done = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await done;
  }
  return {
    capture: pump.run,
    connect,
    start,
    close,
    check: checks.run,
    deadLetters: store.deadLetters,
    state: () => ({
      revision: store.read()?.revision,
      mode: store.read()?.mode,
      apiHead: audit.head(),
      operationsHead: operations.head(),
      checks: checks.state(),
      closed,
    }),
  };
}
