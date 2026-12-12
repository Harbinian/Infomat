import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const cookieName = 'quality_platform_session';
const minute = 60000;
const assets = new Map([
  ['/login.js','text/javascript'],['/styles.css','text/css'],
]);
const pages = new Map([['/','index.html'],['/index.html','index.html'],['/login','login.html'],
  ['/login.html','login.html'],['/platform.html','platform.html'],['/transfer.html','transfer.html']]);
const hash = token => createHash('sha256').update(token).digest('hex');
function cookieKey(req) {
  const tokens = String(req.headers.cookie || '').split(';').map(v=>v.trim())
    .filter(v=>v.startsWith(cookieName+'=')).map(v=>v.slice(cookieName.length+1));
  return tokens.length===1 && /^[a-z\d_-]{43}$/i.test(tokens[0]) ? hash(tokens[0]) : undefined;
}
function json(res,status,data) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(data));
}
function error(status) { return Object.assign(new Error(),{status}); }
async function payload(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw error(415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) throw error(413);
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  try {
    const data = JSON.parse(raw);
    if (!data || Array.isArray(data) || typeof data!=='object') throw error(400);
    // These two routes accept flat objects with string values only.
    const names = [...raw.matchAll(/("(?:\\.|[^"\\])*")\s*(:)?/gu)].filter(m=>m[2]).map(m=>JSON.parse(m[1]));
    if (names.length!==Object.keys(data).length || !Object.values(data).every(v=>typeof v==='string')) throw error(400);
    return data;
  } catch { throw error(400); }
}
function validLogin(data) {
  const keys = Object.keys(data);
  const extra = Object.hasOwn(data,'qinzheUsername') || Object.hasOwn(data,'qinzhePassword');
  const pairs = extra ? [['username','password'],['qinzheUsername','qinzhePassword']] : [['username','password']];
  return keys.length===pairs.length*2 && pairs.every(([user,password])=>Object.hasOwn(data,user) && Object.hasOwn(data,password) &&
    data[user].length>0 && data[user].length<=128 && data[user].trim()===data[user] &&
    !/[\u0000-\u001f\u007f]/u.test(data[user]) && data[password].length>0 && data[password].length<=1024);
}

export function createLoginGateway({authenticate,login,health,clock=Date.now}) {
  if (![authenticate,login,health].every(f=>typeof f==='function')) throw new TypeError('登录入口配置不完整。');
  const sessions = new Map();
  const failures = [];
  let checking = 0;
  function release(session) {
    if (session.revoked && !session.requests && session.context) {
      const context = session.context;
      session.context = null;
      Promise.resolve().then(()=>context.close?.()).catch(()=>{});
    }
  }
  function revoke(key) {
    const session = sessions.get(key);
    if (!session) return;
    sessions.delete(key);
    session.revoked = true;
    release(session);
  }
  function sweep() {
    const time = clock();
    for (const [key,session] of sessions)
      if (session.last+30*minute<=time || session.start+8*60*minute<=time) revoke(key);
    while (failures.length && failures[0]+minute<=time) failures.shift();
  }
  const timer = setInterval(sweep,minute).unref();
  const app = http.createServer(async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; object-src 'none'");
    const fail = (status,message) => json(res,status,{error:message});
    try {
      if (!['localhost','127.0.0.1'].some(h=>req.headers.host===h+':'+req.socket.localPort) ||
          (req.headers.origin && req.headers.origin!=='http://'+req.headers.host) || req.headers['sec-fetch-site']==='cross-site')
        return fail(403,'请从本机中台访问。');
      if (!await authenticate(req,res)) {
        if (!res.writableEnded) fail(401,'需要本机工作台身份。');
        return;
      }
      if (req.method==='POST' && req.headers['x-requested-with']!=='quality-sync') return fail(403,'请从本机中台提交。');
      sweep();
      const key = cookieKey(req);
      const session = sessions.get(key);
      const path = req.url;
      if (req.method==='GET' && path==='/api/health') return json(res,200,await health());
      if (req.method==='GET' && path==='/favicon.ico') {res.writeHead(204);return res.end();}
      if (req.method==='GET' && (pages.has(path) || assets.has(path))) {
        const page = pages.has(path);
        const file = page ? (session ? pages.get(path) : 'login.html') : path.slice(1);
        const contents = await readFile(new URL('./public/'+file,import.meta.url));
        res.writeHead(200,{'Content-Type':(page?'text/html':assets.get(path))+'; charset=utf-8'});
        return res.end(contents);
      }
      if (req.method==='POST' && path==='/api/logout') {
        if (Object.keys(await payload(req)).length) return fail(400,'退出请求格式无效。');
        revoke(key);
        res.setHeader('Set-Cookie',cookieName+'=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
        return json(res,200,{authenticated:false});
      }
      if (req.method==='POST' && path==='/api/login') {
        if (checking>=2 || failures.length>=6) {
          res.setHeader('Retry-After','60');
          return fail(429,'登录请求过于频繁，请稍后再试。');
        }
        const credentials = await payload(req);
        if (!validLogin(credentials)) return fail(400,'请填写完整的数据库用户名和密码。');
        if (checking>=2 || failures.length>=6) return fail(429,'登录请求过于频繁，请稍后再试。');
        checking++;
        let context;
        try {
          context = await login(credentials);
        } catch (cause) {
          if (cause?.status===503) return fail(503,'数据库连接暂不可用，请稍后重试。');
          failures.push(clock());
          return fail(401,'数据库登录未通过。请核对账号、密码及三个数据库的访问权限。');
        } finally {
          checking--;
          for (const name of Object.keys(credentials)) delete credentials[name];
        }
        if (res.destroyed) {await context.close?.();return;}
        revoke(key);
        if (sessions.size>=32) revoke(sessions.keys().next().value);
        const token = randomBytes(32).toString('base64url');
        sessions.set(hash(token),{context,requests:0,revoked:false,start:clock(),last:clock()});
        res.setHeader('Set-Cookie',cookieName+'='+token+'; Path=/; HttpOnly; SameSite=Strict');
        return json(res,200,{authenticated:true});
      }
      if (!session) {
        if (path==='/api/status' && req.method==='GET') return json(res,200,{authRequired:true,authenticated:false});
        return fail(401,'请先使用数据库身份登录中台。');
      }
      session.last = clock();
      session.requests++;
      try {
        const inner = session.context.app;
        const handler = inner.listeners('request')[0];
        await handler.call(inner,req,res);
      } finally {session.requests--;release(session);}
    } catch (cause) {
      if (res.headersSent || res.destroyed) return;
      const status = [400,413,415,503].includes(cause?.status) ? cause.status : 500;
      return fail(status,status===503 ? '中台存储暂不可用。' : status===500 ? '中台请求暂未完成。':'登录请求格式无效。');
    }
  });
  app.once('close',()=>{clearInterval(timer);for (const key of sessions.keys()) revoke(key);});
  return app;
}
