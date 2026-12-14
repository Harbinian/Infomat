import { createHash, createPublicKey, randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { audit, hasRole, requestId, verifyAssertion } from './shared-kernel.mjs';
import { validCommand } from './public/ops-contract.js';

const protectedFiles = new Set([
  '/result-management',
  '/result-management.css',
  '/result-management.js',
  '/ops-contract.js',
]);
export function isOpsRequest(method, path) {
  return (
    path === '/ops' ||
    path.startsWith('/ops/') ||
    protectedFiles.has(path) ||
    path === '/api/result-maintenance' ||
    (path === '/api/batches' && method !== 'GET')
  );
}

const ticketLifetimeMs = 120000;
const invalid = '权限校验未通过。请从受控运维入口重新进入。';
const reject = (send, res, status, code, error = invalid) => send(res, status, { ok: false, code, error });

export function createOpsAccess({ root, send }) {
  const tickets = new Map();
  const used = join(root, '.ops-consumed');
  let nextCleanup = 0;

  async function authenticate(req) {
    const issuer = process.env.ORDER_OPS_ISSUER;
    const keyFile = process.env.ORDER_OPS_PUBLIC_KEY_FILE;
    const bearer = /^Bearer ([A-Za-z0-9._-]+)$/.exec(req.headers.authorization || '');
    if (!issuer?.trim() || !keyFile || !bearer) return null;
    const key = await readFile(keyFile, 'utf8');
    if (!key.startsWith('-----BEGIN PUBLIC KEY-----')) return null;
    const claims = verifyAssertion(bearer[1], createPublicKey(key), {
      issuer,
      audience: 'order-reconciliation-ops',
    });
    if (!hasRole(claims, 'data_ops_admin') || !claims.sub || !claims.jti) return null;
    // The gateway issues a distinct assertion for every request. Exclusive
    // creation survives service restarts and concurrent requests.
    await mkdir(used, { recursive: true, mode: 0o700 });
    if (!(await lstat(used)).isDirectory()) return null;
    const id = createHash('sha256')
      .update(JSON.stringify([issuer, claims.jti]))
      .digest('hex');
    await writeFile(join(used, id), String(claims.exp), { flag: 'wx', mode: 0o600, flush: true });
    if (Date.now() >= nextCleanup) {
      nextCleanup = Date.now() + 60000;
      for (const name of await readdir(used)) {
        if (!/^[a-f0-9]{64}$/.test(name)) continue;
        const path = join(used, name);
        const info = await lstat(path).catch(() => null);
        if (info?.isFile() && info.mtimeMs < Date.now() - 600000) await unlink(path).catch(() => {});
      }
    }
    return claims;
  }

  return async function guard(req, res, url) {
    const claims = await authenticate(req).catch(() => null);
    const event = {
      actor: claims?.sub || 'anonymous',
      requestId: requestId(req),
      resource: url.pathname,
      action: req.method,
    };
    const log = (result) => audit('orders.operations', { ...event, result });
    res.once('finish', () => log(String(res.statusCode)));
    if (!claims) return reject(send, res, 403, 'OPS_FORBIDDEN');
    const endpoint = url.pathname;
    const ticket = endpoint === '/ops/api/ticket';
    const inventory = endpoint === '/ops/api/batches' || endpoint === '/api/batches';
    const results = endpoint === '/ops/api/results' || endpoint === '/api/result-maintenance';
    if (req.method === 'GET' && !ticket && !inventory) return { read: true, results };
    if (req.headers['x-requested-with'] !== 'order-reconciliation')
      return reject(send, res, 403, 'OPS_ORIGIN');
    const now = Date.now();
    for (const [id, entry] of tickets) if (entry.expires <= now) tickets.delete(id);
    if (ticket && req.method === 'GET') {
      const action = url.searchParams.get('action'),
        batchId = url.searchParams.get('batch') ?? undefined;
      if (
        !['delete', 'inventory', 'compact'].includes(action) ||
        (action === 'delete'
          ? !/^[A-Za-z0-9_-]{1,80}$/.test(batchId || '') || url.searchParams.size !== 2
          : url.searchParams.size !== 1)
      ) {
        return reject(send, res, 400, 'INVALID_ACTION', '请核对操作和批次编号。');
      }
      if (tickets.size >= 1024) return reject(send, res, 503, 'OPS_BUSY', '运维请求过多，请稍后重试。');
      const id = randomBytes(32).toString('hex');
      tickets.set(id, { actor: claims.sub, action, batchId, expires: now + ticketLifetimeMs });
      return send(res, 200, { ok: true, ticket: id });
    }
    if (
      req.method !== 'POST' ||
      (!inventory && !results) ||
      url.search ||
      req.headers.origin !== 'http://' + req.headers.host ||
      !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')
    ) {
      return reject(send, res, 403, 'OPS_ORIGIN');
    }
    const id = req.headers['x-ops-ticket'];
    const approval = tickets.get(id);
    tickets.delete(id);
    if (!approval || approval.actor !== claims.sub) return reject(send, res, 403, 'OPS_TICKET');
    let input;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1024) return reject(send, res, 400, 'OPS_INPUT', '请求过长，请核对确认内容。');
        chunks.push(chunk);
      }
      input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return reject(send, res, 400, 'OPS_INPUT', '未能识别操作内容。');
    }
    if (
      !validCommand(input) ||
      (input.action === 'inventory') !== inventory ||
      (input.action === 'delete' && input.confirmation !== input.batchId)
    ) {
      return reject(send, res, 400, 'OPS_CONFIRMATION', '请核对所选操作和确认内容。');
    }
    if (
      approval.action !== input.action ||
      approval.batchId !== input.batchId ||
      approval.expires <= Date.now()
    ) {
      return reject(send, res, 403, 'OPS_TICKET');
    }
    event.action = input.action;
    if (input.batchId) event.resource = input.batchId;
    log('authorized');
    return { command: input, log };
  };
}
