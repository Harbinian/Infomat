import { spawn } from 'node:child_process';
import { join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('./windows-peer-auth.ps1', import.meta.url));
const sockets = new WeakMap();
const port = value => Number.isInteger(value) && value > 0 && value < 65536;

function verify(clientPort, serverPort) {
  const root = process.env.SystemRoot;
  if (process.platform !== 'win32' || !root || !win32.isAbsolute(root)) return Promise.resolve(false);
  const exe = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const env = {};
  for (const key of ['SystemRoot', 'SystemDrive', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return new Promise(resolve => {
    const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive',
      '-File', helper, String(clientPort), String(serverPort)], {
      env, windowsHide: true, stdio: 'ignore', shell: false,
    });
    let settled = false;
    function finish(ok) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    }
    const timer = setTimeout(() => {
      child.kill();
      finish(false);
    }, 15000);
    child.once('error', () => finish(false));
    child.once('close', (code, signal) => finish(signal === null && code === 0));
  });
}

export async function authenticateWindowsPeer(req, res) {
  const socket = req.socket;
  const clientPort = socket.remotePort;
  const serverPort = socket.localPort;
  if (!socket.destroyed && socket.remoteAddress === '127.0.0.1' && socket.localAddress === '127.0.0.1' &&
      port(clientPort) && port(serverPort) && clientPort !== serverPort) {
    let checked = sockets.get(socket);
    if (!checked) {
      checked = verify(clientPort, serverPort).catch(() => false);
      sockets.set(socket, checked);
    }
    if (await checked && !socket.destroyed && clientPort === socket.remotePort && serverPort === socket.localPort) return true;
  }
  if (!res.destroyed && !res.headersSent) {
    res.writeHead(403, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', Connection:'close'});
    res.end(JSON.stringify({error:'当前连接未通过本机 Windows 账号核验。'}));
  }
  return false;
}
