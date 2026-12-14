// Offline internal review. No publishing, mapping registration, automatic units or identity inference.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { normalizeEdition, buildCrosswalk } from './source.mjs';

const hash = (value) => createHash('sha256').update(value, 'utf16le').digest('hex');
const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const only = (obj, keys) =>
  obj &&
  typeof obj === 'object' &&
  !Array.isArray(obj) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(obj)) &&
  Object.keys(obj).every((k) => keys.includes(k));
function check(condition, reason) {
  if (!condition)
    throw Object.assign(new Error('存货映射复核输入不合要求。'), { code: 'INVENTORY_REVIEW_' + reason });
}

function latest(editions, units, heads, priorUnits = []) {
  check(Array.isArray(editions) && editions.length && Array.isArray(units) && units.length, 'SOURCE');
  check(Array.isArray(priorUnits) && (!priorUnits.length || Array.isArray(heads)), 'PRIOR_UNIT');
  const historical = new Map();
  for (const entry of priorUnits) {
    check(
      only(entry, ['editionId', 'unit', 'basis']) &&
        typeof entry.editionId === 'string' &&
        !historical.has(entry.editionId) &&
        typeof entry.basis === 'string' &&
        entry.basis.trim() &&
        !/[\u0000-\u001f]/.test(entry.basis),
      'PRIOR_UNIT'
    );
    historical.set(entry.editionId, entry.unit);
  }
  const current = new Map(),
    ids = new Set();
  // Never combine discontinued units with the permit for current editions.
  const history = editions
    .map((e) => normalizeEdition(e, historical.has(e?.id) ? [historical.get(e.id)] : units))
    .sort((a, b) => a.item.version - b.item.version);
  for (const { id, item, previousEditionId } of history) {
    const prior = current.get(item.code);
    check(
      !ids.has(id) &&
        (prior?.id ?? null) === previousEditionId &&
        item.version === (prior?.item.version ?? 0) + 1,
      'CHAIN'
    );
    current.set(item.code, { id, item });
    ids.add(id);
  }
  for (const id of historical.keys()) check(ids.has(id), 'PRIOR_UNIT');
  for (const { id } of current.values()) check(!historical.has(id), 'PRIOR_UNIT');
  // A continuous prefix is not evidence that the most recent release was included.
  if (heads !== undefined) {
    check(Array.isArray(heads) && heads.length === current.size, 'HEAD');
    const listed = new Set();
    for (const head of heads) {
      const found = current.get(head?.code);
      check(
        only(head, ['code', 'editionId', 'version']) &&
          found &&
          !listed.has(head.code) &&
          found.id === head.editionId &&
          found.item.version === head.version,
        'HEAD'
      );
      listed.add(head.code);
    }
  }
  return new Map([...current].map(([code, entry]) => [code, entry.item]));
}

// Bind each stock to its own group before considering names. No line-level conversion is implied.
function groupedUnits(snapshot, sources, bindings) {
  const requireUnit = (ok) => check(ok, 'UNIT_SCOPE');
  const { refs, dictionary } = sources ?? {};
  for (const [file, phase] of [
    [refs, 'reference'],
    [dictionary, 'units'],
  ]) {
    requireUnit(
      file?.source === 'u8' &&
        file.database === snapshot.database &&
        file.phase === phase &&
        Array.isArray(file.rows)
    );
  }
  const byUnit = new Map(),
    byStock = new Map(),
    localNames = new Set(),
    nameCounts = new Map();
  for (const r of dictionary.rows) {
    requireUnit(digest(r?.code) && digest(r.grp) && digest(r.name) && !byUnit.has(r.code));
    const nameKey = r.grp + r.name;
    requireUnit(!localNames.has(nameKey));
    localNames.add(nameKey);
    byUnit.set(r.code, r);
    nameCounts.set(r.name, (nameCounts.get(r.name) ?? 0) + 1);
  }
  for (const r of refs.rows) {
    requireUnit(digest(r?.code) && !byStock.has(r.code) && digest(r.grp) && digest(r.master));
    byStock.set(r.code, r);
  }
  requireUnit(byStock.size === snapshot.rows.length && Array.isArray(bindings));
  const verified = new Set();
  for (const rule of bindings) {
    const dict = byUnit.get(rule?.unitHash);
    requireUnit(
      only(rule, ['groupHash', 'unitHash', 'nameHash', 'basis']) &&
        dict?.flagMain === 1 &&
        dict.grp === rule.groupHash &&
        dict.name === rule.nameHash &&
        !verified.has(dict.code) &&
        typeof rule.basis === 'string' &&
        rule.basis.trim() &&
        !/[\u0000-\u001f]/.test(rule.basis)
    );
    verified.add(dict.code);
  }
  let crossGroupSameName = 0;
  for (const row of snapshot.rows) {
    const ref = byStock.get(row.code),
      dict = byUnit.get(row.unit);
    requireUnit(
      ref &&
        dict?.flagMain === 1 &&
        ref.master === row.unit &&
        ref.grp === dict.grp &&
        dict.name === row.unitName
    );
    if (nameCounts.get(dict.name) > 1) crossGroupSameName++;
  }
  return {
    verified,
    summary: { checkedStocks: byStock.size, crossGroupSameName, documentedUnits: verified.size },
  };
}

