const { createRequire } = require('node:module');
const { join } = require('node:path');
const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:https');
const { isIP } = require('node:net');
const mdmRequire = createRequire(join(__dirname, '../mdm-platform/package.json'));
const express = mdmRequire('express');
const session = mdmRequire('express-session');
const mysql = mdmRequire('mysql2/promise');
const { error, id:directoryId } = require('../mdm-platform/server/directoryContract');
const { identityInteger, sameIdentityInteger } = require('../mdm-platform/server/sessionSubject');
const { lockDirectoryActor, makeDirectoryRepository, readDirectorySnapshot, readPersonnelTransfers } = require('../mdm-platform/server/directoryRepository');
const { makePublicationRepository } = require('../mdm-platform/server/publicationRepository');
const { assertIsolatedDirectoryTarget, formalDirectoryConfig, verifyFormalDirectoryDatabase,
  lockDirectoryAuthority } = require('../mdm-platform/server/directoryAuthorityLock');
const { logRequestFailure } = require('../mdm-platform/server/securityLog');
const { createDirectoryIntegrationRouter } = require('../mdm-platform/server/routes/directoryIntegration');
const { directoryDatabase } = require('./mysql-layout.cjs');
const { createMdmSessionClient } = require('./mdm-session.cjs');
const { registerBatchImport } = require('./batch-import.cjs');
const { exportTransferWorkbook } = require('./transfer-batch.cjs');
const { MAX_ROWS } = require('../mdm-platform/server/publicationSpreadsheet');
const { verifyPersonnelColumns } = require('./personnel-layout.cjs');

const source = 'organization-directory';
const denied = () => error('当前账号无权办理此项目录操作', 'DIRECTORY_ACCESS_DENIED', 403);
const signedOut = () => error('登录已失效，请重新登录', 'DIRECTORY_LOGIN_REQUIRED', 401);
const regenerate = req => new Promise((resolve,reject) => req.session.regenerate(err => err ? reject(err) : resolve()));
const destroy = req => new Promise((resolve,reject) => req.session.destroy(err => err ? reject(err) : resolve()));
const governanceReaderRoles = new Set(['mdm_lead','mdm_steward']);

function isPrivateIPv4(address) {
  return isIP(address) === 4 && /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(address);
}

function directoryRequestOrigin(req, formal) {
  const host = req.get('Host');
  if (formal && !formal.allLanInterfaces) {
    return req.secure === Boolean(formal.tls) && host === formal.origin.host ? formal.origin.origin : null;
  }
  const port = req.socket.localPort;
  const match = /^(localhost|[0-9.]+):([0-9]+)$/.exec(host || '');
  if (req.secure || !match || match[2] !== String(port)) return null;
  const name = match[1];
  if (name === 'localhost' || name === '127.0.0.1' || (formal?.allLanInterfaces && isPrivateIPv4(name))) {
    return 'http://' + host;
  }
  return null;
}

