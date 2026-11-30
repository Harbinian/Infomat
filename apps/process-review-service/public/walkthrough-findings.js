export function countersignHandoffReasons(handoff) {
  const endpoints = new Set([handoff?.source?.node, handoff?.target?.node]);
  return [...endpoints].filter(node => node?.behavior_name && node.countersign_all_required === true &&
    Array.isArray(node.countersign_target_departments) &&
    node.countersign_target_departments.some(name => typeof name === 'string' && name.trim()))
    .map(node => `必需会签列在「${node.behavior_name}」步骤内`);
}
