import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { check, envelope } from './cdm.mjs';

export const genesis = '0'.repeat(64);

function canonical(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonical);
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])])
  );
}

export const hash = (value) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');

export function chain(events, previous, policyDigest) {
  return events.map((event) => {
    const entry = { event, previous, policyDigest };
    previous = hash(entry);
    return { ...entry, digest: previous };
  });
}

export function verifyJournal(records, expectedHead) {
  check(Array.isArray(records), 'INTEGRITY');
  const ids = new Set();
  let head = genesis,
    at = null;
  for (const [i, entry] of records.entries()) {
    check(entry && typeof entry === 'object' && Object.keys(entry).length === 4, 'INTEGRITY');
    const { event, previous, policyDigest, digest } = entry;
    check(
      previous === head &&
        policyDigest === records[0].policyDigest &&
        /^[0-9a-f]{64}$/.test(policyDigest) &&
        digest === hash({ event, previous, policyDigest }),
      'INTEGRITY'
    );
    envelope(event);
    check(event.seq === i + 1 && !ids.has(event.id) && (!at || event.at >= at), 'INTEGRITY');
    ids.add(event.id);
    head = digest;
    at = event.at;
  }
  check(expectedHead === undefined || expectedHead === head, 'INTEGRITY');
  return { seq: records.length, at, head };
}

// Single-writer local rehearsal only. Each line is one committed batch. A partial
// line after a failed write blocks recovery instead of accepting a shorter tail.
export function fileJournal(path) {
  function read() {
    if (!existsSync(path)) return [];
    const body = readFileSync(path, 'utf8');
    check(body.endsWith('\n'), 'INTEGRITY');
    const records = [];
    for (const line of body.slice(0, -1).split('\n')) {
      let batch;
      try {
        batch = JSON.parse(line);
      } catch {
        check(false, 'INTEGRITY');
      }
      check(Array.isArray(batch) && batch.length, 'INTEGRITY');
      for (const row of batch) records.push(row);
    }
    return records;
  }
  return {
    read,
    append(batch, previous) {
      const current = read();
      verifyJournal(current, previous);
      check(batch.length && batch[0].previous === previous, 'INTEGRITY');
      appendFileSync(path, JSON.stringify(batch) + '\n', { encoding: 'utf8', flush: true, mode: 0o600 });
    },
  };
}
