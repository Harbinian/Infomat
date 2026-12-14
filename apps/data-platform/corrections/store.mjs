// Local simulation only. A commit always contains the new row and the matching receipt.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

export class RequestError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

export const identifier = (value) =>
  typeof value === 'string' && /^[\w.:-]{1,160}$/.test(value) && value !== '.' && value !== '..';
const text = (value) =>
  typeof value === 'string' && value.trim() && value.length <= 256 && !/[\x00-\x1f]/.test(value);
const scalar = (value) => value === null || typeof value === 'string' || Number.isFinite(value);
const attributes = ['operator_id', 'table', 'field', 'record_id', 'row_version', 'catalog_version'];
const envelope = [
  'idempotency_key',
  'ticket_id',
  'trace_id',
  ...attributes,
  'before_value',
  'after_value',
  'window_end',
];

function fingerprint(command, key, trace) {
  if (
    !command ||
    typeof command !== 'object' ||
    Array.isArray(command) ||
    Object.keys(command).length !== envelope.length ||
    !envelope.every((k) => Object.hasOwn(command, k)) ||
    !identifier(key) ||
    key !== command.idempotency_key ||
    trace !== command.trace_id ||
    !identifier(command.ticket_id) ||
    !attributes.every((k) => text(command[k])) ||
    !Number.isSafeInteger(command.window_end) ||
    command.window_end <= 0 ||
    !scalar(command.before_value) ||
    !scalar(command.after_value)
  ) {
    throw new RequestError(400, 'INVALID_COMMAND');
  }
  return createHash('sha256')
    .update(JSON.stringify(envelope.map((k) => command[k])))
    .digest('hex');
}

function validDate(value) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}

function validValue(field, value, enums) {
  const { data_type, enum_ref, min, max } = field;
  const member = (v) =>
    typeof v === 'string' &&
    Object.hasOwn(enums, enum_ref) &&
    enums[enum_ref].some((entry) => entry.value === v);
  const valid =
    data_type === 'integer'
      ? Number.isSafeInteger
      : data_type === 'number'
        ? Number.isFinite
        : data_type === 'date'
          ? validDate
          : data_type === 'enum' || data_type === 'reference'
            ? member
            : null;
  return (
    valid &&
    valid(value) &&
    (min === undefined || (valid(min) && value >= min)) &&
    (max === undefined || (valid(max) && value <= max))
  );
}

function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function initialize(db, records) {
  transaction(db, () => {
    const existing = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='correction_records'")
      .get();
    db.exec(`
      CREATE TABLE IF NOT EXISTS correction_records (
        table_id TEXT NOT NULL, record_id TEXT NOT NULL,
        row_version INTEGER NOT NULL CHECK(row_version > 0),
        data TEXT NOT NULL CHECK(json_valid(data)),
        PRIMARY KEY(table_id,record_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS correction_receipts (
        idempotency_key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
        receipt TEXT NOT NULL CHECK(json_valid(receipt))
      ) STRICT;
    `);
    if (existing) return;
    const insert = db.prepare(
      'INSERT INTO correction_records(table_id,record_id,row_version,data) VALUES(?,?,?,?)'
    );
    for (const { table, record_id, row_version, values } of records) {
      insert.run(table, record_id, row_version, JSON.stringify(values));
    }
  });
}