function createDirectoryApp({ pool, mdm, secret, formal, integrationEnv = {}, retainedStream, portalSession = false }) {
  const lockAuthority = db => lockDirectoryAuthority(db,formal,formal?.directoryDatabase);
  const peerCookies = new WeakMap();
  const repository = makeDirectoryRepository(pool, { lockAuthority, verifyActor:verifyMaintenance, source, personnelDetails:true });
  const cookieName = formal?.tls ? '__Host-infomat.directory.sid' : 'infomat.directory.sid';
  const cookieOptions = { httpOnly:true, secure:Boolean(formal?.tls), sameSite:'strict', path:'/' };
  const canMaintain = user => Boolean(user?.personId && (user.directoryAccess != null
    ? user.directoryAccess === 'maintain'
    : user.permissions?.includes('directory:maintain') && !user.roleCodes?.includes('admin') && (!formal || formal.employeeNos.has(user.employeeNo))));
  const canRead = user => user?.directoryAccess != null
    ? Boolean(user.personId && ['read','maintain'].includes(user.directoryAccess))
    : formal
    ? canMaintain(user) || Boolean(user?.personId && formal.readerNos.has(user.employeeNo) &&
      user.roleCodes?.some(role => governanceReaderRoles.has(role)))
    : user?.permissions?.some(value => value === 'directory:read' || value === 'identity:read');
  const profile = user => ({ name:user.name, canMaintain:canMaintain(user) });
  const portalCookie = req => req.get('X-Infomat-Directory-Session');
  const csrfToken = req => portalCookie(req)
    ? createHmac('sha256',secret).update('directory-portal-csrf:').update(portalCookie(req)).digest('hex')
    : req.session.csrf;
  const index = join(__dirname,'public','index.html');
  const portalPage = portalSession && readFileSync(index,'utf8')
    .replace(/<!-- direct-login -->[\s\S]*?<!-- \/direct-login -->/,
      '<h1 id="login-title" data-portal-session>正在核对目录权限</h1>')
    .replace(/<!-- direct-logout -->[\s\S]*?<!-- \/direct-logout -->/,'');
  const app = express();
  app.disable('x-powered-by');
  app.use((req,res,next) => {
    res.set({ 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer',
      'Content-Security-Policy':"default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'" });
    // Only the local gateway may supply the dedicated MDM session. Never fall back
    // to a browser session if the header is malformed, disabled or untrusted.
    const delegated = portalCookie(req);
    if (delegated !== undefined && (portalSession !== true ||
        !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
        !/^infomat\.mdm\.sid=[A-Za-z0-9%._~+/=-]{1,4096}$/.test(delegated))) return res.sendStatus(403);
    if (delegated) res.set('X-Infomat-Directory-Session','portal');
    const origin = directoryRequestOrigin(req, formal);
    if (!origin || (!['GET','HEAD'].includes(req.method) && req.get('Origin') !== origin)) return res.sendStatus(403);
    next();
  });
  const { paths } = require('./public/directory-navigation.mjs');
  app.get(['/',...Object.values(paths)], (req,res) => portalCookie(req) ? res.send(portalPage) : res.sendFile(index));
  for (const filename of ['app.js','batch-import.js','directory-navigation.mjs','style.css','foundation/tokens.css','foundation/components.css']) {
    app.get('/'+filename, (_req,res) => res.sendFile(join(__dirname,'public',filename)));
  }
  const attendanceRoot = join(__dirname,'../research-attendance-tool');
  app.get('/research-attendance', (req,res) => req.path.endsWith('/')
    ? res.sendFile(join(attendanceRoot,'index.html'))
    : res.redirect(308,'/research-attendance/'));
  for (const name of ['attendance.js','calendar.js','organization.js','page.js','styles.css']) {
    app.get('/research-attendance/'+name, (req,res) => res.sendFile(join(attendanceRoot,name)));
  }
  app.get('/research-attendance/node_modules/exceljs/dist/exceljs.min.js', (req,res) =>
    res.sendFile(mdmRequire.resolve('exceljs/dist/exceljs.min.js')));
  const run = action => (req,res,next) => Promise.resolve().then(() => action(req,res)).catch(next);
  app.get('/api/health', run(async (req,res) => {
    if (formal) await verifyFormalDirectoryDatabase(pool,formal,formal.directoryDatabase);
    else {
      const [[row]] = await pool.execute('SELECT singleton FROM directory_authority_lock WHERE singleton=1');
      if (!row) throw new Error('Directory schema unavailable');
    }
    await mdm.verifyPeer();
    res.json({status:'ready', service:source, storage:'mysql', mode:formal ? 'formal' : 'local-isolated'});
  }));
  app.use('/api/integration/v1', createDirectoryIntegrationRouter({
    readSnapshot: () => repository.snapshot({ includeContacts:false }),
    readEmployees: after => require('../mdm-platform/server/directoryEmployeeFeed').readEmployeeFeed(pool,after,retainedStream),
    env: integrationEnv,
  }));
  app.use('/api', express.json({ limit:'64kb' }));
  const sessions = new session.MemoryStore();
  const directSession = session({name:cookieName, secret, store:sessions, resave:false, saveUninitialized:false,
    cookie:{...cookieOptions, maxAge:8*60*60*1000}});
  app.use('/api', (req,res,next) => portalCookie(req) ? next() : directSession(req,res,next));

  async function current(req) {
    const delegated = portalCookie(req);
    if (delegated) {
      const user = await mdm.current(delegated,{checkPassword:true});
      if (!user || !identityInteger(user.accountId) || !identityInteger(user.authVersion)) throw signedOut();
      if (!identityInteger(user.personId) || !canRead(user)) throw denied();
      peerCookies.set(user,delegated);
      return user;
    }
    if (!req.session.mdmCookie) throw signedOut();
    const user = await mdm.current(req.session.mdmCookie);
    const subject = req.session.subject;
    if (!canRead(user) || !sameIdentityInteger(user.accountId,subject.accountId) ||
        !sameIdentityInteger(user.authVersion,subject.authVersion)) {
      await destroy(req);
      throw signedOut();
    }
    peerCookies.set(user,req.session.mdmCookie);
    return user;
  }

  async function readPrivate(user, action) {
    if (!canMaintain(user)) throw denied();
    const db = await pool.getConnection();
    try {
      await db.beginTransaction();
      await authorizeDirectory(db,user);
      const result = await action(db);
      await db.commit();
      return result;
    } catch (err) {
      await db.rollback();
      throw err;
    } finally { db.release(); }
  }

  async function authorizeDirectory(db,user) {
    await lockAuthority(db);
    return verifyMaintenance(db,user);
  }

  async function verifyMaintenance(db,user) {
    // HR decisions and directory writes share this authority lock. Read the
    // current decision after acquisition so a queued write sees a prior revocation.
    const latest = await mdm.current(peerCookies.get(user));
    if (!canMaintain(latest) || !sameIdentityInteger(latest.accountId,user.accountId) ||
        !sameIdentityInteger(latest.authVersion,user.authVersion)) throw denied();
    return lockDirectoryActor(db,latest,latest.directoryAccess ?? null);
  }

  app.post('/api/session/login', run(async (req,res) => {
    if (portalCookie(req)) throw denied();
    const {loginName,password} = req.body || {};
    if (typeof loginName !== 'string' || typeof password !== 'string') throw error('请输入工号和密码','DIRECTORY_LOGIN_INPUT_INVALID',400);
    if (req.session.mdmCookie) await mdm.logout(req.session.mdmCookie).catch(() => {});
    const cookie = await mdm.login({loginName,password});
    try {
      const user = await mdm.current(cookie);
      if (!canRead(user) || !identityInteger(user.accountId) || !identityInteger(user.authVersion)) throw denied();
      await regenerate(req);
      req.session.mdmCookie = cookie;
      req.session.subject = {accountId:user.accountId, authVersion:user.authVersion};
      req.session.csrf = randomBytes(32).toString('hex');
      res.json({user:profile(user), csrfToken:req.session.csrf});
    } catch (err) {
      await mdm.logout(cookie).catch(() => {});
      throw err;
    }
  }));
  app.get('/api/session', run(async (req,res) => {
    const user = await current(req);
    res.json({user:profile(user), csrfToken:csrfToken(req)});
  }));
  app.use('/api', (req,res,next) => {
    if (['GET','HEAD'].includes(req.method)) return next();
    const expected = csrfToken(req);
    const supplied = req.get('X-CSRF-Token') || '';
    if (!expected || !/^[a-f0-9]{64}$/.test(supplied) || !timingSafeEqual(Buffer.from(expected),Buffer.from(supplied))) {
      return next(error('会话校验已变化，请重新登录', 'DIRECTORY_CSRF_INVALID', 403));
    }
    next();
  });
  app.post('/api/session/logout', run(async (req,res) => {
    if (portalCookie(req)) throw denied();
    const cookie = req.session.mdmCookie;
    await destroy(req);
    res.clearCookie(cookieName,cookieOptions);
    if (cookie) await mdm.logout(cookie);
    res.sendStatus(204);
  }));
  app.get('/api/directory/v1', run(async (req,res) => {
    const user = await current(req);
    const snapshot = req.query.include_contacts === 'true'
      ? await readPrivate(user, db => readDirectorySnapshot(db,{includeContacts:true,personnelDetails:true}))
      : await repository.snapshot();
    res.json({...snapshot, source, canMaintain:canMaintain(user)});
  }));
  app.get('/api/research-attendance/directory', run(async (req,res) => {
    await current(req);
    const { departments, offices, persons } = await repository.snapshot();
    res.json({
      departments:departments.map(({id,name,parent_id}) => ({id,name,parent_id})),
      offices:offices.map(({id,name,department_id}) => ({id,name,department_id})),
      persons:persons.map(({employee_no,person_name,current_department_id,office_ids}) =>
        ({employee_no,person_name,current_department_id,office_ids})),
    });
  }));
  app.get('/api/directory/persons/:id/transfers', run(async (req,res) => {
    const user = await current(req);
    const result = await readPrivate(user, db => {
      const personId = directoryId(req.params.id);
      let before;
      if (req.query.before !== undefined) {
        const cursor = typeof req.query.before==='string' && /^(\d{1,19})(?::([1-9]\d{0,3}))?$/.exec(req.query.before);
        if (!cursor || Number(cursor[2] || 0)>MAX_ROWS) throw error('请重新读取调岗记录');
        before={auditId:directoryId(cursor[1]),item:Number(cursor[2] || 0)};
      }
      return readPersonnelTransfers(db,{personIds:[personId],before});
    });
    res.json(result);
  }));
  app.get('/api/directory/transfers/export', run(async (req,res) => {
    const user = await current(req);
    const data = await readPrivate(user, db => readPersonnelTransfers(db,{
      personIds:req.query.person_id===undefined ? undefined : [directoryId(req.query.person_id)], limit:MAX_ROWS
    }));
    if (data.next_cursor) throw error('每次最多导出 5000 条调岗记录，请按员工导出','DIRECTORY_TRANSFER_EXPORT_TOO_LARGE');
    res.attachment('personnel-transfer-records.xlsx').send(await exportTransferWorkbook(data.rows));
  }));
  app.post('/api/directory/preview', run(async (req,res) => {
    const user = await current(req);
    if (!canMaintain(user)) throw denied();
    res.json(await repository.preview(req.body,user));
  }));
  app.post('/api/directory/changes', run(async (req,res) => {
    const user = await current(req);
    if (!canMaintain(user)) throw denied();
    const receipt = await repository.save(req.body,user);
    res.status(receipt.idempotent ? 200 : 201).json(receipt);
  }));
  registerBatchImport(app,{run,current,canMaintain,denied,readPrivate,authorizeDirectory,pool,secret});
  app.get('/api/directory/audit', run(async (req,res) => {
    const user = await current(req);
    const kind = req.query.kind;
    if (!['organization','roster'].includes(kind)) throw error('请选择组织或人员记录','DIRECTORY_AUDIT_KIND_INVALID');
    res.json({rows:await readPrivate(user, db => makePublicationRepository(db).list(kind,{includeDirectoryHistory:true}))});
  }));
  app.get('/api/directory/audit/:id', run(async (req,res) => {
    const user = await current(req);
    const id = identityInteger(req.params.id);
    if (!id) throw error('未找到该条变更记录','DIRECTORY_AUDIT_NOT_FOUND',404);
    const record = await readPrivate(user, db => makePublicationRepository(db).get(String(id)));
    if (!record || !['organization','roster'].includes(record.kind)) throw error('未找到该条变更记录','DIRECTORY_AUDIT_NOT_FOUND',404);
    res.json(record);
  }));
  app.use((req,res) => res.sendStatus(404));
  app.use((err,req,res,next) => {
    if (res.headersSent) return next(err);
    const known = typeof err.code === 'string' && Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode <= 499;
    if (!known) logRequestFailure(req,err,{status:503});
    res.status(known ? err.statusCode : err.type === 'entity.parse.failed' ? 400 : 503).json(known
      ? {code:err.code, error:err.message, ...err.details}
      : {code:'DIRECTORY_UNAVAILABLE',error:err.type === 'entity.parse.failed' ? '请求内容无法读取' : '操作暂未确认，请保留输入并重试核对'});
  });
  return { app, clearSessions:() => sessions.clear() };
}

