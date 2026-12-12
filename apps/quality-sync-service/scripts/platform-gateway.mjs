import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { authenticateWindowsPeer } from './windows-peer-auth.mjs';

// Docker Desktop cannot identify a browser's Windows SID after forwarding a TCP connection.
const localPort = 3009;
const containerPort = 3010;
const token = await readFile(join(process.env.LOCALAPPDATA,'Infomat','quality-platform','private','gateway-token'),'utf8');
if (process.platform !== 'win32' || !/^[a-f0-9]{64}$/.test(token)) throw new Error('本机身份入口配置无效。');
const backendHost = '127.0.0.1:' + containerPort;
function fail(res,status,message) {
  if (res.headersSent) return res.destroy();
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify({error:message}));
}
const server = http.createServer(async (req,res) => {
  if (!['localhost:' + localPort,'127.0.0.1:' + localPort].includes(req.headers.host) ||
      !['GET','POST'].includes(req.method) || !/^\/(?!\/)[A-Za-z0-9./-]*$/.test(req.url))
    return fail(res,403,'请从本机工作台访问。');
  if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host ||
      req.headers['sec-fetch-site'] === 'cross-site') return fail(res,403,'请从本机工作台访问。');
  if (!await authenticateWindowsPeer(req,res)) return;
  const headers = {host:backendHost,authorization:'Bearer ' + token};
  for (const key of ['content-type','content-length','x-requested-with','sec-fetch-site']) {
    if (req.headers[key]) headers[key] = req.headers[key];
  }
  // Browser cookies are shared across ports on this host. Only forward this application's session.
  const cookies = (req.headers.cookie || '').split(';').map(item=>item.trim()).filter(item=>item.startsWith('quality_platform_session='));
  if (cookies.length) headers.cookie = cookies.join('; ');
  if (req.headers.origin) headers.origin = 'http://' + backendHost;
  const upstream = http.request({hostname:'127.0.0.1',port:containerPort,path:req.url,method:req.method,headers}, response => {
    res.writeHead(response.statusCode,response.headers);
    response.on('error',()=>res.destroy());
    response.pipe(res);
  });
  upstream.setTimeout(150000,()=>upstream.destroy());
  upstream.on('error',()=>fail(res,503,'Docker 中台暂时不可用，请稍后重试。'));
  res.on('close',()=>upstream.destroy());
  req.pipe(upstream);
});
server.listen(localPort,'127.0.0.1',()=>console.log('Windows 账号入口已连接 Docker 中台。'));
