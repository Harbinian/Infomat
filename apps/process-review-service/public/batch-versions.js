export const activeBatchVersion = (batch,baselineId) => batch.selectedMaterialVersions?.[baselineId] || baselineId;
export const activeBatchMaterialIds = batch => batch.materialIds.map(id => activeBatchVersion(batch,id));
export const walkBatchChoices = batches => batches.filter(batch => batch.materialIds.length > 0)
  .map(batch => ({value:batch.id,label:batch.title}));
export const batchVersions = (state,batch,baselineId) => state.materials.filter(material =>
  material.batchVersion?.batchId === batch.id && material.batchVersion.baselineId === baselineId);

export function isBatchReviewMaterial(batch,material) {
  if (!material) return false;
  const version = material.batchVersion;
  return version ? version.batchId === batch.id && batch.materialIds.includes(version.baselineId) && Boolean(version.selectedAt)
    : batch.materialIds.includes(material.id);
}

export function validBatchVersions(state) {
  const materials = new Map(state.materials.map(material => [material.id,material]));
  const batches = new Map(state.batches.map(batch => [batch.id,batch]));
  const slots = new Set();
  for (const material of state.materials) {
    if (material.batchVersion === undefined) continue;
    const version = material.batchVersion;
    if (!version || !batches.has(version.batchId) || !materials.get(version.baselineId) || materials.get(version.baselineId).batchVersion ||
      !Number.isSafeInteger(version.number) || version.number < 2) return false;
    const parent = materials.get(material.predecessorId);
    if (!parent || (parent.id !== version.baselineId && (parent.batchVersion?.batchId !== version.batchId ||
      parent.batchVersion.baselineId !== version.baselineId || parent.batchVersion.number >= version.number ||
      !parent.batchVersion.selectedAt))) return false;
    const key = JSON.stringify([version.batchId,version.baselineId,version.number]);
    if (slots.has(key)) return false;
    slots.add(key);
  }
  for (const batch of state.batches) {
    const selections = batch.selectedMaterialVersions;
    if (selections === undefined) continue;
    if (!selections || typeof selections !== 'object' || Array.isArray(selections)) return false;
    for (const [baselineId,materialId] of Object.entries(selections)) {
      const version = materials.get(materialId)?.batchVersion;
      if (!version || version.batchId !== batch.id || version.baselineId !== baselineId || !version.selectedAt ||
        !Object.hasOwn(batch.coverage || {},materialId)) return false;
    }
  }
  return true;
}