function formalServiceConfig(env) {
  const formal = formalDirectoryConfig(env);
  if (!formal) return null;
  const origin = new URL(env.DIRECTORY_PUBLIC_ORIGIN);
  const bindHost = env.DIRECTORY_BIND_HOST || '127.0.0.1';
  const employeeNos = (env.DIRECTORY_MAINTAINER_EMPLOYEE_NOS || '').split(',');
  const readerNos = env.DIRECTORY_READER_EMPLOYEE_NOS ? env.DIRECTORY_READER_EMPLOYEE_NOS.split(',') : [];
  const accessNos = [...employeeNos,...readerNos];
  const allLanInterfaces = env.DIRECTORY_ACCESS_MODE === 'http-lan-all-ipv4';
  const lan = origin.protocol === 'http:' && isPrivateIPv4(origin.hostname) &&
    (env.DIRECTORY_ACCESS_MODE === 'http-lan' || allLanInterfaces);
  const tls = origin.protocol === 'https:' && env.DIRECTORY_TLS_CERT_FILE && env.DIRECTORY_TLS_KEY_FILE;
  if ((!lan && !tls) || (allLanInterfaces && (!lan || bindHost !== '0.0.0.0')) ||
      origin.href !== origin.origin+'/' || !isIP(bindHost) ||
      accessNos.some(no => !/^1[0-9]{5}$/.test(no)) || new Set(accessNos).size !== accessNos.length ||
      !String(env.MYSQL_HOST || '').trim() || !Number.isInteger(Number(env.MYSQL_PORT)) ||
      Number(env.MYSQL_PORT) < 1 || Number(env.MYSQL_PORT) > 65535 || env.MYSQL_DATABASE !== formal.mdmDatabase) {
    throw new Error('DIRECTORY_FORMAL_SERVICE_CONFIG_INVALID');
  }
  return { ...formal, origin, bindHost, allLanInterfaces, employeeNos:new Set(employeeNos), readerNos:new Set(readerNos),
    tls:tls ? {cert:readFileSync(env.DIRECTORY_TLS_CERT_FILE),key:readFileSync(env.DIRECTORY_TLS_KEY_FILE),minVersion:'TLSv1.2'} : null };
}

