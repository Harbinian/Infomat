import { startLookupDesk } from '../server.mjs';
import { authenticateWindowsPeer } from './windows-peer-auth.mjs';

try {
  const [part, portText, selection, ...extra] = process.argv.slice(2);
  if (process.platform !== 'win32' || extra.length || (selection !== undefined && selection !== '--allow-part-selection') ||
      !/^[0-9]{1,5}$/.test(portText))
    throw new Error('请用 Windows 正式只读入口指定零件编号与本机端口。');
  const app = await startLookupDesk(process.env,{part,port:Number(portText),allowPartSelection:selection === '--allow-part-selection',
    authenticate:authenticateWindowsPeer});
  console.log('正式只读工作台 http://127.0.0.1:' + app.server.address().port + '/');
  const stop = () => app.stop().then(() => process.exit(0)).catch(() => process.exit(1));
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
} catch (error) {
  console.error(error?.code === 'EADDRINUSE' ? '指定的本机端口已被占用。' :
    error instanceof Error && /^[\u3400-\u9fff]/u.test(error.message) ? error.message : '正式只读工作台启动失败。');
  process.exitCode = 1;
}
