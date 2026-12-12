// The public example uses synthetic snapshot and graph identifiers.
export const salesOrderCountersignFinding = {
  materialDigest: '1e6f31535b36f0225da9a83bed21b91e182337ab2a449b65f5f7d34a16772bd8',
  reason: '缺少独立的公司领导会签节点',
  judgment: 'behavior_example_decision',
  release: 'behavior_example_release',
  branches: [
    {
      drafting: 'behavior_example_draft_a',
      incoming: 'relation_example_in_a',
      outgoing: 'relation_example_out_a'
    },
    {
      drafting: 'behavior_example_draft_b',
      incoming: 'relation_example_in_b',
      outgoing: 'relation_example_out_b'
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
