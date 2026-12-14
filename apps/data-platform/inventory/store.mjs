// Writer side. Append versions, their outbox events and quarantine receipts in one commit.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { digest } from '../catalog.mjs';
import { openLedger } from './ledger.mjs';
import { normalizeEdition, buildCrosswalk } from './source.mjs';

export const hash = (value) => digest(JSON.stringify(value));
// Object property order is a transport detail. Row/column and event order remains significant.
const inputDigest = (value) =>
  digest(
    JSON.stringify(value, (_, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, v[k]])
          )
        : v
    ) ?? 'undefined'
  );
export const isTrace = (id) =>
  typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
export const isTime = (t) =>
  typeof t === 'string' &&
  Number.isFinite(Date.parse(t)) &&
  new Date(t).toISOString() === t &&
  t.length === 24;
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const order = (a, b) => (a.code < b.code ? -1 : a.code === b.code ? 0 : 1);
const origin = 'mdm-3000/inventory';

function committed(event) {
  Object.freeze(event.item);
  return Object.freeze(event);
}

export function openInventory({ root, units, expectedHead, now = Date.now, maxAgeMs = 60000 }) {
  if (!Array.isArray(units) || !units.length || !units.every((u) => typeof u === 'string' && u.trim()))
    fail('UNIT_POLICY');
  const clock = typeof now === 'function' ? now : Date.now;
  const dictionary = [...units];
  const log = openLedger(join(root, 'commits'), expectedHead);
  const history = log.records(),
    batches = new Map(),
    identities = new Map(),
    latest = new Map(),
    epochs = new Map();
  const events = [],
    dead = new Map();
  let lastSeen = null,
    projection,
    crosswalk = buildCrosswalk([], []);
  function apply(record, revision) {
    const { batch, at, links, changes, rejected, duplicates, fingerprint } = record;
    for (const change of changes) {
      const { item } = change.notification;
      const old = latest.get(item.code);
      const prior = old?.notification.item.category;
      if (prior && prior !== item.category) epochs.set(prior, (epochs.get(prior) ?? 0) + 1);
      identities.set(change.sourceId, change.inputHash);
      latest.set(item.code, change);
      events.push(committed(change.notification));
    }
    if (record.resolved) dead.delete(record.resolved);
    for (const issue of rejected) dead.set(issue.ticket, issue);
    const items = Object.freeze([...latest.values()].map((c) => c.notification.item).sort(order));
    const index = new Map(items.map((i) => [i.code, i]));
    const grants = new Map(epochs);
    crosswalk = buildCrosswalk(items, links);
    projection = Object.freeze({
      revision,
      asOf: at,
      items,
      events: Object.freeze([...events]),
      get: (code) => index.get(code),
      epoch: (category) => grants.get(category) ?? 0,
    });
    const alerts = rejected.length ? [{ code: 'DEAD_LETTERS', count: rejected.length }] : [];
    let delayed = 0;
    for (const c of changes) {
      const age = Date.parse(at) - Date.parse(c.publishedAt);
      if (age >= maxAgeMs || age < -1000) delayed++;
    }
    if (delayed) alerts.push({ code: 'SOURCE_DELAY', count: delayed });
    const receipt = {
      batch,
      asOf: at,
      revision,
      accepted: changes.length,
      duplicates,
      dead: rejected,
      traceId: record.traceId,
      alerts,
    };
    batches.set(batch, { fingerprint, receipt });
    return structuredClone(receipt);
  }
  let previous = null;
  for (const record of history) {
    previous = hash({ previous, record });
    apply(record, previous);
  }
  function accept({ batch, editions, links, traceId = randomUUID(), retry }) {
    if (
      typeof batch !== 'string' ||
      !/^[a-zA-Z0-9_.-]{1,100}$/.test(batch) ||
      !Array.isArray(editions) ||
      !isTrace(traceId)
    )
      fail('INVALID_ENVELOPE');
    const fingerprint = inputDigest({ editions, links, retry });
    const prior = batches.get(batch);
    if (prior) {
      if (prior.fingerprint !== fingerprint) fail('BATCH_CONFLICT');
      return structuredClone(prior.receipt);
    }
    if (retry !== undefined && (!dead.has(retry) || editions.length !== 1 || links !== undefined))
      fail('INVALID_RETRY');
    const at = new Date(Math.max(clock(), projection ? Date.parse(projection.asOf) + 1 : 0)).toISOString();
    const pending = new Map(latest),
      seen = new Map(identities),
      changes = [],
      rejected = [];
    let duplicates = 0;
    for (const [position, source] of editions.entries()) {
      const inputHash = inputDigest(source);
      try {
        const { id, previousEditionId, publishedAt, item: body } = normalizeEdition(source, dictionary);
        if (retry && dead.get(retry).inputHash !== inputHash) fail('INVENTORY_RETRY_MISMATCH');
        if (seen.has(id)) {
          if (seen.get(id) !== inputHash) fail('INVENTORY_ID_CONFLICT');
          duplicates++;
          continue;
        }
        const prior = pending.get(body.code);
        if (
          (prior?.sourceId ?? null) !== previousEditionId ||
          body.version !== (prior?.notification.item.version ?? 0) + 1
        )
          fail('INVENTORY_GAP');
        const kind = !prior
          ? 'created'
          : prior.notification.item.status === 'enabled' && body.status === 'disabled'
            ? 'disabled'
            : 'changed';
        const notification = {
          contract: '1.0.0',
          traceId,
          eventId: hash([origin, id]),
          kind,
          item: { ...body, updatedAt: at },
        };
        const change = { sourceId: id, previousEditionId, publishedAt, inputHash, position, notification };
        pending.set(body.code, change);
        seen.set(id, inputHash);
        changes.push(change);
      } catch (error) {
        if (!/^INVENTORY_[A-Z_]+$/.test(error.code ?? '')) throw error;
        rejected.push({
          ticket: hash([batch, position, inputHash]),
          batch,
          position,
          inputHash,
          reason: error.code,
          traceId,
        });
      }
    }
    const candidates = [...pending.values()].map((c) => c.notification.item);
    let valid = crosswalk;
    if (links !== undefined) {
      try {
        valid = buildCrosswalk(candidates, links);
      } catch (error) {
        if (!/^INVENTORY_[A-Z_]+$/.test(error.code ?? '')) throw error;
        const inputHash = inputDigest(links);
        rejected.push({
          ticket: hash([batch, 'links', inputHash]),
          batch,
          position: 'links',
          inputHash,
          reason: error.code,
          traceId,
        });
      }
    }
    const record = {
      format: 1,
      batch,
      at,
      traceId,
      fingerprint,
      changes,
      duplicates,
      rejected,
      links: valid.links,
      unitPolicy: hash(dictionary),
      resolved: retry && !rejected.length ? retry : null,
    };
    const revision = log.append(record);
    history.push(record);
    const receipt = apply(record, revision);
    if (receipt.alerts.some((a) => a.code === 'SOURCE_DELAY')) lastSeen = null;
    else if (changes.length && !retry) lastSeen = clock();
    return receipt;
  }
  function read() {
    if (!projection) return null;
    const age = lastSeen === null ? Infinity : clock() - lastSeen;
    return { ...projection, mode: age >= 0 && age < maxAgeMs ? 'current' : 'snapshot' };
  }
  function replay({ batch, from, to }) {
    if (
      batch !== undefined
        ? !batches.has(batch) || from !== undefined || to !== undefined
        : !isTime(from) || !isTime(to) || from > to
    )
      fail('INVALID_REPLAY');
    const selected = history.filter((r) =>
      batch !== undefined ? r.batch === batch : r.at >= from && r.at <= to
    );
    const events = selected.flatMap((r) => r.changes.map((c) => c.notification));
    const items = [...new Map(events.map((e) => [e.item.code, e.item])).values()].sort(order);
    return structuredClone({ batches: selected.map((r) => r.batch), items, events });
  }
  function evidence(eventId) {
    for (const record of history) {
      const change = record.changes.find((c) => c.notification.eventId === eventId);
      if (change) {
        const { notification, ...source } = change;
        return {
          ...source,
          origin,
          batch: record.batch,
          traceId: record.traceId,
          unitPolicy: record.unitPolicy,
          updatedAt: notification.item.updatedAt,
          revision: batches.get(record.batch).receipt.revision,
        };
      }
    }
    return null;
  }
  return {
    read,
    accept,
    replay,
    evidence,
    crosswalk: () => crosswalk,
    verifyPosition: ({ seq, revision }) =>
      !!revision && batches.get('source-' + seq)?.receipt.revision === revision,
    heartbeat: (ok) => {
      lastSeen = ok ? clock() : null;
    },
    deadLetters: () => structuredClone([...dead.values()]),
  };
}
