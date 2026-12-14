import defaults from './models/definitions.json' with { type: 'json' };
import { digest, isDigest } from './catalog.mjs';
import { isJobValue } from './jobs.mjs';

export function exampleModels() {
  return structuredClone(defaults);
}

const reasons = {
  MISSING_PRODUCT: '本批缺少指定输入，已跳过依赖该输入的模型。',
  MISSING_MAPPING: '来源编码没有对应的统一标识。',
  DUPLICATE_MAPPING: '同一来源编码存在多条映射。',
  MISSING_DEPARTMENT: '缺少有效的归属部门。',
  CONFLICTING_DEPARTMENT: '统一标识对应多个归属部门。',
};

function check(ok) {
  if (!ok)
    throw Object.assign(new Error('模型配置、输入版本或字段不符合加工约定。'), { code: 'MODEL_INVALID' });
}

function identifier(value) {
  return (
    typeof value === 'string' &&
    /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(value) &&
    value !== 'prototype' &&
    !Object.hasOwn(Object.prototype, value)
  );
}

function text(value) {
  return typeof value === 'string' && Boolean(value.trim()) && value === value.trim();
}

function department(value) {
  return typeof value === 'string' && /^[\p{L}\p{N}_.:-]{1,100}$/u.test(value);
}

function shape(obj, keys) {
  check(
    obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.keys(obj).length === keys.length &&
      keys.every((k) => Object.hasOwn(obj, k))
  );
}

function names(values, allowEmpty = false) {
  check(
    Array.isArray(values) &&
      (allowEmpty || values.length) &&
      values.every(identifier) &&
      new Set(values).size === values.length
  );
}

function issue(ctx, model, row, code) {
  ctx.output.issues.push({ model, row, code, reason: reasons[code] });
}

function mappingIndex(mappings) {
  const index = new Map();
  const owners = new Map();
  for (const [i, entry] of mappings.entries()) {
    const { source, code, masterId, ownerDepartment } = entry ?? {};
    shape(entry, [
      'source',
      'code',
      ...['masterId', 'ownerDepartment'].filter((key) => Object.hasOwn(entry, key)),
    ]);
    check(identifier(source) && text(code));
    const key = JSON.stringify([source, code]);
    index.set(key, index.has(key) ? null : { masterId, ownerDepartment, row: i + 1 });
    if (text(masterId) && department(ownerDepartment)) {
      if (!owners.has(masterId)) owners.set(masterId, ownerDepartment);
      else if (owners.get(masterId) !== ownerDepartment) owners.set(masterId, null);
    }
  }
  return (source, code) => {
    const entry = index.get(JSON.stringify([source, code]));
    if (entry === undefined) return { error: 'MISSING_MAPPING' };
    if (entry === null) return { error: 'DUPLICATE_MAPPING' };
    if (!text(entry.masterId)) return { error: 'MISSING_MAPPING' };
    if (!department(entry.ownerDepartment)) return { error: 'MISSING_DEPARTMENT' };
    if (!owners.get(entry.masterId)) return { error: 'CONFLICTING_DEPARTMENT' };
    return entry;
  };
}

function column(name, type, fieldIds, sensitive = false) {
  return { name, type, fieldIds: [...new Set(fieldIds)], sensitive };
}

function stage(ctx, layer, spec, columns) {
  const { id, name, source } = spec;
  names(columns.map((c) => c.name));
  const model = { id, name, columns, rows: [], metricIds: [], tagIds: [] };
  const trace = { id, layer, source, rows: [] };
  ctx.output[layer].push(model);
  ctx.output.lineage.models.push(trace);
  ctx.models.set(id, { model, trace });
  return { model, trace };
}

