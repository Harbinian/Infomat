// Isolated, single writer. The input journal includes the reorder buffer so gaps survive a restart.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { openLedger } from '../inventory/ledger.mjs';
import { isTime, isTrace, hash as digestRecord } from '../inventory/store.mjs';
import { hash } from '../projections/journal.mjs';
import { check, quantity, symbol } from '../projections/cdm.mjs';
import { createBook } from './book.mjs';

export function openOrders({ root, materials, expectedHead, now = Date.now }) {
  materials = structuredClone(materials);
  const book = createBook({ materials });
  const journal = openLedger(join(root, 'orders'), expectedHead);
  const policy = hash(['orders-v1', materials]);
  const pending = new Map(),
    events = new Map(),
    batches = new Map(),
    seen = new Map();
  const streams = new Map(),
    dead = [],
    acceptedEvents = new Map();
  let position = 0,
    lastSeen = null,
    asOf = null,
    revision = null;
  function apply(record, head) {
    check(record.policy === policy, 'MAPPING_VERSION');
    const { batch, traceId, editions, at } = record;
    const alerts = [],
      rejected = [];
    let duplicates = 0,
      accepted = 0;
    for (const event of editions) {
      if (event.seq <= position || pending.has(event.seq)) {
        duplicates++;
        continue;
      }
      pending.set(event.seq, { event, traceId, packet: batch });
    }
    while (pending.has(position + 1)) {
      const capture = pending.get(++position);
      const { event } = capture;
      pending.delete(position);
      const { seq, id, batch: _origin, ...content } = event;
      const fingerprint = hash(content);
      events.set(seq, event);
      try {
        if (seen.has(id)) {
          check(seen.get(id) === fingerprint, 'EVENT_CONFLICT');
          duplicates++;
          continue;
        }
        if (symbol(id)) seen.set(id, fingerprint);
        const row = Object.freeze(book.apply(event));
        acceptedEvents.set(id, { ...capture, code: row.code });
        if (!streams.has(row.ledger)) streams.set(row.ledger, []);
        streams.get(row.ledger).push(row);
        accepted++;
      } catch (e) {
        if (!/^[A-Z_]+$/.test(e.code ?? '')) throw e;
        const ticket = {
          position,
          reason: e.code,
          traceId: capture.traceId,
          packet: capture.packet,
          digest: hash(event),
        };
        rejected.push(ticket);
        dead.push(ticket);
      }
    }
    if (pending.size) alerts.push({ code: 'GAP', next: position + 1 });
    if (rejected.length) alerts.push({ code: 'QUARANTINE', count: rejected.length });
    asOf = at;
    revision = head;
    const receipt = { revision, traceId, position, accepted, duplicates, dead: rejected, alerts };
    batches.set(batch, { digest: hash(editions), receipt });
    return structuredClone(receipt);
  }
  for (const record of journal.records()) apply(record, digestRecord({ previous: revision, record }));

  function accept({ batch, editions, traceId = randomUUID() }) {
    check(symbol(batch) && Array.isArray(editions) && editions.length && isTrace(traceId), 'PACKET');
    const old = batches.get(batch);
    if (old) {
      check(old.digest === hash(editions), 'PACKET_CONFLICT');
      return structuredClone(old.receipt);
    }
    const incoming = new Map();
    for (const e of editions) {
      check(quantity(e?.seq) && e.seq > 0, 'POSITION');
      const prior = events.get(e.seq) ?? pending.get(e.seq)?.event ?? incoming.get(e.seq);
      check(!prior || hash(prior) === hash(e), 'POSITION_CONFLICT');
      incoming.set(e.seq, e);
    }
    const at = new Date(now()).toISOString();
    const record = { at, batch, traceId, policy, editions: JSON.parse(JSON.stringify(editions)) };
    const receipt = apply(record, journal.append(record));
    if (receipt.accepted) lastSeen = now();
    return receipt;
  }
  function read() {
    if (!position) return null;
    const age = lastSeen === null ? Infinity : now() - lastSeen;
    const mode = !pending.size && age >= 0 && age < 60000 ? 'current' : 'snapshot';
    const counts = new Map([...streams].map(([key, rows]) => [key, rows.length]));
    return {
      mode,
      asOf,
      revision,
      position,
      ...book.bounded(position),
      epoch: () => policy,
      changes: (ledger) => streams.get(ledger)?.slice(0, counts.get(ledger) ?? 0) ?? [],
    };
  }
  function replay({ batch, from, to }) {
    check(
      batch !== undefined
        ? symbol(batch) && from === undefined && to === undefined
        : isTime(from) && isTime(to) && !from.startsWith('0000') && !to.startsWith('0000') && from < to,
      'REPLAY'
    );
    const matching = [];
    for (const { event } of acceptedEvents.values()) {
      if (batch !== undefined ? event.batch === batch : event.at >= from && event.at < to)
        matching.push(event);
    }
    check(batch === undefined || matching.length, 'REPLAY');
    return structuredClone(matching);
  }
  function evidence(id) {
    const entry = acceptedEvents.get(id);
    if (!entry) return null;
    const { event, traceId, packet, code } = entry;
    const mapping = materials.find((m) => m.ledger === event.ledger && m.code === code).evidence;
    return { packet, traceId, mapping, position: event.seq, batch: event.batch, digest: hash(event), policy };
  }
  return {
    accept,
    read,
    replay,
    evidence,
    epoch: () => policy,
    heartbeat: (ok) => {
      lastSeen = ok ? now() : null;
    },
    state: () => ({
      position,
      pending: pending.size,
      revision,
      quarantined: dead.length,
      mode: read()?.mode,
    }),
    deadLetters: () => structuredClone(dead),
    verifyPosition: ({ seq, revision }) => batches.get('source-' + seq)?.receipt.revision === revision,
  };
}
