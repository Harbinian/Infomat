import { check, shape, symbol, text } from './cdm.mjs';
import { resourceKey } from './orders.mjs';

const identities = new Map([
  ['supplier', ['supplierId']],
  ['material-lot', ['batch']],
  ['operation', ['orderId', 'operation']],
  ['finished', ['serial']],
]);

function measurement(value) {
  return Number.isFinite(value) || text(value, 128);
}

function identity(kind, data) {
  const keys = identities.get(kind);
  check(keys && keys.every((key) => text(data[key], 128)), 'QUALITY_ID');
  return JSON.stringify([kind, ...keys.map((key) => data[key])]);
}

export function resolve(state, query) {
  const keys = identities.get(query?.kind);
  check(keys, 'QUALITY_ID');
  shape(query, ['kind', ...keys]);
  return state.lookups.get(identity(query.kind, query)) ?? [];
}

export function registerDetails(state, { nodeId, kind, details }) {
  if (kind === 'finished') {
    shape(details, ['batch', 'serial']);
    check(text(details.batch, 128), 'QUALITY_ID');
  } else if (kind === 'operation') {
    shape(details, ['orderId', 'operation', 'personId', 'equipmentId', 'toolingId', 'parameters']);
    const { orderId, operation, equipmentId, toolingId, personId, parameters } = details;
    check(symbol(personId) && state.transfers.get(orderId)?.some((row) => row.to === operation), 'OPERATION');
    for (const [resource, id] of [
      ['equipment', equipmentId],
      ['tooling', toolingId],
    ]) {
      const rows = state.resources.get(resourceKey(resource, id));
      check(
        rows?.some((row) => row.orderId === orderId && row.operation === operation),
        'RESOURCE'
      );
    }
    check(Array.isArray(parameters) && parameters.length > 0, 'PARAMETER');
    const names = new Set();
    for (const parameter of parameters) {
      shape(parameter, ['name', 'value', 'unit']);
      check(
        text(parameter.name, 128) &&
          !names.has(parameter.name) &&
          text(parameter.unit, 64) &&
          measurement(parameter.value),
        'PARAMETER'
      );
      names.add(parameter.name);
    }
  } else {
    check(identities.has(kind), 'QUALITY_ID');
    shape(details, identities.get(kind));
  }
  const key = identity(kind, details);
  if (!state.lookups.has(key)) state.lookups.set(key, []);
  state.lookups.get(key).push(nodeId);
}

export function inspect(state, { seq, id, at, data }) {
  shape(data, [
    'inspectionId',
    'nodeId',
    'characteristic',
    'value',
    'unit',
    'personId',
    'equipmentId',
    'outcome',
    'corrects',
    'reason',
  ]);
  const {
    inspectionId,
    nodeId,
    characteristic,
    value,
    unit,
    personId,
    equipmentId,
    outcome,
    corrects,
    reason,
  } = data;
  check(
    symbol(inspectionId) &&
      !state.inspections.has(inspectionId) &&
      state.nodes.has(nodeId) &&
      text(characteristic, 128) &&
      text(unit, 64) &&
      measurement(value) &&
      symbol(personId) &&
      ['pass', 'fail', 'unconfirmed'].includes(outcome),
    'INSPECTION'
  );
  check(state.resources.has(resourceKey('equipment', equipmentId)), 'RESOURCE');
  if (corrects === null) {
    check(reason === null, 'INSPECTION');
  } else {
    const previous = state.inspections.get(corrects);
    check(
      previous &&
        previous.nodeId === nodeId &&
        previous.characteristic === characteristic &&
        previous.unit === unit &&
        text(reason, 255) &&
        !state.corrected.has(corrects),
      'INSPECTION'
    );
    state.corrected.add(corrects);
  }
  const row = { ...data, seq, at, id };
  state.inspections.set(inspectionId, row);
  if (!state.byNode.has(nodeId)) state.byNode.set(nodeId, []);
  state.byNode.get(nodeId).push(row);
}
