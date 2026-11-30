import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { demoAccounts, roleLabels } from './demo-data.mjs';
import { openDemoStore } from './store.mjs';
import { RequestError } from './validation.mjs';
import { evaluationMilestone, evaluationMilestones } from './contribution-evaluation.mjs';
import { contributionRules } from './contribution-rules.mjs';

const lifetimeSeconds = 4 * 60 * 60;
const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/evaluation.js', ['contribution-evaluation.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']]
]);

async function readBody(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError(415, '请提交JSON内容。');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 256 * 1024) throw new RequestError(413, '导入内容过大。');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new RequestError(400, '提交内容须为有效的JSON对象。');
  }
}

function send(response, status, payload, head = false) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(head ? undefined : JSON.stringify(payload));
}

export function createRewardsServer({ database = ':memory:', now, calculationRules = contributionRules } = {}) {
  // Isolated checks may inject a rule set; no HTTP input can select business rules.
  const store = openDemoStore(database, now, calculationRules);
  const sessions = new Map();
  const server = http.createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const { port } = server.address();
    const host = `127.0.0.1:${port}`;
    const sessionCookie = `infomat_reward_demo_${port}`;
    try {
      if (request.headers.host !== host) throw new RequestError(403, '请从本机回环地址打开演练。');
      const method = request.method;
      const url = new URL(request.url, `http://${host}`);
      const path = url.pathname;
      if (!['GET', 'HEAD', 'POST'].includes(method)) {
        response.setHeader('Allow', 'GET, HEAD, POST');
        throw new RequestError(405, '该请求方式不可用。');
      }
      if (method === 'POST' && request.headers.origin !== `http://${host}`) {
        throw new RequestError(403, '请从当前演练页面提交。');
      }
      if (method !== 'POST' && path === '/favicon.ico') {
        response.writeHead(204);
        return response.end();
      }
      const file = files.get(path);
      if (method !== 'POST' && file) {
        const [name, type] = file;
        const content = await readFile(new URL(`./public/${name}`, import.meta.url));
        response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
        response.end(method === 'HEAD' ? undefined : content);
        return;
      }

      const token = request.headers.cookie?.split(';').map(entry => entry.trim())
        .find(entry => entry.startsWith(`${sessionCookie}=`))?.slice(sessionCookie.length + 1);
      const session = sessions.get(token);
      const account = session?.expiresAt > Date.now() ? session.account : null;
      if (session && !account) sessions.delete(token);
      const requireAccount = capability => {
        if (!account) throw new RequestError(401, '请先进入演练身份。');
        if (capability && account.capability !== capability) throw new RequestError(403, '该身份无权办理此操作。');
        return account;
      };

      if (method === 'POST') {
        if (path === '/api/session') {
          const input = await readBody(request);
          const selected = demoAccounts.find(candidate => candidate.id === input.accountId);
          if (!selected) throw new RequestError(400, '请选择演练身份。');
          if (account) sessions.delete(token);
          for (const [key, value] of sessions) {
            if (value.expiresAt <= Date.now()) sessions.delete(key);
          }
          const newToken = randomBytes(32).toString('base64url');
          sessions.set(newToken, { account: selected, expiresAt: Date.now() + lifetimeSeconds * 1000 });
          response.setHeader('Set-Cookie', `${sessionCookie}=${newToken}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${lifetimeSeconds}`);
          return send(response, 200, { account: selected });
        }
        if (path === '/api/session/logout') {
          sessions.delete(token);
          response.setHeader('Set-Cookie', `${sessionCookie}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
          return send(response, 200, { account: null });
        }
        if (path === '/api/movements') {
          const actor = requireAccount('transfer');
          return send(response, 201, store.recordMovement(await readBody(request), actor));
        }
        const evaluationAction = path.match(/^\/api\/evaluation\/(?:(?<milestone>[a-z-]+)\/)?(?<action>[a-z]+)$/);
        if (evaluationAction) {
          const actor = requireAccount();
          const { milestone = evaluationMilestone, action } = evaluationAction.groups;
          return send(response, 200, store.evaluation.change(milestone, action, await readBody(request), actor));
        }
        const operation = path.match(/^\/api\/milestones\/([a-z-]+)\/(acceptance|results|payment)$/);
        if (operation) {
          const actor = requireAccount('settlement');
          const [, id, action] = operation;
          const input = await readBody(request);
          if (action === 'acceptance') store.recordAcceptance(id, input, actor);
          if (action === 'payment') store.recordPayment(id, input, actor);
          if (action === 'results') return send(response, 201, store.importResult(id, input, actor));
          return send(response, 201, { saved: true });
        }
        throw new RequestError(404, '入口不存在。');
      }

      let payload;
      if (path === '/api/health') payload = { status: 'ok', service: 'project-rewards-demo' };
      else if (path === '/api/board') payload = { milestones: store.board() };
      else if (path === '/api/session') payload = { account, accounts: demoAccounts, roleLabels, evaluationMilestone, evaluationMilestones };
      else if (path === '/api/evaluation') payload = store.evaluation.view(evaluationMilestone, requireAccount());
      else if (/^\/api\/evaluation\/[a-z-]+$/.test(path)) payload = store.evaluation.view(path.split('/').at(-1), requireAccount());
      else if (path === '/api/mine') payload = { results: store.personal(requireAccount().personId) };
      else if (path === '/api/assignments') {
        requireAccount('transfer');
        payload = store.assignments();
      } else {
        const settlement = path.match(/^\/api\/milestones\/([a-z-]+)\/settlement$/);
        if (!settlement) throw new RequestError(404, '入口不存在。');
        requireAccount('settlement');
        payload = store.settlement(settlement[1], url.searchParams.get('at'));
      }
      return send(response, 200, payload, method === 'HEAD');
    } catch (error) {
      if (error instanceof RequestError) return send(response, error.status, { error: error.message }, request.method === 'HEAD');
      console.error(error.name, error.code ?? '');
      return send(response, 500, { error: '演练服务暂时无法完成此操作。' }, request.method === 'HEAD');
    }
  });
  server.on('close', () => store.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PROJECT_REWARDS_DEMO_PORT || 8092);
  const database = join(tmpdir(), 'infomat-project-rewards-demo.sqlite');
  const server = createRewardsServer({ database });
  server.listen(port, '127.0.0.1', () => console.log(`奖励演练 http://127.0.0.1:${server.address().port}/`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close());
}
