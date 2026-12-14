import {execFile,fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const worker = fileURLToPath(new URL('./scripts/batch-maintenance.mjs',import.meta.url));
const batchPattern = /^[A-Za-z0-9_-]{1,80}$/;
const sourceErrors = {
  BATCH_NOT_FOUND:'这次盘点已不存在，请刷新批次列表。',
  BATCH_RUNNING:'正在执行盘点，请等待完成后再操作。',
  BATCH_FILE_REMOVAL_INCOMPLETE:'已移除库内结果，批次文件尚未清完。请重新选择该批次并继续删除。',
  NOT_ENOUGH_FREE_SPACE:'临时可用空间不足，无法回收主库空间。',
  RESULT_DATABASE_BUSY:'结果库仍有读写操作，请稍后重试。',
  RECOVERY_REQUIRED:'当前无法建立并校验恢复副本，操作已停止。请核对独立恢复目录和可用空间。',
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

// A child verifies recovery before reporting acceptance. Waiting for the
// child to exit keeps the maintenance lock through the actual mutation.
function protectedWorker(root,action,args,onVerified) {
  return new Promise((resolve,reject)=>{
    const child=fork(worker,[action,root,...args],{
      env:{...process.env,SQLITE_TMPDIR:root},windowsHide:true,silent:true,execArgv:[]
    });
    let stdout='',stderr='',verified=false;
    child.stdout.setEncoding('utf8').on('data',chunk=>{stdout+=chunk;});
    child.stderr.setEncoding('utf8').on('data',chunk=>{stderr+=chunk;});
    child.once('message',({recoveryId})=>{
      verified=onVerified(recoveryId);
      if (child.connected) child.send({recoveryId,approved:verified});
    });
    child.once('error',()=>reject(new Error('MAINTENANCE_FAILED')));
    child.once('close',code=>{
      if (code || !verified) {
        const reason=stderr.split(/\r?\n/).find(line=>Object.hasOwn(sourceErrors,line));
        reject(new Error(reason||'MAINTENANCE_FAILED'));
        return;
      }
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('MAINTENANCE_FAILED')); }
    });
  });
}

export function createResultMaintenance({root, checkAvailable, closeBatch, send, runner}) {
  let operation = null;
  return {
    get active() { return operation?.status==='running'; },
    async handle(req,res,url,access) {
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
      const {command,log}=access;
      const {action,batchId}=command;
      const blocked=this.active ? '正在维护盘点结果，请等待操作完成。' : checkAvailable();
      if (blocked) {
        send(res,409,{ok:false,error:blocked});
        return;
      }
      if (action==='delete') closeBatch(batchId);
      const started={action,batchId,status:'running',startedAt:new Date().toISOString()};
      const args=action==='delete' ? [batchId,batchId] : action==='compact' ? ['COMPACT'] : [];
      operation=started;
      try {
        const result=await protectedWorker(root,action,args,recoveryId=>{
          started.recoveryId=recoveryId;
          log('recovery_verified:'+recoveryId);
          if (res.destroyed || res.writableEnded) return false;
          if (action!=='inventory') send(res,202,{ok:true,operation:started});
          return true;
        });
        if (action==='inventory') {
          if (res.destroyed || res.writableEnded) throw new Error('OPERATION_CANCELLED');
          const id=await runner.start();
          operation=null;
          log('inventory_started:'+id);
          send(res,202,{batchId:id,status:'running',recoveryId:result.recoveryId});
        } else {
          operation={...started,status:'succeeded',result};
          log('succeeded');
        }
      } catch (error) {
        const message=sourceErrors[error.message] || '操作未完成，请刷新后核对当前状态。';
        operation={...started,status:'failed',error:message};
        log('failed');
        if (!res.headersSent && !res.destroyed) send(res,error.message==='RECOVERY_REQUIRED'?412:503,{ok:false,error:message});
      }
    }
  };
}
