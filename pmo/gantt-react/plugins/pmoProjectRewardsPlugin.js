import http from 'node:http';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRewardsServer } from '../../../apps/project-rewards-service/server.mjs';
import { calculationVersion } from '../../../apps/project-rewards-service/contribution-calculation.mjs';
import { contributionRules } from '../../../apps/project-rewards-service/contribution-rules.mjs';

const prefix = '/project-rewards';

// Mount the existing synthetic-data rehearsal, not a formal payroll service.
// The private listener is never published as a second host port.
export function pmoProjectRewardsPlugin({ directory = process.env.PMO_PROJECT_REWARDS_DEMO_DIR
  || join(tmpdir(), 'infomat-pmo-project-rewards-demo') } = {}) {
  let backend;
  let starting;
  async function start() {
    if (!starting) {
      starting = (async () => {
        await mkdir(directory, { recursive: true });
        backend = createRewardsServer({ database: join(directory, 'rehearsal.sqlite') });
        await new Promise((resolve, reject) => {
          backend.once('error', reject);
          backend.listen(0, '127.0.0.1', resolve);
        });
        return `http://127.0.0.1:${backend.address().port}`;
      })().catch(error => { starting = null; throw error; });
    }
    return starting;
  }

  const json = (response, status, payload) => {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(payload));
  };
  async function handle(request, response, next) {
    const path = request.url?.split('?')[0];
    if (path !== prefix && !path?.startsWith(prefix + '/')) return next();
    if (path === prefix) {
      response.writeHead(308, { Location: prefix + '/' });
      return response.end();
    }
    if (!['GET', 'HEAD', 'POST'].includes(request.method)) {
      return json(response, 405, { error: '该请求方式不可用。' });
    }
    // Validate the browser-facing origin before translating to the private origin.
    // Blindly rewriting Origin would remove the rehearsal's cross-site protection.
    if (request.method === 'POST' && request.headers.origin !== `http://${request.headers.host}`) {
      return json(response, 403, { error: '请从当前考核演练页面提交。' });
    }
    if (path === prefix + '/api/deployment') {
      return json(response, 200, {
        service: 'project-rewards-demo', release: 'pmo-contribution-20261127',
        mode: 'synthetic-rehearsal', formalSettlementEnabled: false,
        rulesStatus: calculationVersion, rulesConfirmed: Boolean(contributionRules.pmoSampleScope),
        ruleNotice: '按已验收贡献积分分配，调出积分保留分母，每角色按分向下取整；演练记录不构成正式审批或付款。',
      });
    }
    try {
      const origin = await start();
      const headers = {};
      for (const key of ['content-type', 'cookie']) {
        if (request.headers[key]) headers[key] = request.headers[key];
      }
      if (request.method === 'POST') headers.origin = origin;
      const upstream = http.request(origin + request.url.slice(prefix.length), {
        method: request.method, headers, timeout: 20_000,
      }, result => {
        const outgoing = { ...result.headers };
        delete outgoing.connection;
        if (outgoing['set-cookie']) {
          outgoing['set-cookie'] = outgoing['set-cookie'].map(value => value.replace('Path=/;', `Path=${prefix}/;`));
        }
        response.writeHead(result.statusCode, outgoing);
        result.pipe(response);
      });
      upstream.on('timeout', () => upstream.destroy(new Error('Rehearsal request timed out')));
      upstream.on('error', () => {
        if (!response.headersSent) json(response, 502, { error: '考核演练暂时不可用，请稍后重试。' });
        else response.destroy();
      });
      request.on('aborted', () => upstream.destroy());
      request.pipe(upstream);
    } catch {
      json(response, 503, { error: '考核演练暂时无法启动，原PMO看板可继续使用。' });
    }
  }
  function configure(server) {
    server.middlewares.use(handle);
    server.httpServer?.once('close', () => backend?.close());
  }
  return { name: 'pmo-project-rewards-demo', configureServer: configure };
}
