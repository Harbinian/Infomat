// These V9 interfaces define who acts without changing the organization's position catalog.
const inventoryProcesses = new Set(['main', 'reuse', 'catalog', 'enums', 'dqn']
  .map(name => `process_erp_inventory_${name}_v9`));

const dataRoles = new Map([
  ['inv_d_app', {field:'inv_f_app_applicant', scope:'applicant', label:'原申请人', wording:'申请人办理'}],
  ['inv_d_catalog', {field:'inv_f_catalog_owner', scope:'class_owner', label:'分类归口部门负责人', wording:'该部门负责人承担'}],
  ['inv_d_notice', {field:'inv_f_notice_dept', scope:'notice_owner', label:'DQN 责任单位', wording:'本通告记载的责任单位'}]
]);

export const inventoryLaneLabels = new Map(
  [...dataRoles.values()].map(({scope, label}) => [scope, label]).concat([['mdm_system', 'MDM 自动执行']])
);

const executionPlans = new WeakMap();
function executionEntry(node, doc) {
  if (!inventoryProcesses.has(doc?.process?.process_ref) || doc.schema_version !== 'process-governance-v9') return;
  const material = doc.migration?.reference_materials?.find(m => m.material_ref === 'inv_mat_mdm_execution');
  if (!material) return;
  let plan = executionPlans.get(material);
  if (!plan || plan.source !== material.readable_text) {
    const rows = new Map();
    try {
      const data = JSON.parse(material.readable_text);
      if (data.status !== 'process_design' || data.process_ref !== doc.process.process_ref || !Array.isArray(data.nodes)) return;
      for (const row of data.nodes) {
        if (!row?.behavior_ref || rows.has(row.behavior_ref) || row.system_name !== 'MDM平台') return;
        rows.set(row.behavior_ref, row);
      }
    } catch { return; }
    plan = {source:material.readable_text, rows};
    executionPlans.set(material, plan);
  }
  return plan.rows.get(node.behavior_ref);
}

function isSystemStep(node, rule, entry) {
  return entry?.execution_kind === 'mdm_automatic' && !node.current_actor_role &&
    node.actor_assignment_mode === 'fixed_department' && !node.walkthrough_actor_kind &&
    !node.countersign_all_required && !node.countersign_target_departments?.length &&
    rule === '系统自动执行（MDM平台），按本节点已登记的依据办理，不分配人工岗位。';
}

export function inventoryExecutionSummary(node, doc) {
  const entry = executionEntry(node, doc);
  if (!entry) return '';
  let label;
  if (isSystemStep(node,node.actor_position_rule,entry)) label = 'MDM 自动办理';
  if (entry.execution_kind === 'mdm_with_business_exception') label = 'MDM 先核对，仅有业务疑义时由人判断';
  if (entry.execution_kind === 'human_business_input') label = '人员提供事实或作出决定，MDM 自动记回并流转';
  if (!label) return '';
  if (entry.requires_u8 === 'read') return label + ' · 依赖用友接口的实际查询结果';
  if (entry.requires_u8 === 'controlled_write_and_readback') return label + ' · 用友写入须获授权并回查';
  return label;
}

export function inventoryExecutionActor(node, document, departments) {
  if (document?.schema_version !== 'process-governance-v9' ||
      !inventoryProcesses.has(document.process?.process_ref)) return null;
  const role = node.current_actor_role?.trim() || '';
  const rule = node.actor_position_rule || '';
  if (isSystemStep(node,rule,executionEntry(node,document))) {
    const label = inventoryLaneLabels.get('mdm_system');
    return {role:label,department:'',status:'scope',scope:'mdm_system',scopeLabel:label,reason:rule};
  }
  // An attributed decision may reuse the immediately preceding recorded human conclusion.
  if (node.node_type === 'decision' && node.walkthrough_actor_kind === 'documented_role' &&
      node.actor_assignment_mode === 'dynamic_from_data' && !node.countersign_all_required &&
      !node.countersign_target_departments?.length) {
    const reference = /^沿用 (inv_b_\w+) 已记录的判断，按 (inv_d_\w+)\.(inv_f_\w+) 确定判断人。$/.exec(rule);
    if (!reference) return null;
    const [, previousRef, dataRef, fieldRef] = reference;
    const predecessors = document.flow_relations?.filter(edge => edge.to_behavior_ref === node.behavior_ref) || [];
    const sources = document.behaviors?.filter(step => step.behavior_ref === previousRef) || [];
    const source = sources[0];
    if (predecessors.length !== 1 || predecessors[0].from_behavior_ref !== previousRef ||
        sources.length !== 1 || source.node_type !== 'action' || source.actor_assignment_mode !== 'dynamic_from_data' ||
        source.actor_department_data_ref !== dataRef || dataRoles.get(dataRef)?.field !== fieldRef) return null;
    const actor = inventoryExecutionActor(source, document, departments);
    return actor?.status === 'scope' && actor.role === role ? {...actor, reason:rule} : null;
  }
  if (node.walkthrough_actor_kind === 'documented_role' && node.actor_assignment_mode === 'fixed_department') {
    const [department, position, ...extra] = role.split(' / ');
    const declaration = `业务确认的固定执行岗位：${role}。`;
    const inDigitalOffice = department === '经营发展部' && rule === declaration + '所属机构：经营发展部数字工程室。';
    if (departments.includes(department) && position && !extra.length &&
        (rule === declaration || inDigitalOffice)) {
      return {role, department, status:'explicit', reason:rule};
    }
  }
  if (role || node.walkthrough_actor_kind || node.node_type !== 'action' ||
      node.countersign_all_required || node.countersign_target_departments?.length) return null;
  if (node.actor_assignment_mode === 'dynamic_from_data') {
    const binding = dataRoles.get(node.actor_department_data_ref);
    const fields = rule.match(/\binv_f_\w+/g) || [];
    if (!binding || fields.length !== 1 || fields[0] !== binding.field || !rule.includes(binding.wording)) return null;
    const object = document.data_objects?.find(item => item.data_ref === node.actor_department_data_ref);
    if (!object?.fields?.some(field => field.field_ref === binding.field) ||
        !object.behavior_links?.some(link => link.operation === 'use' && link.behavior_ref === node.behavior_ref)) return null;
    return {role:binding.label, department:'', status:'scope', scope:binding.scope, scopeLabel:binding.label, reason:rule};
  }
  if (node.behavior_ref !== 'inv_b_issue' || node.actor_assignment_mode !== 'fixed_department') return null;
  const material = document.migration?.reference_materials?.find(item => item.material_ref === 'inv_mat_system_issue');
  if (!material) return null;
  let machine;
  try { machine = JSON.parse(material.readable_text); } catch { return null; }
  if (machine?.execution_kind !== 'system_automatic' || machine.behavior_ref !== node.behavior_ref ||
      machine.system_name !== 'MDM平台' || !rule.includes('系统自动执行（MDM平台）') ||
      !rule.includes('不分配人工岗位')) return null;
  const edge = (from, to) => document.flow_relations?.some(relation =>
    relation.from_behavior_ref === from && relation.to_behavior_ref === to);
  if (!edge(machine.human_trigger_ref, machine.precondition_ref) ||
      !edge(machine.precondition_ref, node.behavior_ref) || !edge(node.behavior_ref, machine.human_check_ref)) return null;
  const label = inventoryLaneLabels.get('mdm_system');
  return {role:label, department:'', status:'scope', scope:'mdm_system', scopeLabel:label, reason:rule};
}
