// First-parent coverage. Missing evidence never counts as passed, even for a successful push.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const sha = /^[0-9a-f]{40}$/;
const ok = (activity) => activity.status === 'completed' && activity.conclusion === 'success';
const when = (value) => (typeof value === 'string' ? Date.parse(value) : NaN);
function qualifyingJob(jobs, policy, deadline = Infinity) {
  const results = jobs.filter((j) => j.name === policy.check);
  if (results.length !== 1) return false;
  const job = results[0];
  return (
    ok(job) &&
    job.verifiedSource === true &&
    when(job.completed_at) <= deadline &&
    policy.steps.every((name) => {
      const matches = job.steps.filter((s) => s.name === name);
      return matches.length === 1 && ok(matches[0]);
    })
  );
}
function proved(runs, { policy, workflow, head, event, pr, base }, jobs) {
  const candidates = runs.filter(
    (r) =>
      r.workflow_id === workflow.id &&
      r.path === policy.workflow &&
      r.head_sha === head &&
      r.event === event &&
      (pr
        ? r.pull_requests?.some((p) => p.number === pr.number && p.base?.sha === base && p.head?.sha === head)
        : r.head_branch === policy.branch)
  );
  // Reruns replace their previous attempts. Jobs from canceled or superseded attempts do not qualify.
  candidates.sort((a, b) => b.run_number - a.run_number);
  const current = candidates[0];
  if (!current || !ok(current)) return false;
  return qualifyingJob(jobs(current), policy, pr ? when(pr.merged_at) : Infinity);
}
function assess(commit, context, evidence) {
  const { policy, repo } = context;
  const matches = evidence
    .pulls(commit.sha)
    .filter(
      (p) =>
        p.merged_at &&
        p.merge_commit_sha === commit.sha &&
        p.base?.ref === policy.branch &&
        p.base?.repo?.full_name === repo &&
        sha.test(p.head?.sha)
    );
  const pr = matches.length === 1 ? matches[0] : null;
  const after = proved(
    evidence.runs(commit.sha, 'push'),
    { ...context, event: 'push', head: commit.sha },
    evidence.jobs
  );
  const before = Boolean(
    pr &&
    commit.parent &&
    proved(
      evidence.runs(pr.head.sha, 'pull_request'),
      { ...context, event: 'pull_request', pr, base: commit.parent, head: pr.head.sha },
      evidence.jobs
    )
  );
  return { sha: commit.sha, request: pr?.number ?? null, before, after, verified: before && after };
}
function summarize(rows, scope) {
  const unverified = rows.filter((r) => !r.verified);
  return {
    scope,
    inspected: rows.length,
    proved: rows.length - unverified.length,
    allProved: rows.length > 0 && !unverified.length,
    unverified,
  };
}
function firstParentInterval(tip, baseline) {
  assert.ok(
    sha.test(tip) && sha.test(baseline),
    'Use a full trusted commit SHA for the start of the interval'
  );
  const chain = execFileSync('git', ['rev-list', '--first-parent', tip], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  })
    .trim()
    .split('\n')
    .map((s) => s.trim());
  const end = chain.indexOf(baseline);
  assert.ok(end >= 0, 'Baseline must be on the first-parent chain of the remote branch');
  return chain.slice(0, end).map((id, i) => ({ sha: id, parent: chain[i + 1] }));
}
export function reviewHistory({ api, policy, branch, workflow, repo, since }) {
  const tip = branch.commit.sha;
  assert.ok(sha.test(tip));
  const commits = since
    ? firstParentInterval(tip, since)
    : [{ sha: tip, parent: branch.commit.parents?.[0]?.sha }];
  const scope = { fromExclusive: since ?? null, toInclusive: tip, latestOnly: !since };
  if (!workflow)
    return {
      ...scope,
      inspected: 0,
      proved: 0,
      allProved: false,
      reason: 'WORKFLOW_UNAVAILABLE',
      pending: commits.length,
    };
  const list = (path, field) => {
    const result = [];
    for (let page = 1; ; page++) {
      const data = api(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
      const rows = field ? data[field] : data;
      assert.ok(Array.isArray(rows), 'Invalid GitHub evidence list');
      result.push(...rows);
      if (rows.length < 100) {
        if (field) assert.equal(result.length, data.total_count, 'Incomplete run or job history');
        return result;
      }
    }
  };
  const evidence = {
    pulls: (id) => list('/commits/' + id + '/pulls'),
    runs: (head, event) =>
      list(
        '/actions/workflows/' + workflow.id + '/runs?head_sha=' + head + '&event=' + event,
        'workflow_runs'
      ),
    jobs: (r) =>
      list('/actions/runs/' + r.id + '/attempts/' + r.run_attempt + '/jobs', 'jobs').map((job) => {
        if (job.name !== policy.check) return job;
        const id = /\/check-runs\/(\d+)$/.exec(job.check_run_url ?? '')?.[1];
        if (!id) return { ...job, verifiedSource: false };
        const check = api('/check-runs/' + id);
        const verifiedSource =
          job.run_id === r.id &&
          check.check_suite?.id === r.check_suite_id &&
          check.app?.slug === 'github-actions' &&
          check.name === policy.check &&
          ok(check) &&
          check.head_sha === job.head_sha;
        return { ...job, verifiedSource };
      }),
  };
  const rows = commits.map((commit) => assess(commit, { policy, repo, workflow }, evidence));
  return summarize(rows, scope);
}

export function testHistory(policy) {
  assert.ok(policy.steps?.length >= 4);
  const head = '1'.repeat(40),
    base = '2'.repeat(40),
    tip = '3'.repeat(40),
    repo = 'fixture/example';
  const beforeTime = '2026-01-01T10:00:00Z',
    merged = '2026-01-01T11:00:00Z';
  const workflow = { id: 12 };
  const context = { policy, repo, workflow };
  const commit = { sha: tip, parent: base };
  const done = { status: 'completed', conclusion: 'success' };
  function sample() {
    return {
      pull: {
        merged_at: merged,
        merge_commit_sha: tip,
        base: { ref: policy.branch, repo: { full_name: repo } },
        number: 5,
        head: { sha: head },
      },
      run: {
        ...done,
        path: policy.workflow,
        workflow_id: workflow.id,
        run_number: 1,
        pull_requests: [{ number: 5, base: { sha: base }, head: { sha: head } }],
      },
      job: {
        ...done,
        verifiedSource: true,
        name: policy.check,
        completed_at: beforeTime,
        steps: policy.steps.map((name) => ({ ...done, name })),
      },
    };
  }
  function fixture(edit) {
    const data = sample();
    edit(data);
    return assess(commit, context, {
      pulls: () => (data.pull ? [data.pull] : []),
      runs: (id, event) => [{ ...data.run, head_sha: id, event, head_branch: policy.branch }],
      jobs: () => [data.job],
    });
  }
  assert.equal(fixture(() => {}).verified, true);
  for (const edit of [
    (d) => {
      d.pull = null;
    },
    (d) => {
      d.pull.base.ref = 'another';
    },
    (d) => {
      d.pull.merge_commit_sha = base;
    },
    (d) => {
      d.run.workflow_id = 99;
    },
    (d) => {
      d.run.path = 'untrusted.yml';
    },
    (d) => {
      d.run.pull_requests[0].base.sha = tip;
    },
    (d) => {
      d.run.pull_requests[0].head.sha = base;
    },
    (d) => {
      d.run.conclusion = 'failure';
    },
    (d) => {
      d.job.completed_at = '2026-01-01T12:00:00Z';
    },
    (d) => {
      d.job.steps.pop();
    },
    (d) => {
      d.job.verifiedSource = false;
    },
    (d) => {
      d.job.steps[0].conclusion = 'skipped';
    },
    (d) => {
      d.job.conclusion = 'cancelled';
    },
  ])
    assert.equal(fixture(edit).verified, false);
  assert.equal(summarize([], {}).allProved, false);
  assert.equal(summarize([{ verified: true }, { verified: false }], {}).proved, 1);
  assert.equal(reviewHistory({ branch: { commit: { sha: tip } } }).allProved, false);
  console.log('Mainline history positive, missing and conflicting evidence checks passed');
}
