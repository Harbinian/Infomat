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
// Only GitHub's step-specific logs are read. Keep their contents out of the report.
function stepLog(repo, job, step) {
  const path = 'repos/' + repo + '/actions/jobs/' + job.id + '/steps/' + step.number + '/logs';
  return execFileSync('gh', ['api', path], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: 'pipe',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024,
  });
}

function logLines(log) {
  return log.split(/\r?\n/).map((line) => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /, ''));
}

function checkedOutMerge(log, number) {
  const lines = logLines(log);
  const fetch = lines.flatMap((line, i) => {
    const m = /^\s*\* \[new ref\]\s+([0-9a-f]{40}) -> pull\/(\d+)\/merge$/.exec(line);
    return m ? [{ i, sha: m[1], pr: m[2] }] : [];
  });
  const checkout = lines.filter((line) => /^\[command\]\S*git checkout /.test(line));
  const showHead = '[command]/usr/bin/git log -1 --format=%H';
  const logIndex = lines.indexOf(showHead);
  if (
    lines[0] !== '##[group]Run actions/checkout@v4' ||
    fetch.length !== 1 ||
    fetch[0].pr !== String(number) ||
    checkout.length !== 1 ||
    checkout[0] !==
      '[command]/usr/bin/git checkout --progress --force refs/remotes/pull/' + number + '/merge' ||
    lines.indexOf(checkout[0]) <= fetch[0].i ||
    logIndex <= lines.indexOf(checkout[0]) ||
    lines.lastIndexOf(showHead) !== logIndex ||
    lines[logIndex + 1] !== fetch[0].sha
  )
    return null;
  return fetch[0].sha;
}

// GitHub can return an empty PR list after merging. Require an independent binding to
// the tested pull ref, its ordered parents and the final tree. Missing logs fail closed.
function checkoutProof(run, job, { pr, base, head, repo, policy }, { api, log }) {
  const checkout = job.steps.filter((s) => s.name === 'Run actions/checkout@v4');
  const compare = job.steps.find((s) => s.name === 'Compare against the target branch');
  if (
    pr.base.sha !== base ||
    pr.head.repo?.full_name !== repo ||
    run.head_repository?.full_name !== repo ||
    run.head_branch !== pr.head.ref ||
    !(when(pr.created_at) <= when(run.created_at) && when(run.created_at) <= when(job.completed_at)) ||
    checkout.length !== 1 ||
    !ok(checkout[0]) ||
    checkout[0].number !== 2 ||
    !compare ||
    !ok(compare) ||
    !(compare.number > checkout[0].number) ||
    !Number.isSafeInteger(job.id) ||
    !Number.isSafeInteger(compare.number)
  )
    return false;
  try {
    const tested = checkedOutMerge(log(repo, job, checkout[0]), pr.number);
    if (!tested) return false;
    const lines = logLines(log(repo, job, compare)).map((line) => line.trim());
    const declared = lines.filter((line) => line.startsWith('BASE_SHA:'));
    const executed = lines.filter((line) => line.startsWith('> node scripts/quality-changes.mjs'));
    if (
      declared.length !== 1 ||
      declared[0] !== 'BASE_SHA: ' + base ||
      executed.length !== 1 ||
      executed[0] !== '> node scripts/quality-changes.mjs --base ' + base
    )
      return false;
    const trial = api('/git/commits/' + tested);
    const merged = api('/git/commits/' + pr.merge_commit_sha);
    const sameParents = (c) =>
      c.parents.length === 2 && c.parents[0].sha === base && c.parents[1].sha === head;
    if (
      trial.sha !== tested ||
      merged.sha !== pr.merge_commit_sha ||
      !sameParents(trial) ||
      !sameParents(merged) ||
      !sha.test(trial.tree.sha) ||
      trial.tree.sha !== merged.tree.sha
    )
      return false;
    // A PR that changed the workflow cannot vouch for its own checkout log.
    const workflowBlob = (ref) => api('/contents/' + policy.workflow + '?ref=' + ref).sha;
    const trusted = workflowBlob(base);
    return sha.test(trusted) && trusted === workflowBlob(tested);
  } catch {
    return false;
  }
}

