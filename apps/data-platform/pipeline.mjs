import { digest, HubError } from './catalog.mjs';
import { examples, exampleNames, runJob } from './jobs.mjs';
import { applyChanges, exampleFeed } from './ingest.mjs';
import { buildModels, exampleModels } from './models.mjs';
import { isDeepStrictEqual } from 'node:util';

const hash = (value) => digest(JSON.stringify(value));
export function rehearsal(catalog, at) {
  const streams = [];
  const unavailable = [];
  for (const name of exampleNames) {
    try {
      const [{ contract, inputs }] = examples(catalog, name);
      streams.push({ contract, ...exampleFeed({ catalog, contract, inputs, at }) });
    } catch (error) {
      if (error.code !== 'JOB_FIELD') throw error;
      unavailable.push(name);
    }
  }
  return { streams, definitions: exampleModels(), unavailable };
}

function measure(flow) {
  let required = 0,
    missing = 0;
  for (const table of flow.contract.inputs) {
    const columns = table.fields.filter((f) => f.required);
    for (const row of flow.ods.streams[table.id].rows) {
      for (const f of columns) {
        required++;
        const value = row.values[f.as];
        if (value == null || (typeof value === 'string' && !value.trim())) missing++;
      }
    }
  }
  return { required, missing, completeness: required ? (required - missing) / required : null };
}

// A metric inherits the exact tag rules on which it depends, even across a rollback.
function definitionsHistory(models, previous) {
  const history = new Map(previous?.history);
  const tags = new Map();
  for (const kind of ['tags', 'metrics']) {
    for (const item of models[kind]) {
      const key = JSON.stringify([kind, item.id, item.version]);
      const dependencies = [...item.fields, ...item.dimensions]
        .filter((id) => tags.has(id))
        .map((id) => tags.get(id));
      const checksum = digest(
        JSON.stringify([item, dependencies], (_, value) =>
          value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(
                Object.keys(value)
                  .sort()
                  .map((k) => [k, value[k]])
              )
            : value
        )
      );
      if (history.has(key) && history.get(key) !== checksum)
        throw new HubError('指标、标签或依赖定义变化须更新相应的版本。');
      history.set(key, checksum);
      if (kind === 'tags') tags.set(item.id, checksum);
    }
  }
  return [...history];
}

// Stateless replay. An updated source feed must not discard another stream's watermark.
export function assemble(catalog, { streams, definitions }, previous) {
  if (!Array.isArray(streams) || !streams.length) throw new HubError('本批未提供可执行的接入契约。');
  if (previous) {
    const { revision, ...record } = previous;
    if (hash(record) !== revision || record.version !== catalog.version)
      throw new HubError('接续版本或原批次摘要不符。');
  }
  const old = new Map(previous?.flows.map((f) => [f.result.id, f]));
  const ids = new Set(streams.map((s) => s.contract.id));
  if (ids.size !== streams.length || [...old.keys()].some((id) => !ids.has(id)))
    throw new HubError('输入任务重复或遗漏历史任务。');
  const flows = streams.map(({ contract, feeds, events }) => {
    const prior = old.get(contract.id);
    const input = applyChanges({ catalog, contract, feeds, events, previous: prior?.ods });
    const result = runJob({ catalog, contract, inputs: input.inputs });
    const flow = {
      contract,
      feeds,
      ods: input.ods,
      watermarks: input.watermarks,
      lineage: input.lineage,
      result,
    };
    if (prior) {
      // A renamed feed takes effect only when its first new message is accepted.
      const history = { ...prior.feedHistory };
      flow.feeds = prior.feeds.map((oldFeed) => {
        const key = oldFeed.input,
          through = prior.watermarks[key].seq;
        if (input.watermarks[key].seq === through) return oldFeed;
        const next = feeds.find((feed) => feed.input === key);
        if (isDeepStrictEqual(oldFeed.columns, next.columns)) return oldFeed;
        history[key] = [...(history[key] ?? []), { through, columns: oldFeed.columns }];
        return next;
      });
      if (Object.keys(history).length) flow.feedHistory = history;
    }
    return { ...flow, quality: measure(flow) };
  });
  const models = buildModels({ results: flows.map((f) => f.result), definitions });
  const history = definitionsHistory(models, previous);
  const material = {
    format: 'infomat-warehouse-v1',
    version: catalog.version,
    flows,
    definitions,
    models,
    history,
  };
  const fingerprint = hash(material);
  if (previous?.fingerprint === fingerprint) return previous;
  const baseline = previous
    ? previous.flows.map((f) => ({
        id: f.result.id,
        rows: f.result.summary.inputRows,
        detail: f.result.summary.outputRows,
        counts: Object.fromEntries(Object.entries(f.ods.streams).map(([k, s]) => [k, s.rows.length])),
      }))
    : [];
  const record = { ...material, fingerprint, parent: previous?.revision ?? null, baseline };
  return { revision: hash(record), ...structuredClone(record) };
}

