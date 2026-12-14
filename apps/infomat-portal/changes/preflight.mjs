// Read only the dedicated control schema, grants and DaaS catalog. Never start HTTP or dispatch.
import { openRuntime, readSettings } from './runtime.mjs';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { ChangeError, check, permitted } from './security.mjs';
import { loadPrincipal } from './principal.mjs';
import { probeRecords } from './read-probe.mjs';

async function approvedInput(name) {
  try {
    return JSON.parse(await readFile(process.env[name], 'utf8'));
  } catch {
    throw new ChangeError(500, 'INVALID_CHECK_INPUT');
  }
}

try {
  const [option, ...rest] = process.argv.slice(2);
  check(!rest.length, 500, 'INVALID_ARGUMENTS');
  if (option === '--employees') {
    const { checkEmployees } = await import('./employee-check.mjs');
    check(process.env.CHANGE_AUTH_MODE === 'portal', 500, 'INVALID_AUTH_CONFIG');
    const { assignments } = await loadPrincipal(process.env);
    const result = checkEmployees(
      assignments,
      await approvedInput('CHANGE_EMPLOYEE_FEED_FILE'),
      await approvedInput('CHANGE_EMPLOYEE_LINKS_FILE')
    );
    console.log(JSON.stringify({ check: 'employee-assignments', checked: result.checked }));
  } else if (option === '--config-only') {
    const { mode, principal, instance } = await readSettings(process.env);
    console.log(JSON.stringify({ check: 'config', mode, auth: principal.kind, instance_pinned: !!instance }));
  } else {
    check(option === undefined || option === '--records', 500, 'INVALID_ARGUMENTS');
    let targets;
    if (option === '--records') {
      targets = await approvedInput('CHANGE_READ_PROBES_FILE');
      check(Array.isArray(targets) && targets.length > 0 && targets.length <= 20, 500, 'INVALID_READ_PROBES');
      check(process.env.CHANGE_AUTH_MODE === 'portal', 500, 'INVALID_AUTH_CONFIG');
    }
    const { store, report, gateway, principal } = await openRuntime(process.env, { preflight: true });
    try {
      if (targets) {
        const applicants = principal.assignments.filter((a) => a.roles.includes('APPLICANT'));
        check(
          targets.every((p) => applicants.some((a) => permitted(a, p?.table))),
          500,
          'UNASSIGNED_PROBE_TABLE'
        );
        report.probes = await probeRecords(gateway, await gateway.catalog(randomUUID()), targets);
      }
      console.log(JSON.stringify({ check: 'read-only', ...report }));
    } finally {
      await store.close();
    }
  }
} catch (error) {
  const code = error instanceof ChangeError ? error.message : 'DEPENDENCY_UNAVAILABLE';
  console.error(JSON.stringify({ check: 'failed', error: code }));
  process.exitCode = 1;
}