function proved(runs, context, evidence) {
  const { policy, workflow, head, event, pr, base } = context;
  const candidates = runs.filter(
    (r) =>
      r.workflow_id === workflow.id &&
      r.path === policy.workflow &&
      r.head_sha === head &&
      r.event === event &&
      (pr || r.head_branch === policy.branch)
  );
  // Select before checking the PR binding. A newer failed or ambiguous run must never expose an older green one.
  candidates.sort((a, b) => b.run_number - a.run_number);
  const current = candidates[0];
  if (
    !current ||
    !ok(current) ||
    !Number.isSafeInteger(current.run_number) ||
    current.run_number === candidates[1]?.run_number
  )
    return false;
  const jobs = evidence.jobs(current);
  if (!qualifyingJob(jobs, policy, pr ? when(pr.merged_at) : Infinity)) return false;
  if (!pr) return true;
  const job = jobs.find((j) => j.name === policy.check);
  const linked = current.pull_requests;
  const matches = (p) => p.number === pr.number && p.base?.sha === base && p.head?.sha === head;
  if (!Array.isArray(linked)) return false;
  if (job.checkPulls?.length && !job.checkPulls.every(matches)) return false;
  if (linked.length) return linked.length === 1 && matches(linked[0]);
  return checkoutProof(current, job, context, evidence);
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
    evidence
  );
  const before = Boolean(
    pr &&
    commit.parent &&
    proved(
      evidence.runs(pr.head.sha, 'pull_request'),
      { ...context, event: 'pull_request', pr, base: commit.parent, head: pr.head.sha },
      evidence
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
    api,
    log: stepLog,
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
          job.run_attempt === r.run_attempt &&
          job.head_sha === r.head_sha &&
          String(check.id) === id &&
          check.check_suite?.id === r.check_suite_id &&
          check.app?.slug === 'github-actions' &&
          check.name === policy.check &&
          ok(check) &&
          check.head_sha === job.head_sha;
        return { ...job, verifiedSource, checkPulls: check.pull_requests };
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
  function unlinked(edit) {
    const data = sample();
    const tested = '4'.repeat(40);
    const tree = '5'.repeat(40);
    const blob = '6'.repeat(40);
    const graph = (id) => ({ sha: id, parents: [{ sha: base }, { sha: head }], tree: { sha: tree } });
    data.pull.base.sha = base;
    data.pull.created_at = '2026-01-01T09:00:00Z';
    Object.assign(data.pull.head, { ref: 'topic', repo: { full_name: repo } });
    Object.assign(data.run, {
      head_branch: 'topic',
      head_repository: { full_name: repo },
      created_at: beforeTime,
      pull_requests: [],
    });
    data.job.id = 42;
    data.job.steps.push({ ...done, number: 2, name: 'Run actions/checkout@v4' });
    data.job.steps.find((s) => s.name === 'Compare against the target branch').number = 5;
    data.trial = graph(tested);
    data.final = graph(tip);
    data.workflowBlob = blob;
    data.checkout = [
      '##[group]Run actions/checkout@v4',
      ' * [new ref]           ' + tested + ' -> pull/5/merge',
      '[command]/usr/bin/git checkout --progress --force refs/remotes/pull/5/merge',
      '[command]/usr/bin/git log -1 --format=%H',
      tested,
    ]
      .map((line) => beforeTime + ' ' + line)
      .join('\n');
    data.compare =
      beforeTime +
      '   BASE_SHA: ' +
      base +
      '\n' +
      beforeTime +
      ' > node scripts/quality-changes.mjs --base ' +
      base;
    edit(data);
    return proved(
      [data.run, ...(data.newer ? [data.newer] : [])].map((run) => ({
        ...run,
        head_sha: head,
        event: 'pull_request',
      })),
      { ...context, head, base, event: 'pull_request', pr: data.pull },
      {
        jobs: () => [data.job],
        log: (_, job, step) => job.id === 42 && (step.number === 2 ? data.checkout : data.compare),
        api: (path) =>
          ({
            ['/git/commits/' + tested]: data.trial,
            ['/git/commits/' + tip]: data.final,
            ['/contents/' + policy.workflow + '?ref=' + base]: { sha: blob },
            ['/contents/' + policy.workflow + '?ref=' + tested]: { sha: data.workflowBlob },
          })[path],
      }
    );
  }
  assert.equal(
    unlinked(() => {}),
    true
  );
  for (const edit of [
    (d) => {
      delete d.run.pull_requests;
    },
    (d) => {
      d.run.pull_requests = [{ number: 9, base: { sha: base }, head: { sha: head } }];
    },
    (d) => {
      d.job.checkPulls = [{ number: 9, base: { sha: base }, head: { sha: head } }];
    },
    (d) => {
      d.newer = { ...d.run, run_number: 2, conclusion: 'failure' };
    },
    (d) => {
      d.newer = { ...d.run };
    },
    (d) => {
      d.pull.base.sha = head;
    },
    (d) => {
      d.run.head_branch = 'other';
    },
    (d) => {
      d.checkout = '';
    },
    (d) => {
      d.checkout = d.checkout.replaceAll('pull/5/', 'pull/6/');
    },
    (d) => {
      d.checkout += '\n' + d.checkout;
    },
    (d) => {
      d.checkout = d.checkout.slice(0, -40) + head;
    },
    (d) => {
      d.compare = d.compare.replace(base, head);
    },
    (d) => {
      d.compare = d.compare.replace('--base ' + base, '--base ' + head);
    },
    (d) => {
      d.compare += '\n' + d.compare;
    },
    (d) => {
      d.trial.parents.reverse();
    },
    (d) => {
      d.final.parents.pop();
    },
    (d) => {
      d.final.tree.sha = base;
    },
    (d) => {
      d.workflowBlob = head;
    },
    (d) => {
      d.job.completed_at = '2026-01-01T11:00:01Z';
    },
    (d) => {
      d.job.verifiedSource = false;
    },
    (d) => {
      d.job.steps[0].conclusion = 'skipped';
    },
  ])
    assert.equal(unlinked(edit), false);
  assert.equal(summarize([], {}).allProved, false);
  assert.equal(summarize([{ verified: true }, { verified: false }], {}).proved, 1);
  assert.equal(reviewHistory({ branch: { commit: { sha: tip } } }).allProved, false);
  console.log('Mainline history positive, missing and conflicting evidence checks passed');
}
