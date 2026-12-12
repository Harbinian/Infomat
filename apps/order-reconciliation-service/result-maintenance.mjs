import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const worker = fileURLToPath(new URL('./scripts/batch-maintenance.mjs',import.meta.url));
const batchPattern = /^[A-Za-z0-9_-]{1,80}$/;
const sourceErrors = {
  BATCH_NOT_FOUND:'这次盘点已不存在，请刷新批次列表。',
  BATCH_RUNNING:'正在执行盘点，请等待完成后再操作。',
  BATCH_FILE_REMOVAL_INCOMPLETE:'已移除库内结果，批次文件尚未清完。请重新选择该批次并继续删除。',
  NOT_ENOUGH_FREE_SPACE:'临时可用空间不足，无法回收主库空间。',
  RESULT_DATABASE_BUSY:'结果库仍有读写操作，请稍后重试。',
  INVALID_BATCH_STATUS:'该批次当前不能删除。'
};

function runWorker(root, action, ...args) {
  return new Promise((resolve,reject) => {
    execFile(process.execPath,[worker,action,root,...args],{
      env:{...process.env,SQLITE_TMPDIR:root},windowsHide:true,maxBuffer:1024*1024
    },(error,stdout,stderr) => {
      if (error) {
        const code = stderr.split(/\r?\n/).find(line => Object.hasOwn(sourceErrors,line.trim()))?.trim();
        reject(new Error(sourceErrors[code] || '结果维护未完成，请刷新后核对当前状态。'));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error('结果维护未返回可核对的状态，请刷新后查看。'));
      }
    });
  });
}

export function createResultMaintenance({root, checkAvailable, closeBatch, send}) {
  let operation = null;
  return {
    get active() { return operation?.status==='running'; },
    async handle(req,res,url) {
      const batch = url.searchParams.get('batch');
      if (req.method==='GET') {
        if (!url.search) {
          const data = this.active ? {} : await runWorker(root,'list');
          send(res,200,{ok:true,operation,...data});
          return;
        }
        if (url.searchParams.size!==1 || !batchPattern.test(batch || '')) {
          send(res,400,{ok:false,error:'请选择有效的盘点批次。'});
          return;
        }
        if (this.active) {
          send(res,409,{ok:false,error:'正在维护盘点结果，请等待操作完成。'});
          return;
        }
        try {
          const data = await runWorker(root,'preview',batch);
          send(res,200,{ok:true,...data});
        } catch (error) {
          const status = error.message===sourceErrors.BATCH_NOT_FOUND ? 404 : 503;
          send(res,status,{ok:false,error:error.message});
        }
        return;
      }
      if (req.method!=='POST') {
        res.setHeader('Allow','GET, POST');
        send(res,405,{ok:false,error:'请从结果管理页面发起操作。'});
        return;
      }
      if (url.search || req.headers['x-requested-with']!=='order-reconciliation' ||
          !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
        send(res,403,{ok:false,error:'请从当前结果管理页面发起操作。'});
        return;
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk.toString('utf8');
        if (body.length>1024) {
          send(res,400,{ok:false,error:'请求内容过长，请从页面重新操作。'});
          return;
        }
      }
      let input;
      try { input = JSON.parse(body); } catch { input = null; }
      const action = input?.action;
      const batchId = input?.batchId;
      const validDelete = action==='delete' && typeof batchId==='string' &&
        batchPattern.test(batchId) && input.confirmation===batchId;
      const validCompact = action==='compact' && batchId===undefined && input.confirmation==='回收空间';
      if (!validDelete && !validCompact) {
        send(res,400,{ok:false,error:'确认内容与所选操作不符。'});
        return;
      }
      const blocked = this.active ? '正在维护盘点结果，请等待操作完成。' : checkAvailable();
      if (blocked) {
        send(res,409,{ok:false,error:blocked});
        return;
      }
      if (validDelete) closeBatch(batchId);
      const started = {action,batchId,status:'running',startedAt:new Date().toISOString()};
      const args = validDelete ? [batchId,batchId] : ['COMPACT'];
      operation = started;
      runWorker(root,action,...args).then(
        result => { operation = {...started,status:'succeeded',result}; },
        error => { operation = {...started,status:'failed',error:error.message}; }
      );
      send(res,202,{ok:true,operation:started});
    }
  };
}
