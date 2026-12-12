// Offline V8/V9 chain check. See scripts/README.md for inputs, exit codes and replay.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { createAuthoringContracts } from './authoring-contracts.js';

const serviceRequire = createRequire(new URL('../../apps/structured-output-service/package.json', import.meta.url));
const Ajv = serviceRequire('ajv/dist/2020');
const native = createAuthoringContracts({ Ajv2020: Ajv });
const ajv = new Ajv({ allErrors: true, ownProperties: true });
const text = { type: 'string', pattern: '\\S' };
const identifier = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_.-]*$' };
const hash = { type: 'string', pattern: '^[0-9a-f]{64}$' };
const bool = { type: 'boolean' };
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const list = (items, minItems = 0) => ({ type: 'array', items, minItems, uniqueItems: true });
const dict = values => ({ type: 'object', propertyNames: identifier, additionalProperties: values });
const obj = (properties, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false });
const basis = obj({ status: { enum: ['candidate', 'confirmed'] }, source: text });
const pair = obj({ from: identifier, to: identifier });
const endpoint = obj({ binding: identifier, node: identifier });
const writeEndpoint = { anyOf: [identifier, obj({ binding: identifier, node: identifier, state: identifier })] };
const operation = { enum: ['create', 'use', 'update'] };
const registrySchema = obj({
  format: { const: 'chain-registry-v1' }, id: identifier, revision: text, basis,
  types: dict(list(text, 1)),
  objects: dict(obj({ name: text, fields: dict(identifier), state_field: identifier }, ['name', 'fields'])),
  roles: dict(list(text, 1)), role_catalog_complete: bool, systems: dict(list(text, 1)),
  state_machines: dict(obj({ states: list(identifier, 1), initial: list(identifier, 1),
    terminal: list(identifier, 1), allowed: list(pair) })),
  sod_rules: dict(obj({ level: { enum: ['role', 'person'] }, left_operation: operation, right_operation: operation, source: text }))
});
const manifestSchema = obj({
  format: { const: 'chain-manifest-v1' }, chain_id: identifier, basis,
  registry: obj({ id: identifier, revision: text, sha256: hash }),
  processes: list(obj({ process_ref: text, schema_version: { enum: ['process-governance-v8', 'process-governance-v9'] },
    path: text, sha256: hash }), 2),
  bindings: dict(obj({ process_ref: text, data_ref: text, object: identifier, fields: dict(text), complete: bool })),
  nodes: dict(obj({ process_ref: text, behavior_ref: text, system: nullable(identifier) })),
  handoffs: list(obj({ id: identifier, kind: { enum: ['same_object', 'reference'] }, from: endpoint, to: endpoint,
    fields: list(obj({ from: identifier, to: identifier, required: bool }), 1),
    guaranteed_fields: nullable(list(identifier)), transfer_method: nullable(text), condition: text },
    ['id', 'kind', 'from', 'to', 'fields', 'guaranteed_fields', 'transfer_method']), 1),
  transitions: list(obj({ id: identifier, binding: identifier, node: identifier, from: identifier, to: identifier,
    lifecycle_event_ref: nullable(text), source: text })),
  complete_state_graphs: list(identifier),
  parallel_writes: list(obj({ id: identifier, left: writeEndpoint, right: writeEndpoint, same_instance: nullable(bool), source: text })),
  sod_checks: list(obj({ id: identifier, rule: identifier, left: endpoint, right: endpoint, source: text }))
});

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}
function member(dictionary, key, location) {
  requireValue(Object.hasOwn(dictionary, key), location + ' 引用不存在：' + key);
  return dictionary[key];
}
function readJson(file) {
  const bytes = fs.readFileSync(file);
  return { file: fs.realpathSync(file), digest: createHash('sha256').update(bytes).digest('hex'),
    value: JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')) };
}
function checkShape(schema, value, name) {
  if (!ajv.validate(schema, value)) throw new Error(name + '：' + ajv.errorsText(ajv.errors, { separator: ' / ' }));
}
function uniqueIds(items, key, location) {
  requireValue(new Set(items.map(item => item[key])).size === items.length, location + ' 的标识重复');
}
function local(items, key, ref, parent) {
  const index = items.findIndex(item => item[key] === ref);
  requireValue(index >= 0, parent + ' 找不到 ' + ref);
  return { value: items[index], at: parent + '/' + index };
}
function loadInputs(regFile, manFile) {
  const reg = readJson(regFile), man = readJson(manFile);
  checkShape(registrySchema, reg.value, 'registry');
  checkShape(manifestSchema, man.value, 'manifest');
  const m = man.value, r = reg.value;
  requireValue(m.registry.id === r.id && m.registry.revision === r.revision && m.registry.sha256 === reg.digest,
    'registry 身份、版本或 SHA-256 与 manifest 不一致');
  uniqueIds(m.processes, 'process_ref', 'processes');
  for (const key of ['handoffs', 'transitions', 'parallel_writes', 'sod_checks']) uniqueIds(m[key], 'id', key);
  for (const [id, object] of Object.entries(r.objects)) {
    for (const type of Object.values(object.fields)) member(r.types, type, id);
    if (object.state_field) member(object.fields, object.state_field, id + '.state_field');
  }
  for (const [id, machine] of Object.entries(r.state_machines)) {
    requireValue(member(r.objects, id, 'state_machines').state_field, id + ' 缺少状态字段');
    for (const state of [...machine.initial, ...machine.terminal, ...machine.allowed.flatMap(e => [e.from, e.to])])
      requireValue(machine.states.includes(state), id + ' 未定义状态 ' + state);
  }
  const sources = new Map();
  for (const input of m.processes) {
    const source = readJson(path.resolve(path.dirname(man.file), input.path));
    requireValue(source.digest === input.sha256, input.path + ' SHA-256 不匹配');
    requireValue(source.value?.schema_version === input.schema_version &&
      source.value?.process?.process_ref === input.process_ref, input.path + ' 原生版本或 process_ref 不匹配');
    const result = native.processGovernanceValidationResult(source.value);
    requireValue(result.valid, input.path + ' 单流程校验失败：' + JSON.stringify(result.errors.slice(0, 5)));
    sources.set(input.process_ref, source);
  }
  function document(ref) {
    requireValue(sources.has(ref), '未登记流程 ' + ref);
    return sources.get(ref).value;
  }
  const bindings = new Map(), nodes = new Map();
  const boundObjects = new Set(), boundNodes = new Set();
  for (const [id, spec] of Object.entries(m.bindings)) {
    const object = member(r.objects, spec.object, 'bindings/' + id);
    const localKey = JSON.stringify([spec.process_ref, spec.data_ref]);
    requireValue(!boundObjects.has(localKey), id + ' 局部对象已绑定');
    boundObjects.add(localKey);
    const data = local(document(spec.process_ref).data_objects, 'data_ref', spec.data_ref, spec.process_ref + '#/data_objects');
    const fields = new Map();
    for (const [name, ref] of Object.entries(spec.fields)) {
      member(object.fields, name, 'bindings/' + id);
      fields.set(name, local(data.value.fields, 'field_ref', ref, data.at + '/fields'));
    }
    requireValue(new Set(Object.values(spec.fields)).size === fields.size, id + ' 单一字段映射多义');
    bindings.set(id, { ...spec, data, fields, objectSpec: object });
  }
  for (const [id, spec] of Object.entries(m.nodes)) {
    const localKey = JSON.stringify([spec.process_ref, spec.behavior_ref]);
    requireValue(!boundNodes.has(localKey), id + ' 节点已绑定');
    boundNodes.add(localKey);
    if (spec.system !== null) member(r.systems, spec.system, 'nodes/' + id);
    const node = local(document(spec.process_ref).behaviors, 'behavior_ref', spec.behavior_ref, spec.process_ref + '#/behaviors');
    nodes.set(id, { ...spec, ...node });
  }
  function resolve(ep) {
    const binding = bindings.get(ep.binding), node = nodes.get(ep.node);
    requireValue(binding && node && binding.process_ref === node.process_ref, '节点与对象绑定无效：' + JSON.stringify(ep));
    const links = binding.data.value.behavior_links.flatMap((value, i) => value.behavior_ref === node.behavior_ref
      ? [{ value, at: binding.data.at + '/behavior_links/' + i }] : []);
    return { binding, node, links };
  }
  return { reg, man, r, m, sources, bindings, resolve };
}

function endpointEvidence(ep, sources) {
  const { binding, node, links } = ep;
  const forms = sources.get(node.process_ref).value.forms;
  const formSources = [];
  forms.forEach((form, fi) => form.areas.forEach((area, ai) => area.items.forEach((item, ii) => {
    if (item.business_data_ref !== binding.data_ref) return;
    item.source_links.forEach((s, si) => {
      if (s.source_system_name) formSources.push({
        field_ref: item.data_field_ref, source_system_name: s.source_system_name,
        at: binding.process_ref + '#/forms/' + fi + '/areas/' + ai + '/items/' + ii + '/source_links/' + si
      });
    });
  })));
  return { behavior_ref: node.behavior_ref, data_ref: binding.data_ref, object: binding.object, system: node.system,
    operations: links.map(({ value, at }) => ({ operation: value.operation, record_scope: value.record_scope ?? null,
      presence: value.presence ?? null, updated_field_refs: value.updated_field_refs, at })),
    declared_sources: binding.data.value.source_relations.map((s, i) => ({ ...s, at: binding.data.at + '/source_relations/' + i })),
    form_field_sources: formSources };
}

function validateChain(context) {
  const { r, m, sources, resolve } = context;
  const confirmed = r.basis.status === 'confirmed' && m.basis.status === 'confirmed';
  const findings = [];
  const handoffs = [];
  function check(rule, subject, result, reason, evidence, trusted = confirmed) {
    const status = result === null || !trusted ? 'insufficient' : result ? 'pass' : 'conflict';
    findings.push({ rule, subject, status, reason, evidence: [...new Set(evidence)],
      ...(result !== null && !trusted ? { candidate_result: result ? 'match' : 'mismatch' } : {}) });
  }
  function checkHandoff(h, index) {
    const a = resolve(h.from), b = resolve(h.to);
    const ref = 'manifest#/handoffs/' + index;
    requireValue(a.node.process_ref !== b.node.process_ref, h.id + ' 交接两端应为不同流程');
    requireValue(h.kind !== 'same_object' || a.binding.object === b.binding.object, h.id + ' 同对象绑定不一致');
    const pointers = [ref, a.node.at, a.binding.data.at, b.node.at, b.binding.data.at];
    const produced = a.links.filter(l => ['create', 'update'].includes(l.value.operation));
    const consumers = b.links.filter(l => h.kind === 'same_object' ? l.value.operation === 'use' :
      ['use', 'create', 'update'].includes(l.value.operation));
    handoffs.push({ id: h.id, kind: h.kind, from: endpointEvidence(a, sources), to: endpointEvidence(b, sources) });
    function available(link, binding) {
      // V8 has no presence declaration. Its field coverage needs the explicit sidecar guarantee below.
      if (link.record_scope === 'pending_confirmation' || binding.data.value.record_model === 'pending_confirmation') return false;
      return !Object.hasOwn(link, 'presence') || link.presence === 'required' ||
        (Boolean(h.condition) && ['conditional', 'if_exists'].includes(link.presence));
    }
    if (h.guaranteed_fields !== null)
      for (const key of h.guaranteed_fields) requireValue(a.binding.fields.has(key), h.id + ' 交付保证引用未映射字段 ' + key);
    for (const [i, pair] of h.fields.entries()) {
      const name = h.id + '/' + pair.from + '→' + pair.to;
      const fromType = member(a.binding.objectSpec.fields, pair.from, name);
      const toType = member(b.binding.objectSpec.fields, pair.to, name);
      requireValue(h.kind !== 'same_object' || pair.from === pair.to, name + ' 同一对象交付必须对应同一全局字段');
      const x = a.binding.fields.get(pair.from), y = b.binding.fields.get(pair.to);
      const evidence = [ref + '/fields/' + i, ...pointers, ...[x, y].filter(Boolean).map(f => f.at)];
      const missing = [!x && a.binding, !y && b.binding].filter(Boolean);
      const mapped = !missing.length;
      const requiredMissing = pair.required && missing.some(binding => binding.complete);
      const missingSide = [!x && '上游 ' + a.binding.data_ref + '/' + pair.from,
        !y && '下游 ' + b.binding.data_ref + '/' + pair.to].filter(Boolean);
      check('IF-01', name, mapped ? true : requiredMissing ? false : null,
        mapped ? '两个局部字段均解析到各自对象。' : '缺少字段绑定：' + missingSide.join('、') +
          (requiredMissing ? '；已声明相应映射完整。' : '；覆盖范围尚未确定。'), evidence);
      const typeMatch = mapped && fromType === toType && r.types[fromType].includes(x.value.field_type) &&
        r.types[toType].includes(y.value.field_type);
      check('IF-02', name, mapped ? typeMatch : null, mapped
        ? '本地字段类型 ' + x.value.field_type + ' → ' + y.value.field_type + '，注册类型 ' + fromType + ' → ' + toType
        : '缺少字段，无法比对类型。', evidence);
      if (!pair.required) continue;
      const coverage = [...evidence, ...produced.map(l => l.at), ...consumers.map(l => l.at)];
      // Object-level use/create has no per-field input/output list. Even a mandatory update
      // can run on a branch; only a handoff-specific guarantee establishes delivery.
      const explicitlyAbsent = h.guaranteed_fields !== null && !h.guaranteed_fields.includes(pair.from);
      const hasWriter = produced.some(({ value }) => available(value, a.binding) && (value.operation === 'create' ||
        (x && value.updated_field_refs.includes(x.value.field_ref))));
      const hasReader = consumers.some(({ value }) => available(value, b.binding) && (h.kind === 'same_object' ? value.operation === 'use' :
        value.operation !== 'update' || (y && value.updated_field_refs.includes(y.value.field_ref))));
      const gaps = [!mapped && '两端字段绑定', !hasWriter && '匹配的上游写入', !hasReader && '匹配的下游办理',
        h.guaranteed_fields === null && '字段级交付保证'].filter(Boolean);
      let coverageResult = null, reason = '缺少' + gaps.join('、') + '。';
      if (explicitlyAbsent) {
        coverageResult = false;
        reason = '已列出的完整交付保证未包含必需字段。';
      } else if (mapped && hasWriter && hasReader && h.guaranteed_fields !== null) {
        coverageResult = true;
        reason = '字段交付保证与两端操作吻合。';
      }
      check('IF-03', name, coverageResult, reason, coverage);
    }
    const systems = [a.node.system, b.node.system];
    check('IF-04', h.id, systems.includes(null) ? null : systems[0] === systems[1] || h.transfer_method !== null,
      systems.includes(null) ? '节点承载系统未绑定，表单取值来源不能代填。' :
        '节点系统 ' + systems.join(' → ') + '，交接方式 ' + (h.transfer_method ?? '未声明'), pointers);
  }
  m.handoffs.forEach(checkHandoff);

  const aliasIndex = new Map();
  for (const [role, aliases] of Object.entries(r.roles)) for (const alias of aliases) {
    const matches = aliasIndex.get(alias) || [];
    matches.push(role);
    aliasIndex.set(alias, matches);
  }
  for (const [alias, roles] of aliasIndex) check('RL-04', alias, roles.length === 1,
    '登记的别名对应 ' + roles.join(', '), roles.map(id => 'registry#/roles/' + id), true);
  if (!aliasIndex.size) check('RL-04', m.chain_id, null, '岗位别名表为空。', ['registry#/roles']);
  for (const [ref, doc] of sources) doc.value.behaviors.forEach((node, i) => {
    if (node.node_type !== 'action' && !node.current_actor_role) return;
    const pointer = ref + '#/behaviors/' + i;
    const matched = aliasIndex.get(node.current_actor_role) || [];
    check('RL-01', node.behavior_ref, matched.length === 1 ? true : r.role_catalog_complete ? false : null,
      '岗位原值 ' + JSON.stringify(node.current_actor_role) + '，匹配 ' + (matched.join(', ') || '未登记'),
      [pointer + '/current_actor_role', 'registry#/roles']);
    const fixed = node.actor_assignment_mode === 'fixed_department';
    check('RL-03', node.behavior_ref, fixed && node.current_actor_role ? true : null,
      fixed ? (node.current_actor_role ? '固定分派的岗位原值可定位。' : '缺少固定执行主体。') :
        '动态执行主体需按办件取值核对。', [pointer + '/actor_assignment_mode', pointer + '/current_actor_role'], true);
  });
  const coveredRules = new Set();
  for (const [i, c] of m.sod_checks.entries()) {
    const policy = member(r.sod_rules, c.rule, c.id);
    coveredRules.add(c.rule);
    const a = resolve(c.left), b = resolve(c.right);
    const roles = [a, b].map(e => aliasIndex.get(e.node.value.current_actor_role) || []);
    const operations = a.links.some(l => l.value.operation === policy.left_operation) &&
      b.links.some(l => l.value.operation === policy.right_operation);
    const staticRoles = roles.every(ids => ids.length === 1) && [a, b].every(e => e.node.value.actor_assignment_mode === 'fixed_department');
    const result = policy.level === 'role' && operations && staticRoles ? roles[0][0] !== roles[1][0] : null;
    check('RL-02', c.id, result, policy.level === 'person' ? '人员级互斥需要同一办件的实际办理人。' :
      '比较互斥活动的实际数据操作与归一岗位 ' + roles.map(ids => ids.join('|') || '?').join(' / '),
      ['manifest#/sod_checks/' + i, 'registry#/sod_rules/' + c.rule, a.node.at, b.node.at,
        ...a.links.map(l => l.at), ...b.links.map(l => l.at)]);
  }
  for (const id of Object.keys(r.sod_rules)) if (!coveredRules.has(id))
    check('RL-02', id, null, '互斥规则尚未绑定活动。', ['registry#/sod_rules/' + id]);
  if (!Object.keys(r.sod_rules).length) check('RL-02', m.chain_id, null, '未提供适用的职责分离政策。', ['registry#/sod_rules']);
  checkStates(context, check);
  return { findings, handoffs };
}

function reachable(start, edges, backwards = false) {
  const seen = new Set(start), queue = [...seen];
  for (const state of queue) for (const edge of edges) {
    const next = backwards ? edge.from : edge.to;
    if ((backwards ? edge.to : edge.from) !== state || seen.has(next)) continue;
    seen.add(next);
    queue.push(next);
  }
  return seen;
}

function checkStates({ r, m, resolve, bindings }, check) {
  const transitions = new Map(), uncovered = new Set();
  const complete = new Set(m.complete_state_graphs);
  for (const id of complete) member(r.state_machines, id, 'complete_state_graphs');
  for (const [i, t] of m.transitions.entries()) {
    const ep = resolve(t);
    const object = ep.binding.object;
    const status = ep.binding.fields.get(ep.binding.objectSpec.state_field);
    const evidence = ['manifest#/transitions/' + i, ep.node.at, ep.binding.data.at];
    const writes = ep.links.filter(l => l.value.operation === 'update');
    let supported = Boolean(status && writes.some(l => l.value.updated_field_refs.includes(status.value.field_ref)));
    evidence.push(...writes.map(l => l.at));
    if (t.lifecycle_event_ref !== null) {
      const routes = ep.binding.data.value.lifecycle.routes;
      let found = false;
      routes.forEach((route, ri) => route.events.forEach((event, ei) => {
        if (event.event_ref !== t.lifecycle_event_ref) return;
        found = true;
        requireValue(!event.trigger.behavior_ref || event.trigger.behavior_ref === ep.node.behavior_ref,
          t.id + ' 生命周期事件触发节点不一致');
        // The manifest explicitly interprets the lifecycle event as a business transition.
        supported = true;
        evidence.push(ep.binding.data.at + '/lifecycle/routes/' + ri + '/events/' + ei);
      }));
      requireValue(found, t.id + ' 找不到所绑定的生命周期事件');
    }
    transitions.set(t.id, { ...t, object, ep, writes, supported, evidence });
    check('ST-01', t.id, supported ? true : null, supported ? '转换绑定到状态字段更新或显式映射的生命周期事件。' :
      '缺少对应的本地状态更新依据。', evidence);
    const machine = r.state_machines[object];
    const allowed = machine?.allowed.some(e => e.from === t.from && e.to === t.to);
    check('ST-02', t.id, supported && machine ? allowed : null,
      t.from + ' → ' + t.to + (machine ? '，对照状态机白名单。' : '，未提供状态机白名单。'),
      [...evidence, 'registry#/state_machines']);
  }
  for (const [id, b] of bindings) {
    const state = b.fields.get(b.objectSpec.state_field);
    if (!state) continue;
    b.data.value.behavior_links.forEach((link, i) => {
      if (link.operation !== 'update' || !link.updated_field_refs.includes(state.value.field_ref)) return;
      const mapped = [...transitions.values()].some(t => t.binding === id && t.ep.node.behavior_ref === link.behavior_ref);
      if (!mapped) {
        uncovered.add(b.object);
        check('ST-01', id + '/' + link.behavior_ref, null,
          '原文更新状态字段，但没有起止业务状态的显式映射。', [state.at, b.data.at + '/behavior_links/' + i]);
      }
    });
  }
  if (!transitions.size) {
    if (!uncovered.size)
      check('ST-01', m.chain_id, null, '尚未绑定单据状态转换。', ['manifest#/transitions']);
    check('ST-02', m.chain_id, null, '没有可与白名单比较的转换。', ['manifest#/transitions', 'registry#/state_machines']);
  }
  const objects = new Set([...bindings.values()].filter(b => b.objectSpec.state_field).map(b => b.object));
  for (const t of transitions.values()) objects.add(t.object);
  if (!objects.size) check('ST-03', m.chain_id, null, '尚无已绑定的业务状态图。', ['manifest#/complete_state_graphs']);
  for (const object of objects) {
    const machine = r.state_machines[object];
    const edges = [...transitions.values()].filter(t => t.object === object);
    const evidence = ['manifest#/complete_state_graphs', 'registry#/state_machines', ...edges.flatMap(t => t.evidence)];
    if (!machine || !complete.has(object) || uncovered.has(object) || edges.some(e => !e.supported)) {
      check('ST-03', object, null, '状态机或已证实的完整图覆盖声明不足。', evidence);
      continue;
    }
    const fromStart = reachable(machine.initial, edges);
    const toEnd = reachable(machine.terminal, edges, true);
    const gaps = machine.states.filter(s => !fromStart.has(s) || !toEnd.has(s));
    check('ST-03', object, !gaps.length, gaps.length ? '从入口不可达或无路抵达终态：' + gaps.join(', ') :
      '所有声明状态均从入口可达并可抵达终态。', evidence);
  }
  if (!m.parallel_writes.length) check('ST-04', m.chain_id, null,
    '未声明同一业务实例上的并发写入场景。', ['manifest#/parallel_writes']);
  function writeContext(target) {
    if (typeof target === 'string') {
      const t = transitions.get(target);
      requireValue(t, '并发写入引用未声明转换：' + target);
      return t;
    }
    const ep = resolve(target), object = ep.binding.object;
    const writes = ep.links.filter(l => l.value.operation === 'update');
    return { ep, object, writes, from: target.state, supported: r.state_machines[object]?.states.includes(target.state),
      evidence: [ep.node.at, ep.binding.data.at, ...writes.map(l => l.at)] };
  }
  for (const [i, w] of m.parallel_writes.entries()) {
    const a = writeContext(w.left), b = writeContext(w.right);
    requireValue(a.ep.node.process_ref !== b.ep.node.process_ref, w.id + ' 需要两个不同流程的节点');
    const evidence = ['manifest#/parallel_writes/' + i, ...a.evidence, ...b.evidence];
    if (w.same_instance === false || a.object !== b.object || (a.supported && b.supported && a.from !== b.from)) {
      check('ST-04', w.id, true, '实例、对象或前置状态有明确区分。', evidence);
      continue;
    }
    function writeSet(t) {
      const localRefs = new Set(t.writes.flatMap(l => l.value.updated_field_refs));
      const mapped = new Set([...t.ep.binding.fields].filter(([, f]) => localRefs.has(f.value.field_ref)).map(([name]) => name));
      const known = t.writes.length > 0 && t.writes.every(l => l.value.updated_field_refs.length > 0) &&
        mapped.size === localRefs.size;
      return { mapped, known };
    }
    const left = writeSet(a), right = writeSet(b);
    const overlap = [...left.mapped].filter(f => right.mapped.has(f));
    const result = w.same_instance !== true || !a.supported || !b.supported ? null :
      overlap.length ? false : left.known && right.known ? true : null;
    check('ST-04', w.id, result, overlap.length ? '并发写入共同字段：' + overlap.join(', ') :
      '比较同一实例、同一前置状态下的写入字段。', evidence);
  }
}

function writeReport(file, report, protectedFiles) {
  const dest = path.resolve(file);
  requireValue(path.extname(dest).toLowerCase() === '.json', '报告输出应为 JSON');
  const stat = fs.lstatSync(dest, { throwIfNoEntry: false });
  if (stat) {
    requireValue(stat.isFile() && !protectedFiles.includes(fs.realpathSync(dest)), '报告目标与输入重合或非普通文件');
    const previous = readJson(dest).value;
    requireValue(previous?.format === report.format && previous.chain_id === report.chain_id, '目标已有其他内容');
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = path.join(path.dirname(dest), '.' + randomUUID() + '.tmp');
  try {
    fs.writeFileSync(tmp, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    if (stat) fs.renameSync(tmp, dest);
    else fs.linkSync(tmp, dest); // An unrelated file created concurrently must survive.
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

function main() {
  const { values } = parseArgs({ options: { registry: { type: 'string' }, manifest: { type: 'string' },
    out: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  const usage = 'node scripts/process-governance/validate-chain.mjs --registry <json> --manifest <json> [--out <report.json>]';
  if (values.help) { console.log(usage); return 0; }
  requireValue(values.registry && values.manifest, usage);
  const context = loadInputs(values.registry, values.manifest);
  const { findings, handoffs } = validateChain(context);
  const counts = { pass: 0, conflict: 0, insufficient: 0 };
  for (const f of findings) counts[f.status]++;
  const { m, r, reg, man, sources } = context;
  const report = {
    format: 'chain-conflict-report-v1', chain_id: m.chain_id,
    registry: { id: r.id, revision: r.revision, sha256: reg.digest, basis: r.basis },
    manifest: { sha256: man.digest, basis: m.basis },
    inputs: m.processes.map(p => ({ ...p, native_validation: 'pass' })),
    counts, status: counts.conflict ? 'conflict' : counts.insufficient ? 'insufficient' : 'pass', handoffs, findings
  };
  if (values.out) {
    writeReport(values.out, report, [reg.file, man.file, ...[...sources.values()].map(s => s.file)]);
    console.log(JSON.stringify({ file: values.out, status: report.status, counts }));
  } else console.log(JSON.stringify(report, null, 2));
  return counts.conflict ? 1 : counts.insufficient ? 3 : 0;
}
try {
  process.exitCode = main();
} catch (error) {
  console.error(JSON.stringify({ status: 'input_error', message: error.message }));
  process.exitCode = 2;
}