function detail(ctx, spec) {
  shape(spec, ['id', 'name', 'source', 'code', 'columns', 'sensitive']);
  names(spec.columns);
  names(spec.sensitive, true);
  check(spec.columns.includes(spec.code) && spec.sensitive.every((name) => spec.columns.includes(name)));
  const input = ctx.products.get(spec.source);
  if (!input) return issue(ctx, spec.id, null, 'MISSING_PRODUCT');
  const fields = new Map(input.columns.map((c) => [c.name, c]));
  check(fields.size === input.columns.length && fields.get(spec.code)?.type === 'string');
  const codeField = fields.get(spec.code).fieldId;
  const columns = [
    column('ownerDepartment', 'string', [codeField]),
    column('masterId', 'string', [codeField]),
    ...spec.columns.map((name) => {
      const field = fields.get(name);
      check(text(field?.fieldId));
      return column(name, field.type, [field.fieldId], spec.sensitive.includes(name));
    }),
  ];
  const { model, trace } = stage(ctx, 'dwd', spec, columns);
  for (const [i, row] of input.rows.entries()) {
    check(
      row &&
        spec.columns.every((key) => {
          const field = fields.get(key);
          return (
            Object.hasOwn(row, key) &&
            ((row[key] === null && field.nullable === true) || isJobValue(row[key], field.type))
          );
        })
    );
    const origin = input.lineage.rows[i];
    check(
      origin?.row === i + 1 &&
        origin.sources &&
        Object.keys(origin.sources).length > 0 &&
        Object.entries(origin.sources).every(([id, n]) => identifier(id) && Number.isSafeInteger(n) && n > 0)
    );
    const entry = ctx.anchor(input.id, row[spec.code]);
    if (entry.error) {
      issue(ctx, spec.id, i + 1, entry.error);
      continue;
    }
    const { ownerDepartment, masterId } = entry;
    const selected = Object.fromEntries(spec.columns.map((name) => [name, row[name]]));
    model.rows.push({ ownerDepartment, masterId, ...selected });
    trace.rows.push({
      row: model.rows.length,
      parents: [i + 1],
      sources: [{ product: input.id, row: i + 1, inputs: { ...origin.sources }, mapping: entry.row }],
    });
  }
}

function selectColumns(model, columns) {
  const available = new Map(model.columns.map((c) => [c.name, c]));
  check(columns.every((name) => available.has(name)));
  return columns.map((name) => available.get(name));
}

const comparisons = new Map([
  ['notEqual', (a, b) => a !== b],
  ['equal', (a, b) => a === b],
]);
const aggregates = new Map([
  ['count', (values) => values.length],
  ['countTrue', (values) => values.filter((value) => value === true).length],
  ['countDistinct', (values) => new Set(values).size],
]);

function register(ctx, layer, specs, sources) {
  const tag = layer === 'tags';
  for (const spec of specs) {
    shape(spec, [
      'id',
      'name',
      'version',
      'definition',
      'unit',
      'status',
      'source',
      'dimensions',
      'fields',
      'op',
    ]);
    const { id, op, fields, dimensions, source } = spec;
    check(
      [spec.name, spec.version, spec.definition, spec.unit].every(text) &&
        spec.status === 'synthetic' &&
        sources.has(source)
    );
    names(dimensions);
    names(fields);
    check(dimensions.includes('ownerDepartment'));
    check(tag ? comparisons.has(op) && fields.length === 2 : aggregates.has(op) && fields.length === 1);
    const parent = ctx.models.get(source);
    if (!parent) continue;
    const { model } = parent;
    selectColumns(model, dimensions);
    const columns = selectColumns(model, fields);
    check(!model.columns.some((c) => c.name === id));
    const fieldIds = [...new Set(columns.flatMap((c) => c.fieldIds))];
    const sensitive = columns.some((c) => c.sensitive);
    if (tag) {
      check(columns[0].type === columns[1].type);
      model.tagIds.push(id);
      model.columns.push(column(id, 'boolean', fieldIds, sensitive));
      for (const row of model.rows) {
        const values = fields.map((key) => row[key]);
        check(values.every((value) => value != null));
        row[id] = comparisons.get(op)(...values);
      }
    } else {
      check(op !== 'countTrue' || columns[0].type === 'boolean');
    }
    ctx.output[layer].push({ ...structuredClone(spec), fieldIds, sensitive });
  }
}

