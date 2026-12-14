// User-confirmed finding in the current sales-order release material snapshot.
export const salesOrderCountersignFinding = {
  materialDigest: '0a0f6249f2157744a4c4c792055eb9aa8cc0656e962fd222bdf873390725e888',
  reason: '缺少独立的公司领导会签节点',
  judgment: 'behavior_1788849447175b798bba6ce0948',
  release: 'behavior_178885081404992749d0373f4d',
  branches: [
    {
      drafting: 'behavior_1788849568077b20e51b47b1478',
      incoming: 'relation_17888497870115f0ce3d0976cf8',
      outgoing: 'relation_178885103863025ae6adad4f2c8'
    },
    {
      drafting: 'behavior_17888498804509c1bd8abceec58',
      incoming: 'relation_1788850037952450e50f84e0bf',
      outgoing: 'relation_17888510556857e2cf8de44939'
    }
  ]
};

export function confirmedHandoffReason(materialDigest, document, relation) {
  const finding = salesOrderCountersignFinding;
  if (materialDigest !== finding.materialDigest) return '';
  const branch = finding.branches.find(({ incoming, outgoing }) => [incoming, outgoing].includes(relation.relation_ref));
  if (!branch) return '';
  const draft = document.behaviors?.find(node => node.behavior_ref === branch.drafting);
  if (draft?.countersign_all_required !== true || !Array.isArray(draft.countersign_target_departments) ||
    !draft.countersign_target_departments.includes('公司领导')) return '';

  // Recheck the branch against the shared graph so a structural correction does not keep a stale finding.
  const connected = (document.flow_relations || []).filter(edge => edge.from_behavior_ref === branch.drafting || edge.to_behavior_ref === branch.drafting);
  if (connected.length !== 2 || !connected.includes(relation)) return '';
  const incoming = connected.find(edge => edge.relation_ref === branch.incoming);
  const outgoing = connected.find(edge => edge.relation_ref === branch.outgoing);
  return incoming?.from_behavior_ref === finding.judgment && incoming.to_behavior_ref === branch.drafting &&
    outgoing?.from_behavior_ref === branch.drafting && outgoing.to_behavior_ref === finding.release ? finding.reason : '';
}

export function countersignHandoffReasons(handoff) {
  const endpoints = new Set([handoff?.source?.node, handoff?.target?.node]);
  return [...endpoints].filter(node => node?.behavior_name && node.countersign_all_required === true &&
    Array.isArray(node.countersign_target_departments) &&
    node.countersign_target_departments.some(name => typeof name === 'string' && name.trim()))
    .map(node => `必需会签列在「${node.behavior_name}」步骤内`);
}
