// Pure, offline CDC boundary. No clocks, storage, listeners, credentials or source connections.
import { digest, isDigest } from './catalog.mjs';
import { runJob } from './jobs.mjs';

const messages = {
  CONTRACT: '请核对任务版本、输入及物理字段身份。',
  FEED: '来源、表或列映射与已声明输入不符。',
  EVENT: '变更消息格式、时间、操作或源记录标识无效。',
  VALUES: '输入列不完整、超出授权范围或类型不符。',
  STATE: '上次接入结果不完整，或与本次版本和任务不符。',
  GAP: '缺少首次快照或源序号不连续，请从上次有效水位补齐。',
  CONFLICT: '同一来源和序号对应不同变更，请核对原批次。',
  TIME: '源时间早于已接收的上一条消息。',
  DELETE: '待删除的源记录不存在，请核对源行标识。',
};
function check(value, key) {
  if (!value) throw Object.assign(new Error(messages[key]), { code: 'INGEST_' + key });
}
function shape(value, keys, key) {
  check(
    value &&
      typeof value === 'object' &&
      [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
      Object.keys(value).length === keys.length &&
      keys.every((k) => Object.hasOwn(value, k)),
    key
  );
}
function timestamp(value, key = 'EVENT') {
  check(
    typeof value === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) &&
      !value.startsWith('0000') &&
      Number.isFinite(Date.parse(value)),
    key
  );
  const utc = new Date(value).toISOString();
  check(utc === (value.length === 20 ? value.slice(0, -1) + '.000Z' : value), key);
  return utc;
}
const validName = (value) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  value.trim() === value &&
  !/[\x00-\x1f\x7f]/.test(value);
const hash = (value) => digest(JSON.stringify(value));
const columnIdentity = (owner, name) => JSON.stringify([owner.system, owner.table, name]);

function bindings(catalog, contract) {
  // Reuse the job compiler on an empty batch so both boundaries enforce the same input identities.
  try {
    const inputs = Object.fromEntries(contract.inputs.map((input) => [input.id, []]));
    runJob({ catalog, contract, inputs });
  } catch {
    check(false, 'CONTRACT');
  }
  const nodes = new Map(),
    physical = new Map();
  for (const node of catalog.nodes) {
    if (node?.layer !== 'physical') continue;
    const key = columnIdentity(node, node.name);
    check(!physical.has(key), 'CONTRACT');
    physical.set(key, node.id);
    nodes.set(node.id, node);
  }
  const expected = contract.inputs.map(({ id: input, fields }) => {
    const { sourceId, system, table } = nodes.get(fields[0].id);
    const columns = fields.map((field) => ({ from: nodes.get(field.id).name, fieldId: field.id }));
    return { input, sourceId, system, table, columns };
  });
  return { expected, physical };
}

export function exampleFeed({ catalog, contract, inputs, at }) {
  const { expected: feeds } = bindings(catalog, contract);
  shape(
    inputs,
    feeds.map((f) => f.input),
    'VALUES'
  );
  const events = feeds.map(({ input, columns }, i) => {
    const aliases = contract.inputs[i].fields.map((f) => f.as);
    check(Array.isArray(inputs[input]), 'VALUES');
    const rows = inputs[input].map((values, n) => {
      shape(values, aliases, 'VALUES');
      return {
        id: input + '-' + (n + 1),
        values: Object.fromEntries(columns.map((c, j) => [c.from, values[aliases[j]]])),
      };
    });
    return { input, seq: 1, at: timestamp(at), op: 'snapshot', rows };
  });
  return { feeds, events };
}

function compileFeeds(catalog, contract, feeds) {
  const { expected, physical } = bindings(catalog, contract);
  check(Array.isArray(feeds) && feeds.length === expected.length, 'FEED');
  const plans = new Map();
  for (const feed of feeds) {
    shape(feed, ['input', 'sourceId', 'system', 'table', 'columns'], 'FEED');
    const owner = expected.find((e) => e.input === feed.input);
    check(
      owner &&
        !plans.has(feed.input) &&
        owner.sourceId === feed.sourceId &&
        owner.system === feed.system &&
        owner.table === feed.table &&
        Array.isArray(feed.columns) &&
        feed.columns.length === owner.columns.length,
      'FEED'
    );
    const sourceColumns = new Map();
    for (const column of feed.columns) {
      shape(column, ['from', 'fieldId'], 'FEED');
      const physicalId = physical.get(columnIdentity(feed, column.from));
      check(
        validName(column.from) &&
          column.from !== 'prototype' &&
          !Object.hasOwn(Object.prototype, column.from) &&
          !sourceColumns.has(column.fieldId) &&
          (physicalId === undefined || physicalId === column.fieldId),
        'FEED'
      );
      sourceColumns.set(column.fieldId, column.from);
    }
    const fields = contract.inputs
      .find((f) => f.id === feed.input)
      .fields.map((f) => ({ ...f, from: sourceColumns.get(f.id) }));
    check(fields.every((f) => f.from) && new Set(fields.map((f) => f.from)).size === fields.length, 'FEED');
    plans.set(feed.input, fields);
  }
  return { plans, contractDigest: hash({ contract, expected }) };
}

