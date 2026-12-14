import { randomUUID } from 'node:crypto';

const threshold = 0.0001;
const plain = (value) =>
  value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const key = (name) =>
  /^[\p{L}][\p{L}\p{N}_-]{0,63}$/u.test(name) &&
  name !== 'prototype' &&
  !Object.hasOwn(Object.prototype, name);
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const valid = (path, value) =>
  ['rows', 'totals.enabled', 'totals.disabled'].includes(path)
    ? count(value)
    : Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));

function flatten(snapshot) {
  if (
    !plain(snapshot) ||
    !Object.hasOwn(snapshot, 'rows') ||
    !Object.hasOwn(snapshot, 'totals') ||
    !plain(snapshot.totals) ||
    !Object.keys(snapshot.totals).length
  )
    return null;
  const values = new Map([['rows', snapshot.rows]]);
  for (const [name, value] of Object.entries(snapshot)) {
    if (!key(name)) return null;
    if (name !== 'rows' && name !== 'totals') values.set(name, value);
  }
  for (const [name, value] of Object.entries(snapshot.totals)) {
    if (!key(name)) return null;
    values.set('totals.' + name, value);
  }
  return values;
}

// Evaluate the exact decimal representation supplied by JSON. Do not round
// the displayed ratio and then use that rounded value to decide an alert.
function decimal(value) {
  const [base, exponent = 0] = String(value).split('e');
  const [whole, fraction = ''] = base.split('.');
  return { n: BigInt(whole + fraction), scale: fraction.length - Number(exponent) };
}

function compare(path, source, read) {
  const expected = source.get(path);
  const actual = read.get(path);
  if (!valid(path, expected) || !valid(path, actual)) {
    const code = !source.has(path) || !read.has(path) ? 'MISSING_FIELD' : 'INVALID_VALUE';
    return {
      path,
      expected: valid(path, expected) ? expected : null,
      actual: valid(path, actual) ? actual : null,
      difference: null,
      ratio: null,
      status: 'inconclusive',
      code,
    };
  }
  const left = decimal(expected),
    right = decimal(actual);
  const scale = Math.max(left.scale, right.scale);
  const base = left.n * 10n ** BigInt(scale - left.scale);
  const delta = right.n * 10n ** BigInt(scale - right.scale) - base;
  const absolute = (n) => (n < 0n ? -n : n);
  const pass = absolute(delta) * 10000n <= absolute(base);
  const difference = Number(String(delta) + 'e' + -scale);
  const ratio = expected === 0 ? null : Math.abs(difference / expected);
  return {
    path,
    expected,
    actual,
    difference,
    ratio: Number.isFinite(ratio) ? ratio : null,
    status: pass ? 'passed' : 'alert',
    ...(!pass ? { code: expected === 0 ? 'ZERO_SOURCE' : 'THRESHOLD_EXCEEDED' } : {}),
  };
}

export function reconcile(expected, actual) {
  const source = flatten(expected);
  const read = flatten(actual);
  if (!source || !read)
    return {
      status: 'inconclusive',
      pass: false,
      threshold,
      fields: [],
      alerts: [{ path: null, code: 'INVALID_SUMMARY' }],
    };
  const paths = [...new Set([...source.keys(), ...read.keys()])].sort();
  const fields = paths.map((path) => compare(path, source, read));
  const alerts = fields.filter((item) => item.code).map(({ path, code }) => ({ path, code }));
  const status = fields.some((item) => item.status === 'alert')
    ? 'alert'
    : alerts.length
      ? 'inconclusive'
      : 'passed';
  return { status, pass: status === 'passed', threshold, fields, alerts };
}

function failure(code) {
  return { status: 'failed', pass: false, threshold, fields: [], alerts: [{ path: null, code }] };
}

export function scheduleReconciliation({ source, read, report, intervalMs }) {
  if (
    ![source, read, report].every((fn) => typeof fn === 'function') ||
    !Number.isInteger(intervalMs) ||
    intervalMs < 1 ||
    intervalMs > 2147483647
  ) {
    throw Object.assign(new Error('请提供来源、读取、审计函数和有效的间隔毫秒数。'), {
      code: 'RECONCILE_CONFIG',
    });
  }
  let timer = null,
    running = null,
    pending = null;
  let previousStatus = null,
    consecutiveFailures = 0,
    coalesced = 0,
    attempts = 0;

  function finish(event) {
    previousStatus = event.status;
    consecutiveFailures = event.pass ? 0 : consecutiveFailures + 1;
    return event;
  }
  // A sink may have committed before it raised an error. Keep the exact failed
  // delivery, including its original ID, so an idempotent sink can deduplicate.
  async function deliver() {
    try {
      if ((await report(structuredClone(pending))) === false) return false;
      pending = null;
      return true;
    } catch {
      return false;
    }
  }
  function undelivered() {
    return finish({ ...pending, ...failure('REPORT_FAILED'), recovered: false });
  }
  async function execute(trigger) {
    attempts++;
    if (pending && !(await deliver())) return undelivered();
    const id = randomUUID();
    const startedAt = new Date().toISOString();
    const context = Object.freeze({ id, startedAt, trigger });
    let result;
    let stage = 'SOURCE_FAILED';
    try {
      const expected = structuredClone(await source(context));
      stage = 'READ_FAILED';
      const actual = structuredClone(await read(context));
      stage = 'INVALID_SUMMARY';
      result = reconcile(expected, actual);
    } catch {
      result = failure(stage);
    }
    const event = {
      ...context,
      finishedAt: new Date().toISOString(),
      previousStatus,
      recovered: result.pass && consecutiveFailures > 0,
      ...result,
    };
    pending = event;
    if (!(await deliver())) return undelivered();
    return finish(event);
  }
  function run(trigger) {
    if (running) {
      coalesced++;
      return running;
    }
    running = Promise.resolve()
      .then(() => execute(trigger))
      .finally(() => {
        running = null;
      });
    return running;
  }
  return {
    run: () => run('manual'),
    start() {
      if (timer === null)
        timer = setInterval(() => {
          void run('timer');
        }, intervalMs);
    },
    async stop() {
      if (timer !== null) clearInterval(timer);
      timer = null;
      if (running) await running;
    },
    state: () => ({
      scheduled: timer !== null,
      busy: Boolean(running),
      attempts,
      coalesced,
      lastStatus: previousStatus,
      consecutiveFailures,
      pendingReportId: pending?.id ?? null,
    }),
  };
}