export function openStore(database, catalog, records, clock = Date.now) {
  const owned = !(database instanceof DatabaseSync);
  const db = owned ? new DatabaseSync(database, { timeout: 2000 }) : database;
  const close = () => {
    if (owned) db.close();
  };
  try {
    initialize(db, records);
  } catch (error) {
    close();
    throw error;
  }

  const select = db.prepare(
    'SELECT row_version,data FROM correction_records WHERE table_id=? AND record_id=?'
  );
  const previous = db.prepare('SELECT fingerprint,receipt FROM correction_receipts WHERE idempotency_key=?');
  const remember = db.prepare(
    'INSERT INTO correction_receipts(idempotency_key,fingerprint,receipt) VALUES(?,?,?)'
  );
  const update = db.prepare(`UPDATE correction_records SET data=?, row_version=row_version+1
    WHERE table_id=? AND record_id=? AND row_version=? AND data=?`);

  function table(id) {
    const matches = catalog.tables.filter((entry) => entry.id === id);
    if (matches.length !== 1) throw new RequestError(404, 'UNKNOWN_TABLE');
    return matches[0];
  }

  function search(id, query, page, size) {
    const { name } = table(id);
    const args = [id, query];
    const { total } = db
      .prepare(
        `SELECT count(*) AS total FROM correction_records
      WHERE table_id=? AND instr(lower(record_id), lower(?)) > 0`
      )
      .get(...args);
    const rows = db
      .prepare(
        `SELECT record_id FROM correction_records
      WHERE table_id=? AND instr(lower(record_id), lower(?)) > 0
      ORDER BY record_id LIMIT ? OFFSET ?`
      )
      .all(...args, size, (page - 1) * size);
    // Labels are derived exclusively from public identifiers, never from snapshot values.
    return { items: rows.map(({ record_id }) => ({ record_id, label: name + ' · ' + record_id })), total };
  }

  function snapshot(id, record_id) {
    const { fields } = table(id);
    const row = select.get(id, record_id);
    if (!row) throw new RequestError(404, 'UNKNOWN_RECORD');
    const data = JSON.parse(row.data);
    const values = Object.fromEntries(
      fields.filter((f) => Object.hasOwn(data, f.id)).map((f) => [f.id, data[f.id]])
    );
    return { record_id, row_version: String(row.row_version), values };
  }

  function receipt(key) {
    const found = previous.get(key);
    if (!found) throw new RequestError(404, 'UNKNOWN_COMMAND');
    return JSON.parse(found.receipt);
  }

  function execute(command, key, trace) {
    const hash = fingerprint(command, key, trace);
    return transaction(db, () => {
      // Check before consulting today's catalog or row. A replay never repeats a committed write.
      const prior = previous.get(key);
      if (prior) {
        if (prior.fingerprint !== hash) throw new RequestError(422, 'KEY_REUSED');
        return JSON.parse(prior.receipt);
      }
      const { ticket_id, table: id, record_id, field, before_value, after_value, window_end } = command;
      const save = (status, version, executed_at = clock()) => {
        const result = {
          idempotency_key: key,
          ticket_id,
          trace_id: trace,
          status,
          executed_at,
          affected_rows: status === 'COMPLETED' ? 1 : 0,
          row_version: String(version),
        };
        remember.run(key, hash, JSON.stringify(result));
        return result;
      };
      const received = clock();
      if (received >= window_end) return save('FAILED_SYSTEM', command.row_version, received);
      if (catalog.version !== command.catalog_version) return save('FAILED_CONFLICT', command.row_version);
      const fields = table(id).fields.filter((f) => f.id === field);
      if (fields.length !== 1 || !validValue(fields[0], after_value, catalog.enums)) {
        throw new RequestError(422, 'INVALID_FIELD_VALUE');
      }
      const row = select.get(id, record_id);
      if (!row || String(row.row_version) !== command.row_version) {
        return save('FAILED_CONFLICT', row?.row_version ?? command.row_version);
      }
      const data = JSON.parse(row.data);
      if (!Object.hasOwn(data, field) || data[field] !== before_value)
        return save('FAILED_CONFLICT', row.row_version);
      if (after_value === before_value) throw new RequestError(422, 'UNCHANGED_VALUE');
      data[field] = after_value;
      const serialized = JSON.stringify(data);
      const start = clock();
      if (start >= window_end) return save('FAILED_SYSTEM', row.row_version, start);
      // If the write itself spans the deadline, preserve only the failure receipt.
      db.exec('SAVEPOINT correction_write');
      const result = update.run(serialized, id, record_id, row.row_version, row.data);
      if (result.changes !== 1) throw new Error('CAS_WRITE_FAILED');
      const finished = clock();
      if (finished >= window_end) {
        db.exec('ROLLBACK TO correction_write');
        return save('FAILED_SYSTEM', row.row_version, finished);
      }
      return save('COMPLETED', row.row_version + 1, finished);
    });
  }
  return { search, snapshot, execute, receipt, close };
}