function summarize(ctx, spec, details) {
  shape(spec, ['id', 'name', 'source', 'dimensions', 'metrics']);
  names(spec.dimensions);
  names(spec.metrics);
  check(details.has(spec.source) && spec.dimensions.includes('ownerDepartment'));
  const parent = ctx.models.get(spec.source);
  if (!parent) return;
  const dimensions = selectColumns(parent.model, spec.dimensions);
  const metrics = spec.metrics.map((id) => {
    const metric = ctx.output.metrics.find((item) => item.id === id);
    check(
      metric?.source === spec.source && JSON.stringify(metric.dimensions) === JSON.stringify(spec.dimensions)
    );
    return metric;
  });
  const { model, trace } = stage(ctx, 'dws', spec, [
    ...dimensions,
    ...metrics.map((m) => column(m.id, 'integer', m.fieldIds, m.sensitive)),
  ]);
  model.metricIds = [...spec.metrics];
  model.tagIds = parent.model.tagIds.filter(
    (id) => spec.dimensions.includes(id) || metrics.some((m) => m.fields.includes(id))
  );
  const groups = new Map();
  for (const [index, row] of parent.model.rows.entries()) {
    const values = spec.dimensions.map((key) => row[key]);
    check(values.every((value) => value != null));
    const key = JSON.stringify(values);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(index);
  }
  for (const indices of groups.values()) {
    const rows = indices.map((i) => parent.model.rows[i]);
    const result = Object.fromEntries(spec.dimensions.map((key) => [key, rows[0][key]]));
    for (const metric of metrics) {
      const values = rows.map((row) => row[metric.fields[0]]);
      check(values.every((value) => value != null));
      result[metric.id] = aggregates.get(metric.op)(values);
    }
    model.rows.push(result);
    trace.rows.push({
      row: model.rows.length,
      parents: indices.map((i) => i + 1),
      sources: indices.flatMap((i) => parent.trace.rows[i].sources),
    });
  }
}

function project(ctx, spec, sources) {
  shape(spec, ['id', 'name', 'source', 'columns']);
  names(spec.columns);
  check(sources.has(spec.source) && spec.columns.includes('ownerDepartment'));
  const parent = ctx.models.get(spec.source);
  if (!parent) return;
  const columns = selectColumns(parent.model, spec.columns);
  const { model, trace } = stage(ctx, 'ads', spec, columns);
  model.metricIds = parent.model.metricIds.filter((id) => spec.columns.includes(id));
  model.tagIds = parent.model.tagIds.filter(
    (id) =>
      spec.columns.includes(id) ||
      ctx.output.metrics.some((m) => model.metricIds.includes(m.id) && m.fields.includes(id))
  );
  for (const [i, row] of parent.model.rows.entries()) {
    check(department(row.ownerDepartment));
    model.rows.push(Object.fromEntries(spec.columns.map((key) => [key, row[key]])));
    trace.rows.push({ row: i + 1, parents: [i + 1], sources: parent.trace.rows[i].sources });
  }
}

export function buildModels({ results, definitions }) {
  shape(definitions, ['version', 'mappings', 'dwd', 'dws', 'ads', 'metrics', 'tags']);
  const { version, dwd, dws, ads, metrics, tags, mappings } = definitions;
  check(version === 1 && [results, dwd, dws, ads, metrics, tags, mappings].every(Array.isArray));
  const products = new Map();
  for (const input of results) {
    check(
      identifier(input?.id) &&
        !products.has(input.id) &&
        isDigest(input.version) &&
        input.version === results[0].version
    );
    check(
      Array.isArray(input.columns) &&
        Array.isArray(input.rows) &&
        input.rows.length === input.lineage?.rows?.length &&
        input.rows.length === input.summary?.outputRows
    );
    products.set(input.id, input);
  }
  const specs = [...dwd, ...dws, ...ads];
  names(specs.map((s) => s?.id));
  const upstream = new Set([...products.keys(), ...dwd.map((s) => s.source)]);
  check(specs.every((s) => text(s.name) && identifier(s.source) && !upstream.has(s.id)));
  const output = {
    version: results[0]?.version ?? null,
    dwd: [],
    dws: [],
    ads: [],
    metrics: [],
    tags: [],
    issues: [],
    lineage: { definitionDigest: digest(JSON.stringify(definitions)), models: [] },
  };
  const ctx = { output, products, models: new Map(), anchor: mappingIndex(mappings) };
  for (const spec of dwd) detail(ctx, spec);
  names(
    [...tags, ...metrics].map((s) => s?.id),
    true
  );
  const details = new Set(dwd.map((s) => s.id));
  register(ctx, 'tags', tags, details);
  register(ctx, 'metrics', metrics, details);
  for (const spec of dws) summarize(ctx, spec, details);
  const sources = new Set([...details, ...dws.map((s) => s.id)]);
  for (const spec of ads) project(ctx, spec, sources);
  return output;
}
