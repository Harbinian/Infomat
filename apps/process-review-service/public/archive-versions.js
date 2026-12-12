import {activeBaselines} from './batch-versions.js';

// Selection is explicit. Two materials with the same display name can be different snapshots.
export function archiveVersions(state) {
  const materials = new Map(state.materials.map(item => [item.id,item]));
  const batches = new Map(state.batches.map(item => [item.id,item]));
  const inventory = new Map((state.reviewRound?.entries ?? []).map(item => [item.materialId,item]));
  const versions = [];
  for (const batchId of state.reviewPriorityPlan?.batchIds ?? []) {
    const batch = batches.get(batchId);
    for (const base of batch ? activeBaselines(batch) : []) {
      const entry = inventory.get(base);
      if (!entry) continue;
      const choices = [materials.get(base), ...state.materials.filter(m => m.batchVersion?.batchId===batchId && m.batchVersion.baselineId===base)];
      for (const material of choices.filter(Boolean)) {
        const file = material.batchVersion?.fileName || entry.relativePath;
        const version = material.batchVersion ? '批次第'+material.batchVersion.number+'版' : '基准版';
        versions.push({id:material.id,base,batchId,name:material.name,version,file,relativePath:entry.relativePath,
          sha256:material.sha256,position:batch.priorityPlan?.position});
      }
    }
  }
  return versions;
}
