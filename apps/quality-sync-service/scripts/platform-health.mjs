import { readFile } from 'node:fs/promises';
try {
  const token = await readFile('/run/secrets/quality_gateway_token','utf8');
  const response = await fetch('http://127.0.0.1:3010/api/health',{headers:{Authorization:'Bearer '+token}, signal:AbortSignal.timeout(4000)});
  const result = await response.json();
  process.exitCode = response.ok && result.ready === true && result.engine === 'mysql' ? 0 : 1;
} catch { process.exitCode = 1; }
