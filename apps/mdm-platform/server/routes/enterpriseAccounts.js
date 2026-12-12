const express = require('express');
const { requireAuth } = require('../auth');
const { createRegisteredPool } = require('../mysqlPoolRegistry');
const { makeEnterpriseAccountRepository } = require('../enterpriseIdentityRepository');
const { logRequestFailure } = require('../securityLog');

function createEnterpriseAccountsRouter({ pool, authenticate = requireAuth, env = process.env } = {}) {
  const router = express.Router();
  let repository;
  function handle(action, status = 200) {
    return async (req, res) => {
      try {
        repository ||= makeEnterpriseAccountRepository(pool || createRegisteredPool(env, 'governanceAccess'), { env });
        res.status(status).json(await action(repository, req));
      } catch (err) {
        if (err.statusCode >= 400 && err.statusCode < 500) {
          return res.status(err.statusCode).json({ code: err.code, error: err.message });
        }
        if (err.code === 'ER_DUP_ENTRY') {
          return res.status(409).json({ code: 'ENTERPRISE_ACCOUNT_EXISTS', error: '账号或登录名已存在，请刷新后核对' });
        }
        logRequestFailure(req, err, { status: 503 });
        const uncertain = err.code === 'MYSQL_COMMIT_UNKNOWN';
        return res.status(503).json({ code: uncertain ? err.code : 'ENTERPRISE_ACCOUNT_SERVICE_UNAVAILABLE',
          error: uncertain ? '提交结果尚未确定，请刷新核对账号后再办理' : '主数据账号服务暂不可用' });
      }
    };
  }
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.use(authenticate);
  router.get('/me', handle((repo, req) => repo.access(req.session)));
  router.get('/directory-access', handle((repo, req) => repo.listDirectoryAccess(req.session)));
  router.put('/directory-access/:accountId', handle((repo, req) =>
    repo.setDirectoryAccess(req.session, req.params.accountId, req.body || {})));
  router.get('/', handle((repo, req) => repo.list(req.session)));
  router.put('/:personId/grants/:category', handle((repo, req) =>
    repo.setGrant(req.session, req.params.personId, req.params.category, req.body || {})));
  for (const operation of ['open','activate','enable','disable','reset-password']) {
    router.post('/:personId/' + operation, handle((repo, req) =>
      repo.changeAccount(req.session, req.params.personId, operation, req.body || {}), operation === 'open' ? 201 : 200));
  }
  return router;
}

module.exports = createEnterpriseAccountsRouter();
module.exports.createEnterpriseAccountsRouter = createEnterpriseAccountsRouter;