export function reviewMappings(snapshot, packet, evidence, unitSources) {
  check(
    snapshot?.source === 'u8' &&
      snapshot.database === 'UFDATA_333_2025' &&
      Array.isArray(snapshot.rows) &&
      snapshot.rows.length,
    'SCOPE'
  );
  const positions = new Map(),
    codes = new Map(),
    names = new Map();
  // A match must be unambiguous across the whole source snapshot, including unmapped rows.
  function remember(index, key, value) {
    if (key) index.set(key, index.has(key) && index.get(key) !== value ? null : value);
  }
  const cases = snapshot.rows.map((row, index) => {
    check(
      digest(row?.code) &&
        !positions.has(row.code) &&
        (row.unitName == null || digest(row.unitName)) &&
        (row.unit == null || digest(row.unit)),
      'SNAPSHOT'
    );
    remember(codes, row.unitName, row.unit);
    remember(names, row.unit, row.unitName);
    positions.set(row.code, index);
    return { index, status: packet === undefined ? 'noEvidence' : 'unmapped' };
  });
  const scoped =
    unitSources !== undefined || evidence?.unitBindings !== undefined
      ? groupedUnits(snapshot, unitSources, evidence?.unitBindings === undefined ? [] : evidence.unitBindings)
      : null;
  const extras = scoped ? { unitScope: scoped.summary } : {};
  if (packet === undefined) {
    check(evidence === undefined, 'PACKET');
    return { cases, ...extras, formalAcceptance: false };
  }

  check(
    only(packet, ['editions', 'units', 'mappings', 'grants']) &&
      Array.isArray(packet.mappings) &&
      Array.isArray(packet.grants),
    'PACKET'
  );
  check(
    evidence === undefined ||
      (only(evidence, ['accountSet', 'heads', 'grants', 'basis', 'unitBindings', 'priorUnits']) &&
        (evidence.priorUnits === undefined || scoped) &&
        evidence.accountSet === '333'),
    'SCOPE'
  );
  const items = latest(packet.editions, packet.units, evidence?.heads, evidence?.priorUnits);
  if (evidence?.priorUnits) scoped.summary.priorVersions = evidence.priorUnits.length;
  const seen = new Set(),
    links = [];
  for (const entry of packet.mappings) {
    check(
      only(entry, ['code', 'rows']) &&
        items.has(entry.code) &&
        !seen.has(entry.code) &&
        Array.isArray(entry.rows),
      'MAPPING'
    );
    seen.add(entry.code);
    for (const row of entry.rows) {
      check(row?.accountSet === '333', 'SCOPE');
      check(only(row, ['accountSet', 'erpCode', 'basis']), 'MAPPING');
      links.push({
        code: entry.code,
        system: 'erp',
        scope: row.accountSet,
        externalCode: row.erpCode,
        basis: row.basis,
      });
    }
  }
  check(seen.size === items.size, 'INCOMPLETE');
  const crosswalk = buildCrosswalk([...items.values()], links);
  const registry = crosswalk.forAccess(packet.grants);
  const allowed = evidence?.grants === undefined ? null : crosswalk.forAccess(evidence.grants);
  const documented =
    evidence?.heads &&
    allowed &&
    typeof evidence.basis === 'string' &&
    evidence.basis.trim() &&
    !/[\u0000-\u001f]/.test(evidence.basis);
  for (const { externalCode } of links) {
    const index = positions.get(hash(externalCode));
    check(index !== undefined, 'UNKNOWN_ERP');
    const code = registry.resolve('erp', '333', externalCode);
    const item = items.get(code);
    if (!item || (allowed && allowed.resolve('erp', '333', externalCode) !== code)) {
      cases[index] = { index, status: 'notGranted' };
      continue;
    }
    const { unit, unitName } = snapshot.rows[index];
    const validUnit =
      unit &&
      unitName === hash(item.unit) &&
      (scoped ? scoped.verified.has(unit) : codes.get(unitName) === unit && names.get(unit) === unitName);
    const status =
      item.status !== 'enabled'
        ? 'disabled'
        : !validUnit
          ? 'unitReview'
          : !documented
            ? 'evidenceReview'
            : 'candidate';
    cases[index] = { index, status, version: item.version };
  }
  // Offline comparisons cannot establish whether the external grant is currently in force.
  return { cases, ...extras, authorizationVerified: false, formalAcceptance: false };
}