export function monitor(
  release,
  { now = Date.now(), maxAgeMs = 60000, volumeTolerance = 0.3, minCompleteness = 0.995 } = {}
) {
  const alerts = [];
  const add = (code, level, message) => alerts.push({ code, level, message });
  for (const f of release.flows) {
    const { id, rejected, summary } = f.result;
    const baseline = release.baseline.find((b) => b.id === id);
    for (const [source, stream] of Object.entries(f.ods.streams)) {
      const lag = now - Date.parse(stream.at);
      if (lag >= maxAgeMs || lag < 0)
        add('STALE', 'warning', id + ' / ' + source + ' 的数据水位超期或时钟异常。');
      const before = baseline?.counts[source];
      if (before !== undefined && Math.abs(stream.rows.length - before) > before * volumeTolerance)
        add('VOLUME', 'warning', id + ' / ' + source + ' 的行数较前批明显变化。');
    }
    if (f.quality.missing)
      add(
        'MISSING',
        f.quality.completeness < minCompleteness ? 'error' : 'warning',
        id + ' 有 ' + f.quality.missing + ' 个必填值缺失。'
      );
    if (!summary.outputRows) add('EMPTY', 'error', id + ' 未形成有效明细。');
    if (rejected.length)
      add('REJECTED', 'warning', id + ' 有 ' + rejected.length + ' 条输入隔离，详见质量记录。');
  }
  if (release.models.issues.length)
    add('MODEL', 'error', '有 ' + release.models.issues.length + ' 个主键映射或模型依赖问题。');
  return alerts;
}

export function services(release, options) {
  const { version, revision, models } = release;
  const { metrics, tags } = models;
  const views = models.ads.map(({ id, name, columns, metricIds, tagIds }) => ({
    id,
    name,
    metricIds,
    tagIds,
    columns: columns.map((c) => ({ ...c, steps: explain(release, id, c.name).steps })),
  }));
  return {
    version,
    revision,
    available: views.length > 0,
    metrics,
    tags,
    views,
    alerts: monitor(release, options),
  };
}

export function explain(release, viewId, columnName, rowNumber) {
  const { models, revision, version } = release;
  const view = models.ads.find((v) => v.id === viewId);
  const column = view?.columns.find((c) => c.name === columnName);
  if (!column) throw new HubError('视图或输出列不存在。', 404);
  const steps = [];
  let current = viewId;
  const visited = new Set();
  while (!visited.has(current)) {
    visited.add(current);
    const spec = models.lineage.models.find((m) => m.id === current);
    if (!spec) break;
    steps.unshift({ id: spec.id, layer: spec.layer, source: spec.source });
    current = spec.source;
  }
  const flow = release.flows.find((f) => f.result.id === current);
  if (!flow) throw new HubError('模型链路不能回到输入任务。');
  steps.unshift({ id: current, layer: 'ods', source: flow.feeds.map((f) => f.input) });
  const origins = [],
    sequences = new Map();
  if (rowNumber !== undefined) {
    const output = models.lineage.models.find((m) => m.id === viewId).rows.find((r) => r.row === rowNumber);
    if (!output) throw new HubError('视图行号无效。', 404);
    for (const source of output.sources) {
      const events = Object.entries(source.inputs).map(([input, row]) => {
        const event = flow.lineage[input][row - 1];
        if (event?.row !== row) throw new HubError('行血缘不完整。');
        if (!sequences.has(input)) sequences.set(input, new Set());
        sequences.get(input).add(event.seq);
        return { input, ...event };
      });
      origins.push({ row: source.row, mapping: source.mapping, events });
    }
  }
  const fields = [];
  let historical = false;
  for (const feed of flow.feeds) {
    const input = feed.input,
      latest = flow.watermarks[input].seq;
    const revisions = flow.feedHistory?.[input] ?? [];
    const required =
      rowNumber === undefined ? [latest] : [...(sequences.get(input) ?? [])].sort((a, b) => a - b);
    let index = 0;
    for (const seq of required) {
      if (!Number.isSafeInteger(seq) || seq < 1 || seq > latest) throw new HubError('行血缘的源序号无效。');
      if (seq !== latest) historical = true;
      while (index < revisions.length && seq > revisions[index].through) index++;
      for (const c of revisions[index]?.columns ?? feed.columns)
        fields.push({
          system: feed.system,
          table: feed.table,
          sourceColumn: c.from,
          fieldId: c.fieldId,
          input,
          role: column.fieldIds.includes(c.fieldId) ? 'value' : 'dependency',
          seq,
        });
    }
  }
  return {
    revision,
    version,
    endpoint: '/api/v1/query',
    view: viewId,
    column: columnName,
    steps,
    origins,
    ...(historical ? { watermarks: structuredClone(flow.watermarks) } : {}),
    task: flow.result.id,
    fields,
    metricIds: view.metricIds,
    tagIds: view.tagIds,
    definitionDigest: models.lineage.definitionDigest,
    contractDigest: flow.ods.contractDigest,
  };
}
