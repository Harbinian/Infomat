export function check(ok, code = 'INPUT') {
  if (!ok) throw Object.assign(new Error(code), { code });
}

export function shape(obj, keys) {
  check(
    obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.keys(obj).length === keys.length &&
      keys.every((k) => Object.hasOwn(obj, k))
  );
}

export const symbol = (value) => typeof value === 'string' && /^[\p{L}\p{N}_.:-]{1,96}$/u.test(value);
export const quantity = (value) => Number.isSafeInteger(value) && value >= 0;
export const text = (value, limit) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= limit &&
  value === value.trim() &&
  !/[\u0000-\u001f]/u.test(value);
export function instant(value) {
  check(
    typeof value === 'string' &&
      value.length === 24 &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value,
    'TIME'
  );
  return value;
}

export function envelope(event) {
  shape(event, ['id', 'seq', 'at', 'type', 'data']);
  check(symbol(event.id) && symbol(event.type) && quantity(event.seq) && event.seq > 0);
  instant(event.at);
}

export function policyFor(overrides = {}) {
  const config = {
    version: 'demo-v1',
    initial: 'planned',
    completionStep: 'FINAL',
    includeTransit: true,
    reporting: ['released', 'running'],
    inactive: ['closed', 'cancelled'],
    transitions: {
      planned: ['released', 'cancelled'],
      released: ['running', 'closed', 'cancelled'],
      running: ['closed', 'cancelled'],
      closed: [],
      cancelled: [],
    },
  };
  check(
    overrides && Object.keys(overrides).every((k) => k === 'mappings' || Object.hasOwn(config, k)),
    'POLICY'
  );
  Object.assign(config, structuredClone(overrides));
  check(config.transitions && typeof config.transitions === 'object', 'POLICY');
  const states = Object.keys(config.transitions);
  const valid = (list) => Array.isArray(list) && list.every((s) => states.includes(s));
  check(
    symbol(config.version) &&
      symbol(config.completionStep) &&
      typeof config.includeTransit === 'boolean' &&
      states.every(symbol) &&
      states.includes(config.initial) &&
      valid(config.reporting) &&
      valid(config.inactive) &&
      !config.reporting.some((s) => config.inactive.includes(s)) &&
      Object.values(config.transitions).every(valid),
    'POLICY'
  );
  // Omitting mappings keeps the original demo-v1 journal identity intact.
  if ('mappings' in config) {
    check(Array.isArray(config.mappings), 'POLICY');
    const seen = new Set();
    for (const mapping of config.mappings) {
      shape(mapping, ['source', 'status', 'state']);
      const { source, status, state } = mapping;
      const key = JSON.stringify([source, status]);
      check(symbol(source) && symbol(status) && states.includes(state) && !seen.has(key), 'POLICY');
      seen.add(key);
    }
  }
  return config;
}

export function workshopPolicy() {
  return {
    version: 'workshop-demo-v1',
    reporting: ['running', 'resumed'],
    inactive: ['completed', 'closed'],
    transitions: {
      planned: ['released'],
      released: ['issued'],
      issued: ['running'],
      running: ['suspended', 'completed'],
      suspended: ['resumed'],
      resumed: ['suspended', 'completed'],
      completed: ['closed'],
      closed: [],
    },
    mappings: [
      { source: 'demo-erp', status: '10', state: 'released' },
      { source: 'demo-store', status: 'issued', state: 'issued' },
      { source: 'demo-shop', status: '30', state: 'running' },
      { source: 'demo-shop', status: 'PAUSE', state: 'suspended' },
      { source: 'demo-shop', status: 'RESUME', state: 'resumed' },
      { source: 'demo-erp', status: '30', state: 'completed' },
      { source: 'demo-erp', status: '40', state: 'closed' },
    ],
  };
}

export function windowBounds(from, to) {
  if (from !== undefined) instant(from);
  if (to !== undefined) instant(to);
  check(from === undefined || to === undefined || from < to, 'TIME');
  return (instantAt) => (from === undefined || instantAt >= from) && (to === undefined || instantAt < to);
}
