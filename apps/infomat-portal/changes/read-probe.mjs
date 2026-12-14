// Optional preflight only. The caller supplies a dedicated gateway and an approved list.
import { randomUUID } from 'node:crypto';
import { checkValue } from './gateway.mjs';
import { ChangeError, nonempty } from './security.mjs';

const shape = (value, keys) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const literal = (value, max) =>
  nonempty(value, max) &&
  value === value.trim() &&
  value.isWellFormed() &&
  !/[*?%[\]]|^_+$/u.test(value.normalize('NFKC'));

function fail(code) {
  const error = new ChangeError(code === 'INVALID_READ_PROBES' ? 500 : 502, code);
  delete error.stack;
  throw error;
}

function targets(catalog, probes) {
  if (
    !Array.isArray(probes) ||
    probes.length < 1 ||
    probes.length > 20 ||
    !nonempty(catalog?.version, 256) ||
    !Array.isArray(catalog.tables)
  )
    fail('INVALID_READ_PROBES');
  const result = [],
    seen = new Set();
  for (const probe of probes) {
    if (!shape(probe, ['table', 'record_id'])) fail('INVALID_READ_PROBES');
    const { table, record_id } = probe;
    const pair = JSON.stringify([table, record_id]);
    const matches = catalog.tables.filter((item) => item.id === table);
    if (
      !literal(table, 128) ||
      !literal(record_id, 256) ||
      seen.has(pair) ||
      matches.length !== 1 ||
      !Array.isArray(matches[0].fields) ||
      !matches[0].fields.length
    )
      fail('INVALID_READ_PROBES');
    seen.add(pair);
    result.push({ table: matches[0], record_id });
  }
  return result;
}

function verifySnapshot(gateway, catalog, table, record_id, actor, raw, visible, label) {
  const keys = table.fields.map((f) => f.id);
  if (
    !shape(raw, ['record_id', 'row_version', 'values']) ||
    raw.record_id !== record_id ||
    !nonempty(raw.row_version, 256) ||
    !shape(raw.values, keys) ||
    !shape(visible, ['record_id', 'row_version', 'values', 'snapshot_token']) ||
    visible.record_id !== record_id ||
    visible.row_version !== raw.row_version ||
    !shape(visible.values, keys)
  ) {
    fail('READ_PROBE_SNAPSHOT_FAILED');
  }
  const extraLabel = label.replaceAll(table.name, '').replaceAll(record_id, '');
  for (const field of table.fields) {
    const value = raw.values[field.id];
    if (value !== null) checkValue(catalog, field, value);
    if (field.sensitive && value !== null && value !== '' && extraLabel.includes(String(value))) {
      fail('READ_PROBE_SNAPSHOT_FAILED');
    }
    if (visible.values[field.id] !== (field.sensitive ? '••••' : value)) fail('READ_PROBE_SNAPSHOT_FAILED');
  }
  // Decode once. The token covers the full snapshot and binds its table, row, version and principal.
  const first = table.fields[0].id;
  const original = gateway.original(
    actor,
    {
      table: table.id,
      record_id,
      field: first,
      snapshot_token: visible.snapshot_token,
    },
    catalog.version
  );
  if (original.row_version !== raw.row_version || original.before_value !== raw.values[first])
    fail('READ_PROBE_SNAPSHOT_FAILED');
}

export async function probeRecords(gateway, catalog, probes) {
  let planned;
  try {
    planned = targets(catalog, probes);
  } catch {
    fail('INVALID_READ_PROBES');
  }
  const counts = { records: 0, fields: 0, masked_fields: 0 };
  let phase = 'READ_PROBE_UNAVAILABLE';
  try {
    gateway.invalidate();
    for (const { table, record_id } of planned) {
      const trace = randomUUID();
      phase = 'READ_PROBE_UNAVAILABLE';
      const page = await gateway.cached(
        'records',
        { table: table.id, q: record_id, page: 1, size: 1 },
        trace
      );
      phase = 'READ_PROBE_LOOKUP_FAILED';
      if (
        !shape(page, ['items', 'total']) ||
        page.total !== 1 ||
        !Array.isArray(page.items) ||
        page.items.length !== 1 ||
        !shape(page.items[0], ['record_id', 'label']) ||
        page.items[0].record_id !== record_id ||
        !nonempty(page.items[0].label, Infinity)
      )
        fail(phase);
      phase = 'READ_PROBE_UNAVAILABLE';
      const raw = await gateway.cached('snapshot', { table: table.id, record_id }, trace);
      phase = 'READ_PROBE_SNAPSHOT_FAILED';
      const actor = { id: randomUUID() };
      const visible = await gateway.snapshot(actor, table, record_id, trace, catalog.version);
      verifySnapshot(gateway, catalog, table, record_id, actor, raw, visible, page.items[0].label);
      counts.records++;
      counts.fields += table.fields.length;
      counts.masked_fields += table.fields.filter((field) => field.sensitive).length;
    }
    return counts;
  } catch {
    // Upstream errors may include URLs, identifiers or payload fragments. Do not propagate them.
    fail(phase);
  } finally {
    try {
      gateway.invalidate();
    } catch {
      fail('READ_PROBE_UNAVAILABLE');
    }
  }
}
