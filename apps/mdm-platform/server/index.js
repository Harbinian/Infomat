const express = require('express');
const session = require('express-session');
const { assertRuntimeConfig } = require('./runtimeBoundary');
assertRuntimeConfig(process.env);
const { directorySplitEnabled, assertIsolatedDirectoryTarget, formalDirectoryConfig } = require('./directoryAuthorityLock');
if (directorySplitEnabled()) {
  const formal = formalDirectoryConfig();
  if (!formal) assertIsolatedDirectoryTarget();
  else if (process.env.MYSQL_DATABASE !== formal.mdmDatabase) throw new Error('DIRECTORY_FORMAL_MDM_DATABASE_MISMATCH');
  if (process.env.HOST !== '127.0.0.1') throw new Error('DIRECTORY_SPLIT_REQUIRES_LOOPBACK');
}
const { requireAuth } = require('./auth');
const { securityHeaders, csrfProtection, issueCsrfToken } = require('./security');
const { sendBodyParserError } = require('./httpErrorContract');
const { installRequestLogging, securityLog, logRequestFailure } = require('./securityLog');
const { closeAllPools } = require('./mysqlPoolRegistry');
const { startEmployeeEditionSync } = require('./enterpriseEditionsSync');
const { sessionConfig } = require('./sessionConfig');
const { MysqlSessionStore } = require('./mysqlSessionStore');
const { createReadiness } = require('./readiness');
const { runtimeVersion } = require('./runtimeVersion');

const app = express();
const PORT = process.env.PORT || 3000;
const config = sessionConfig();
const version = runtimeVersion();
const readiness = createReadiness({ env: { ...process.env }, version });
const store = config.store === 'mysql' ? new MysqlSessionStore(config) : new session.MemoryStore();
app.set('trust proxy', config.proxies.length ? config.proxies : false);
app.locals.sessionCookie = { name: config.name, options: { path: '/', httpOnly: true, sameSite: 'lax', secure: config.secure } };
app.locals.readiness = readiness;
let runtimeClosePromise;
let employeeSync;
app.locals.startRuntime = () => {
  employeeSync ||= startEmployeeEditionSync();
  return employeeSync;
};
app.locals.closeRuntime = () => {
  if (runtimeClosePromise) return runtimeClosePromise;
  const parsedBudget = Number(process.env.MDM_SHUTDOWN_DRAIN_MS);
  const timeoutMs = Number.isSafeInteger(parsedBudget) && parsedBudget > 0 ? parsedBudget : 5000;
  readiness.stop();
  const closeDependency = async (domain, action) => {
    let timer;
    try {
      await Promise.race([Promise.resolve().then(action), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('DRAIN_TIMEOUT')), timeoutMs);
      })]);
      return null;
    } catch { return domain; }
    finally { clearTimeout(timer); }
  };
  runtimeClosePromise = (async () => {
    const syncFailure = await closeDependency('employeeEditionSync', () => employeeSync?.stop());
    const [readinessFailure, sessionFailure, drained] = await Promise.all([
      closeDependency('readiness', () => readiness.close()),
      closeDependency('session', () => typeof store.close === 'function' ? store.close() : undefined),
      closeAllPools({ timeoutMs })
    ]);
    return { ...drained, notDrained: [...new Set([...drained.notDrained, readinessFailure, sessionFailure,syncFailure].filter(Boolean))] };
  })();
  return runtimeClosePromise;
};

