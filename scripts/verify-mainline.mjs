// Read-only. Never change a repository, branch, workflow or access policy.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reviewHistory, testHistory } from './mainline-history.mjs';
const repo = 'Harbinian/Infomat';
const api = (path) =>
  JSON.parse(execFileSync('gh', ['api', 'repos/' + repo + path], { encoding: 'utf8', windowsHide: true }));
const policy = JSON.parse(readFileSync('architecture/required-checks.json', 'utf8'));
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--self-test') {
  const workflow = readFileSync(policy.workflow, 'utf8');
  for (const label of [policy.check, ...policy.steps])
    assert.equal(
      workflow.split(/\r?\n/).filter((l) => l.trim().replace(/^- /, '') === 'name: ' + label).length,
      1,
      'Missing or ambiguous job/step: ' + label
    );
  testHistory(policy);
  process.exit(0);
}
assert.ok(
  !args.length || (args.length === 2 && args[0] === '--since' && /^[a-f0-9]{40}$/.test(args[1])),
  'Use --self-test, --since BASE_SHA, or no arguments'
);
const meta = api('');
assert.equal(meta.full_name, repo);
assert.equal(meta.default_branch, policy.branch);
const branch = api('/branches/' + policy.branch);
const inventory = api('/actions/workflows?per_page=100');
assert.equal(inventory.total_count, inventory.workflows.length, 'Workflow inventory incomplete');
const workflows = inventory.workflows.filter((w) => w.path === policy.workflow && w.state === 'active');
const rules = api('/rules/branches/' + policy.branch);
const old = branch.protection?.required_status_checks;
const classic = old?.contexts?.includes(policy.check)
  ? api('/branches/' + policy.branch + '/protection')
  : null;
const protectedCheck = rules.filter(
  (r) =>
    r.type === 'required_status_checks' &&
    r.parameters.required_status_checks.some((c) => c.context === policy.check)
);
const pullRules = rules.filter((r) => r.type === 'pull_request');
const required = Boolean(classic) || protectedCheck.length > 0;
const sourceId = required
  ? Number(
      execFileSync('gh', ['api', 'apps/github-actions', '--jq', '.id'], {
        encoding: 'utf8',
        windowsHide: true,
      })
    )
  : undefined;
const sourcePinned = Boolean(
  sourceId &&
  (classic?.required_status_checks?.checks?.some(
    (check) => check.context === policy.check && check.app_id === sourceId
  ) ||
    protectedCheck.some((rule) =>
      rule.parameters.required_status_checks.some(
        (check) => check.context === policy.check && check.integration_id === sourceId
      )
    ))
);
const pullRequest = Boolean(classic?.required_pull_request_reviews) || pullRules.length > 0;
const current =
  Boolean(classic?.required_status_checks?.strict) ||
  protectedCheck.some((r) => r.parameters.strict_required_status_checks_policy);
const strictClassic =
  classic?.enforce_admins?.enabled &&
  !classic?.allow_force_pushes?.enabled &&
  !Object.values(classic?.required_pull_request_reviews?.bypass_pull_request_allowances || {}).some(
    (group) => group.length
  );
const rulesets = new Map();
function guarded(rule) {
  if (!rule.ruleset_id || rule.ruleset_source_type !== 'Repository') return false;
  if (!rulesets.has(rule.ruleset_id)) rulesets.set(rule.ruleset_id, api('/rulesets/' + rule.ruleset_id));
  const details = rulesets.get(rule.ruleset_id);
  return details.enforcement === 'active' && details.bypass_actors?.length === 0;
}
const noBypass =
  Boolean(strictClassic && classic.required_pull_request_reviews && classic.required_status_checks.strict) ||
  (protectedCheck.some((r) => r.parameters.strict_required_status_checks_policy && guarded(r)) &&
    pullRules.some(guarded));
const history = reviewHistory({
  api,
  policy,
  repo,
  branch,
  workflow: workflows.length === 1 ? workflows[0] : undefined,
  since: args[1],
});
assert.equal(
  api('/branches/' + policy.branch).commit.sha,
  branch.commit.sha,
  'Remote target changed during review'
);
console.log(
  JSON.stringify({
    repo,
    branch: policy.branch,
    protected: branch.protected,
    workflowActive: workflows.length === 1,
    required,
    sourcePinned,
    pullRequest,
    upToDate: current,
    noBypassVerified: noBypass,
    history,
  })
);
if (
  !branch.protected ||
  !history.allProved ||
  !required ||
  !sourcePinned ||
  workflows.length !== 1 ||
  (policy.requirePullRequest && !pullRequest) ||
  (policy.requireUpToDate && !current) ||
  (!policy.allowBypass && !noBypass)
)
  process.exitCode = 1;