async function startDirectory(env = process.env, pairedStorage = null) {
  const formal = formalServiceConfig(env);
  if (!formal) assertIsolatedDirectoryTarget(env);
  if (pairedStorage && (formal || env.NODE_ENV !== 'test' || pairedStorage.database !== env.MYSQL_DATABASE)) {
    throw new Error('Paired storage requires the verified isolated target');
  }
  const port = Number(env.DIRECTORY_PORT ?? 0);
  if (!Number.isInteger(port) || port < 0 || port > 65535 || [3000,3001,3090,5173,8080,9992,9998].includes(port) ||
      (formal && port !== Number(formal.origin.port || (formal.tls ? 443 : 80)))) {
    throw new Error('Directory service requires a dedicated port');
  }
  if (!env.DIRECTORY_MYSQL_USER || !env.DIRECTORY_MYSQL_PASSWORD) throw new Error('Directory database account is required');
  const mdm = createMdmSessionClient(env.DIRECTORY_MDM_ORIGIN,env.MYSQL_DATABASE,formal);
  await mdm.verifyPeer();
  const pool = mysql.createPool({ host:env.MYSQL_HOST, port:Number(env.MYSQL_PORT), database:formal?.directoryDatabase || pairedStorage?.database || directoryDatabase(env.MYSQL_DATABASE),
    user:env.DIRECTORY_MYSQL_USER, password:env.DIRECTORY_MYSQL_PASSWORD, connectionLimit:6, queueLimit:12, connectTimeout:3000,
    supportBigNumbers:true, bigNumberStrings:true });
  try {
    if (formal) await verifyFormalDirectoryDatabase(pool,formal,formal.directoryDatabase);
    else {
      const [[gate]] = await pool.query('SELECT singleton FROM directory_authority_lock WHERE singleton=1');
      if (!gate) throw new Error('Directory schema not prepared');
    }
    await verifyPersonnelColumns(pool);
    const {app,clearSessions} = createDirectoryApp({pool,mdm,secret:randomBytes(32).toString('hex'),formal,integrationEnv:env,
      retainedStream:pairedStorage?.stream,portalSession:env.DIRECTORY_PORTAL_SESSION==='1'});
    let server;
    await new Promise((resolve,reject) => {
      server = formal?.tls ? createServer(formal.tls,app).listen(port,formal.bindHost,resolve)
        : app.listen(port,formal?.bindHost || '127.0.0.1',resolve);
      server.once('error',reject);
    });
    return { port:server.address().port, async close() {
      await new Promise((resolve,reject) => server.close(err => err ? reject(err) : resolve()));
      clearSessions();
      await pool.end();
    } };
  } catch (err) { await pool.end(); throw err; }
}

if (require.main === module) {
  startDirectory().then(running => {
    console.log(`ORGANIZATION_DIRECTORY_LISTENING port=${running.port}`);
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => running.close());
  }).catch(() => { console.error('Organization directory startup failed. Check the selected database, MDM peer and network configuration.'); process.exitCode=1; });
}

module.exports = { startDirectory, createDirectoryApp };
