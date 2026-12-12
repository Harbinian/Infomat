export const activeBatchVersion = (batch,baselineId) => batch.selectedMaterialVersions?.[baselineId] || baselineId;
export const activeBaselines = batch => batch.materialIds.filter(id => !batch.reviewRemovals?.[id]);
export const hasCurrentPlan = batch => !batch.materialIds.length || activeBaselines(batch).length > 0;
export function removalFor(state, materialId) {
  const material = state.materials.find(item => item.id === materialId);
  const baselineId = material?.batchVersion?.baselineId || materialId;
  for (const batch of state.batches || []) {
    const removal = batch.reviewRemovals?.[baselineId];
    if (removal) return removal;
  }
}
export const activeBatchMaterialIds = batch => activeBaselines(batch).map(id => activeBatchVersion(batch,id));
export const walkBatchChoices = batches => batches.filter(batch => activeBaselines(batch).length > 0)
  .map(batch => ({value:batch.id,label:batch.title}));
export const batchVersions = (state,batch,baselineId) => state.materials.filter(material =>
  material.batchVersion?.batchId === batch.id && material.batchVersion.baselineId === baselineId);

export function isPendingBatchVersion(batch,material) {
  const version = material?.batchVersion;
  return Boolean(batch && version && version.batchId === batch.id && !version.selectedAt &&
    activeBaselines(batch).includes(version.baselineId) && material.predecessorId === activeBatchVersion(batch,version.baselineId));
}

export function pendingBatchVersions(state) {
  const batches = new Map(state.batches.map(batch => [batch.id,batch]));
  return state.materials.filter(material => isPendingBatchVersion(batches.get(material.batchVersion?.batchId),material))
    .sort((a,b) => (b.batchVersion.submittedAt || '').localeCompare(a.batchVersion.submittedAt || ''));
}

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
  for (const batch of state.batches) {
    const entries=batch.reviewRemovals;
    if (entries===undefined) continue;
    if (!entries || typeof entries!=='object' || Array.isArray(entries)) return false;
    for (const [id,entry] of Object.entries(entries)) {
      if (!entry || id!==entry.baselineId || entry.batchId!==batch.id || !batch.materialIds.includes(id) ||
          !materials.has(id) || !materials.has(entry.sourceMaterialId) || !batches.has(entry.targetBatchId) ||
          entry.targetBatchId===batch.id || !entry.actorId || !entry.at) return false;
      const target=materials.get(entry.targetMaterialId);
      if (!target || entry.targetVersion!==(target.batchVersion?.number || 1) ||
          (target.batchVersion && target.batchVersion.batchId!==entry.targetBatchId)) return false;
    }
  }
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