function validValue(value, type) {
  // Presence and business-key quality belong to runJob. Do not collapse distinct source rows here.
  if (value === null || (typeof value === 'string' && !value.trim())) return true;
  if (type === 'integer') return Number.isSafeInteger(value);
  if (type === 'number')
    return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
  if (type === 'date')
    return (
      typeof value === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(value) &&
      !value.startsWith('0000') &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value
    );
  return typeof value === type;
}

function project(fields, values, previous = false) {
  const key = previous ? 'STATE' : 'VALUES';
  const column = (f) => (previous ? f.as : f.from);
  shape(values, fields.map(column), key);
  return Object.fromEntries(
    fields.map((f) => {
      const value = values[column(f)];
      check(validValue(value, f.type), key);
      return [f.as, value];
    })
  );
}

function normalize(event, plans) {
  shape(event, ['input', 'seq', 'at', 'op', 'rows'], 'EVENT');
  const { input, seq, op } = event;
  check(
    plans.has(input) &&
      Number.isSafeInteger(seq) &&
      seq > 0 &&
      Array.isArray(event.rows) &&
      (seq === 1 ? op === 'snapshot' : ['upsert', 'delete'].includes(op) && event.rows.length > 0),
    'EVENT'
  );
  const ids = new Set();
  const rows = event.rows.map((row) => {
    shape(row, op === 'delete' ? ['id'] : ['id', 'values'], 'EVENT');
    const { id } = row;
    check(validName(id) && !ids.has(id), 'EVENT');
    ids.add(id);
    return op === 'delete' ? { id } : { id, values: project(plans.get(input), row.values) };
  });
  return { input, seq, at: timestamp(event.at), op, rows };
}

function restore(previous, version, contractDigest, plans) {
  const streams = new Map();
  if (previous !== undefined) {
    shape(previous, ['version', 'contractDigest', 'streams'], 'STATE');
    check(previous.version === version && previous.contractDigest === contractDigest, 'STATE');
    shape(previous.streams, [...plans.keys()], 'STATE');
  }
  for (const [input, fields] of plans) {
    const rows = new Map();
    if (previous === undefined) {
      streams.set(input, { seq: 0, at: '', receipts: [], rows });
      continue;
    }
    const saved = previous.streams[input];
    shape(saved, ['seq', 'at', 'receipts', 'rows'], 'STATE');
    const { seq, at, receipts } = saved;
    check(
      Number.isSafeInteger(seq) &&
        seq > 0 &&
        timestamp(at, 'STATE') === at &&
        Array.isArray(receipts) &&
        receipts.length === seq &&
        receipts.every(isDigest) &&
        Array.isArray(saved.rows),
      'STATE'
    );
    for (const row of saved.rows) {
      shape(row, ['id', 'seq', 'at', 'values'], 'STATE');
      check(
        validName(row.id) &&
          !rows.has(row.id) &&
          Number.isSafeInteger(row.seq) &&
          row.seq > 0 &&
          row.seq <= seq &&
          timestamp(row.at, 'STATE') === row.at &&
          row.at <= at &&
          (row.seq !== seq || row.at === at),
        'STATE'
      );
      rows.set(row.id, { ...row, values: project(fields, row.values, true) });
    }
    streams.set(input, { seq, at, receipts: [...receipts], rows });
  }
  return streams;
}

export function applyChanges({ catalog, contract, feeds, events, previous }) {
  const { plans, contractDigest } = compileFeeds(catalog, contract, feeds);
  const streams = restore(previous, catalog.version, contractDigest, plans);
  check(Array.isArray(events), 'EVENT');
  const quality = { received: events.length, applied: 0, replayed: 0, deleted: 0, rows: 0, at: '' };
  for (const event of events.map((e) => normalize(e, plans)).sort((a, b) => a.seq - b.seq)) {
    const { input, seq, at, op, rows } = event;
    const stream = streams.get(input);
    const receipt = hash(event);
    if (seq <= stream.seq) {
      check(stream.receipts[seq - 1] === receipt, 'CONFLICT');
      quality.replayed++;
      continue;
    }
    check(seq === stream.seq + 1, 'GAP');
    check(at >= stream.at, 'TIME');
    for (const { id, values } of rows) {
      if (op === 'delete') {
        check(stream.rows.delete(id), 'DELETE');
        quality.deleted++;
      } else stream.rows.set(id, { id, seq, at, values });
    }
    stream.receipts.push(receipt);
    stream.seq = seq;
    stream.at = at;
    quality.applied++;
  }
  const ods = { version: catalog.version, contractDigest, streams: {} };
  const inputs = {},
    watermarks = {},
    lineage = {};
  for (const { id } of contract.inputs) {
    const stream = streams.get(id);
    check(stream.seq > 0, 'GAP');
    const rows = [...stream.rows.values()];
    ods.streams[id] = { ...stream, rows };
    inputs[id] = rows.map((r) => ({ ...r.values }));
    watermarks[id] = { seq: stream.seq, at: stream.at };
    lineage[id] = rows.map((r, i) => ({ row: i + 1, id: r.id, seq: r.seq, at: r.at }));
    quality.rows += rows.length;
    if (!quality.at || stream.at < quality.at) quality.at = stream.at;
  }
  return { ods, inputs, quality, watermarks, lineage };
}
