// Review the Git index locally, or compare a verified PR base to HEAD in CI.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const args = process.argv.slice(2);
const git = (...cmd) => execFileSync('git', cmd, { encoding: 'utf8' }).trim();
const staged = args.length === 1 && args[0] === '--staged';
if (!staged) {
  if (args.length !== 2 || args[0] !== '--base' || !args[1]) throw Error('Use --staged or --base REF');
  if (/^0+$/.test(args[1]))
    throw Error('No previous commit supplied. Review against an existing protected baseline.');
  const ref = git('rev-parse', '--verify', '--end-of-options', args[1] + '^{commit}');
  args[1] = git('merge-base', ref, 'HEAD');
}
const run = (file, ...options) =>
  execFileSync(process.execPath, [fileURLToPath(new URL(file, import.meta.url)), ...options], {
    stdio: 'inherit',
    windowsHide: true,
  });
run('./architecture-guard.mjs', ...args);
run('./frontend-gate.mjs', ...args, ...(staged ? ['--project'] : []));
run('./contract-compatibility.mjs', ...args);
run('./check-app-contracts.mjs', ...args, ...(staged ? [] : ['--committed']));