app.use(securityHeaders);
// R06: request identity and the completion record are installed before any parser, so a request
// that fails during body parsing still gets an id and a log line.
installRequestLogging(app);
// Health endpoints bypass session storage, so database failure cannot hide process liveness.
app.get('/api/health', (req, res) => {
  res.set('Cache-Control', 'no-store').json({ status: 'ok', identityModel: 'person', governanceModelVersion: 'enterprise-master-data-v1', version });
});
app.get('/api/ready', async (req, res, next) => {
  try {
    const result = await readiness.check();
    res.set('Cache-Control', 'no-store').status(result.ready ? 200 : 503).json(result);
  } catch (error) { next(error); }
});
app.use((req, res, next) => {
  if (config.secure && (!req.secure || req.hostname !== new URL(config.origin).hostname)) {
    return res.status(400).json({ code: 'HTTPS_PROXY_REQUIRED', error: '请使用已配置的HTTPS入口访问' });
  }
  next();
});
app.use('/app', require('./frontend').frontendRouter());
app.use(require('./frontend').publicEntryRouter());
app.use(express.json({ limit: '2mb' }));
app.use((error, req, res, next) => {
  if (!error) return next();
  if (sendBodyParserError(res, error)) {
    securityLog(req).write({ event: 'parse_failed', code: error.type, status: res.statusCode });
    return undefined;
  }
  return next(error);
});

app.use(session({
  name: config.name,
  secret: config.secret,
  store,
  resave: false,
  rolling: true,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.secure,
    maxAge: config.ttlMs
  }
}));

app.use(csrfProtection);

app.get('/api/csrf-token', requireAuth, issueCsrfToken);

// 3130 authenticates through the shared session contract. Its directory and
// the historical role matrix must never become other ways to retrieve editions.
function mountCompatibilityRoutes(prefix, router, methods) {
  app.use(prefix, (req, res, next) => {
    if (!methods.has(req.method + ' ' + req.path)) return next();
    return router(req, res, next);
  });
}
mountCompatibilityRoutes('/api/org', require('./routes/org'), new Set([
  'POST /login', 'POST /logout', 'GET /session', 'GET /me',
  'GET /me/password-status', 'POST /me/password'
]));
mountCompatibilityRoutes('/api/directory', require('./routes/directory'), new Set([
  'GET /formal-peer', 'GET /isolated-peer'
]));
app.use('/api/master/accounts', require('./routes/enterpriseAccounts'));
app.use('/api/master/registry', require('./routes/enterpriseRegistry'));
app.use('/api/master/editions', require('./routes/enterpriseEditions'));
app.use('/api', (req, res) => res.set('Cache-Control','no-store').status(404).json({
  code:'API_NOT_FOUND', error:'未找到对应的平台接口。'
}));

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (require('./mysqlRuntimeSchema').sendMysqlUnavailable(res, error)) return;
  const sessionFailure = error && error.code === 'SESSION_STORE_UNAVAILABLE';
  // R06: every unhandled failure is recorded with the request's correlation id, and only the
  // error's code -- never its message, SQL, parameters or stack.
  logRequestFailure(req, error, { status: sessionFailure ? 503 : 500 });
  res.status(sessionFailure ? 503 : 500).json({ code: sessionFailure ? error.code : 'REQUEST_FAILED',
    request_id: req.requestId || null,
    error: sessionFailure ? '会话服务暂不可用，请稍后重试' : '请求暂时无法完成' });
});

if (require.main === module) {
  const server = app.listen(PORT, config.host, () => {
    console.log(`MDM_LISTENING port=${server.address().port} sourceDigest=${version.sourceDigest}`);
    app.locals.startRuntime();
  });
  let stopping = false;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    readiness.stop();
    const deadline = setTimeout(() => { server.closeAllConnections(); process.exit(1); }, 15000);
    server.close(async () => {
      const drained = await app.locals.closeRuntime().catch(() => ({ notDrained: ['runtime'] }));
      // R11: what did not drain is named, so a stuck pool is visible instead of being hidden by
      // the hard exit. A clean stop reports nothing.
      if (drained && drained.notDrained && drained.notDrained.length) {
        console.log(`MDM_SHUTDOWN_NOT_DRAINED domains=${drained.notDrained.join(',')}`);
      } else console.log(`MDM_SHUTDOWN_DRAINED pools=${drained.closed}`);
      clearTimeout(deadline);
      process.exit(drained.notDrained.length ? 1 : 0);
    });
    server.closeIdleConnections();
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('disconnect', shutdown);
  process.on('message', message => { if (message === 'mdm:stop') shutdown(); });
}

module.exports = app;