function readReviewInput(path) {
  const bytes = readFileSync(path);
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const data = JSON.parse(raw);
  // JSON.parse validates syntax but silently keeps the last duplicate. Scan names
  // in each object, decoding escapes before comparing (including nested grants).
  const stack = [];
  for (const [token, quoted, colon] of raw.matchAll(/[{}]|("(?:[^"\\]|\\.)*")(\s*:)?/g)) {
    if (token === '{') stack.push(new Set());
    else if (token === '}') stack.pop();
    else if (colon) {
      const key = JSON.parse(quoted),
        names = stack.at(-1);
      check(!names.has(key), 'DUPLICATE_KEY');
      names.add(key);
    }
  }
  return { sha256: createHash('sha256').update(bytes).digest('hex'), data };
}

// Open only the file names implied by independently listed heads and their predecessors.
// A missing 333 response is not an empty result. Do not scan an account's downloads.
function fromReceipts(packetPath, descriptor, evidence) {
  const valid = (ok) => check(ok, 'RECEIPTS');
  valid(
    only(descriptor, ['format', 'units', 'grants']) &&
      descriptor.format === 'inventory-333-v1' &&
      Array.isArray(descriptor.units) &&
      Array.isArray(descriptor.grants)
  );
  valid(evidence?.accountSet === '333' && Array.isArray(evidence.heads) && evidence.heads.length);
  const seen = new Set(),
    codes = new Set(),
    editions = [],
    mappings = [];
  const fingerprint = createHash('sha256');
  const load = (name) => {
    const path = join(dirname(packetPath), name);
    const stat = lstatSync(path);
    valid(stat.isFile() && stat.nlink === 1);
    const input = readReviewInput(path);
    fingerprint.update(name).update('\0').update(input.sha256);
    return input.data;
  };
  for (const head of evidence.heads) {
    valid(
      head &&
        typeof head.code === 'string' &&
        head.code &&
        !codes.has(head.code) &&
        Number.isInteger(head.version) &&
        head.version > 0 &&
        head.version <= 4294967295
    );
    codes.add(head.code);
    let id = head.editionId;
    for (let version = head.version; version > 0; version--) {
      valid(
        typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) && !seen.has(id)
      );
      seen.add(id);
      const entry = load('inventory-' + id + '.json');
      valid(
        entry?.id === id &&
          entry.objectKey === head.code &&
          entry.version === version &&
          entry.category === 'inventory'
      );
      editions.push(entry);
      id = entry.previousEditionId;
    }
    valid(id === null);
    const mapping = load('333-' + head.editionId + '.json');
    valid(mapping?.code === head.code);
    mappings.push(mapping);
  }
  return {
    packet: { editions, mappings, units: descriptor.units, grants: descriptor.grants },
    summary: { editions: editions.length, mappings: mappings.length, sha256: fingerprint.digest('hex') },
  };
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const grouped = args[0] === '--units';
    const [snapshotPath, packetPath, evidencePath, ...rest] = args.slice(grouped ? 3 : 0);
    check(snapshotPath && !rest.length && packetPath !== '' && evidencePath !== '', 'ARGS');
    const snapshot = readReviewInput(snapshotPath);
    const packet = packetPath ? readReviewInput(packetPath) : null;
    const evidence = evidencePath ? readReviewInput(evidencePath) : null;
    check(!packet || packet.data, 'PACKET');
    const refs = grouped ? readReviewInput(args[1]) : null;
    const dictionary = grouped ? readReviewInput(args[2]) : null;
    const receipts =
      grouped && packet?.data?.format !== undefined
        ? fromReceipts(packetPath, packet.data, evidence?.data)
        : null;
    const result = reviewMappings(
      snapshot.data,
      receipts?.packet ?? packet?.data,
      evidence?.data,
      grouped ? { refs: refs.data, dictionary: dictionary.data } : undefined
    );
    if (receipts) result.receipts = receipts.summary;
    if (grouped)
      Object.assign(result.unitScope, { refsSha256: refs.sha256, dictionarySha256: dictionary.sha256 });
    if (evidence) result.evidenceSha256 = evidence.sha256;
    const totals = {};
    for (const { status } of result.cases) totals[status] = (totals[status] ?? 0) + 1;
    // Keep byte-level compatibility with the retained Windows review artifact.
    const report = {
      snapshotSha256: snapshot.sha256,
      packetSha256: packet?.sha256 ?? null,
      totals,
      ...result,
    };
    process.stdout.write(JSON.stringify(report) + '\r\n');
  } catch (error) {
    console.error(/^INVENTORY_[A-Z_]+$/.test(error?.code) ? error.code : 'INVENTORY_REVIEW_INPUT');
    process.exitCode = 1;
  }
}
