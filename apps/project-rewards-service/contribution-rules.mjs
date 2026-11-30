// Business decisions confirmed in this conversation on 2026-11-27.
// Valid non-PMO scores remain in the sample despite exit, cancellation or zero contribution.
export const contributionRules = Object.freeze({
  version: 'accepted-contribution-v1',
  retainExitedContributions: true,
  pmoOwnPenalty: true,
  scoreWeight: 'planned-task-points',
  scoreFrozenAtCutoff: true,
  partialAcceptedQualified: true,
  rounding: 'floor-fen-per-role',
  pmoSampleScope: 'all-valid',
});
