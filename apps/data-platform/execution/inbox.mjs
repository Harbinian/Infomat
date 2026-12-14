import { join } from 'node:path';
import { openLedger } from '../inventory/ledger.mjs';
import { hash } from '../projections/journal.mjs';
import { check, quantity, symbol, envelope } from '../projections/cdm.mjs';

// Local FIFO with a separate receipt after the read-model commit.
// A restart in between reuses the original packet identity.
export function openInbox({ root, scope, capacity, commit, expectedHead, hasBatch }) {
  check(quantity(capacity) && capacity, 'CAPACITY');
  const journal = openLedger(join(root, 'inbox'), expectedHead);
  const known = new Map(),
    pending = new Map(),
    stamp = hash(scope);
  let queued = 0,
    closed = false;
  function apply(record) {
    check(record.stamp === stamp, 'SCOPE');
    if (record.action === 'queue') {
      const { batch, events } = record.packet;
      known.set(batch, hash(events));
      pending.set(batch, record.packet);
      queued += events.length;
    } else {
      check(
        record.action === 'ack' && pending.has(record.batch) && hasBatch(pending.get(record.batch)),
        'RECEIPT'
      );
      queued -= pending.get(record.batch).events.length;
      pending.delete(record.batch);
    }
  }
  for (const r of journal.records()) apply(r);
  const queueState = () => ({ queued, packets: pending.size, head: journal.head() });
  function enqueue({ batch, events }) {
    check(!closed, 'CLOSED');
    check(symbol(batch) && Array.isArray(events) && events.length, 'PACKET');
    if (known.has(batch)) {
      check(known.get(batch) === hash(events), 'BATCH_CONFLICT');
      return { duplicate: true, ...queueState() };
    }
    check(queued + events.length <= capacity, 'BACKPRESSURE');
    for (const e of events) envelope(e);
    const packet = JSON.parse(JSON.stringify({ batch, events }));
    const record = { action: 'queue', stamp, packet };
    journal.append(record);
    apply(record);
    return { duplicate: false, ...queueState() };
  }
  function drain() {
    check(!closed, 'CLOSED');
    const next = pending.values().next().value;
    if (!next) return null;
    const result = commit(next);
    check(hasBatch(next), 'RECEIPT');
    const record = { action: 'ack', stamp, batch: next.batch };
    journal.append(record);
    apply(record);
    return result;
  }
  return {
    enqueue,
    drain,
    queueState,
    stop: () => {
      closed = true;
    },
  };
}
