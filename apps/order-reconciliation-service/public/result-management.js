import {validCommand} from '/ops-contract.js';
const start=document.getElementById('start-batch');
const byId = id => document.getElementById(id);
const table = byId('batches');
const compact = byId('compact');
const refresh = byId('refresh');
const notice = byId('notice');
const error = byId('error');
const dialog = byId('confirm-dialog');
const dialogError = byId('dialog-error');
const confirmation = byId('confirmation');
const confirmAction = byId('confirm-action');
const endpoint = '/ops/api/results';
const dateFormat = new Intl.DateTimeFormat('zh-CN',{
  dateStyle:'short',timeStyle:'medium',timeZone:'Asia/Shanghai'
});
const statuses = {running:'进行中',succeeded:'已完成',failed:'失败',deleted:'待清理批次文件'};
const count = value => value.toLocaleString('zh-CN');

let selection = null;
let busy = false;
let timer;

function size(bytes) {
  if (!bytes) return '0 B';
  const unit = Math.min(Math.floor(Math.log(bytes)/Math.log(1024)),3);
  return (bytes / 1024**unit).toLocaleString('zh-CN',{maximumFractionDigits:2}) +
    ' ' + ['B','KiB','MiB','GiB'][unit];
}

function show(element,text) {
  element.hidden = !text;
  element.textContent = text;
}

async function request(url,options) {
  let response,data;
  try {
    response = await fetch(url,options);
    data = await response.json();
  } catch {
    throw new Error(options?.method==='POST'
      ? '提交结果待核实，请关闭本框后刷新结果。'
      : '暂时无法读取维护状态，请刷新重试。');
  }
  if (!response.ok) throw new Error(data.error);
  return data;
}

function showOperation(operation) {
  const action = {inventory:'全量盘点',delete:'删除批次结果',compact:'回收主库空间'}[operation.action];
  show(error,operation.error);
  if (operation.status==='running') {
    show(notice,'正在' + action + '，结果处理完成后会自动刷新。');
  } else if (operation.status==='succeeded') {
    const result = operation.result;
    if (operation.action==='delete') {
      show(notice,'已删除批次 ' + operation.batchId + ' 的结果。已移除批次文件 ' + size(result.files.bytes) + '。');
    } else {
      const returned = Math.max(0,result.before.bytes - result.after.bytes);
      show(notice,'已完成主库空间回收，文件减少 ' + size(returned) + '。');
    }
  } else {
    show(notice,'');
  }
}

function renderBatches(batches) {
  const fragment = document.createDocumentFragment();
  for (const batch of batches) {
    const row = document.createElement('tr');
    for (const value of [dateFormat.format(new Date(batch.startedAt)),batch.id,statuses[batch.status] || batch.status]) {
      row.insertCell().textContent = value;
    }
    const fileSize = row.insertCell();
    fileSize.className = 'result-file-size';
    fileSize.textContent = batch.resultFileBytes == null ? '—' : size(batch.resultFileBytes);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'danger';
    button.textContent = batch.status==='deleted' ? '继续删除' : '删除结果';
    button.disabled = batch.status==='running';
    button.addEventListener('click',() => previewBatch(batch.id));
    row.insertCell().append(button);
    fragment.append(row);
  }
  table.replaceChildren(fragment);
  byId('empty').hidden = Boolean(batches.length);
}

async function load() {
  clearTimeout(timer);
  start.disabled = true;
  refresh.disabled = true;
  compact.disabled = true;
  show(error,'');
  try {
    const data = await request(endpoint);
    const collecting=data.batches?.some(batch=>batch.status==='running');
    busy = data.operation?.status==='running' || collecting;
    start.disabled=Boolean(busy);
    if (collecting) show(notice,'全量盘点正在执行，结束后自动刷新。');
    else show(notice,'');
    if (data.operation) showOperation(data.operation);
    if (data.batches) {
      byId('database-size').textContent = size(data.database.bytes);
      byId('reusable-size').textContent = size(data.database.reusableBytes);
      compact.disabled = busy || data.database.reusableBytes===0;
      renderBatches(data.batches);
    }
  } catch (failure) {
    show(error,failure.message || '结果管理暂不可用，请刷新重试。');
    compact.disabled = true;
    table.replaceChildren();
  } finally {
    refresh.disabled = false;
    if (busy) {
      for (const button of table.querySelectorAll('button')) button.disabled = true;
      timer = setTimeout(load,1500);
    }
  }
}

function openConfirmation(action, batchId, details) {
  selection = {action,batchId,expected:batchId || (action==='inventory' ? '全量盘点' : '回收空间')};
  confirmation.value = '';
  confirmation.disabled = false;
  byId('cancel').disabled = false;
  confirmAction.disabled = true;
  const label = {delete:'删除批次结果',inventory:'开始全量盘点',compact:'回收主库空间'}[action];
  byId('dialog-title').textContent = label;
  byId('dialog-details').textContent = details+'\n系统会先验证恢复副本。校验失败时操作停止。';
  byId('confirm-label').textContent = '请输入 ' + selection.expected + ' 以确认';
  confirmAction.textContent = label;
  show(dialogError,'');
  dialog.showModal();
  confirmation.focus();
}

async function previewBatch(batchId) {
  if (busy) return;
  start.disabled = true;
  refresh.disabled = true;
  for (const button of table.querySelectorAll('button')) button.disabled = true;
  const canCompact = !compact.disabled;
  compact.disabled = true;
  show(error,'');
  try {
    const query = new URLSearchParams({batch:batchId});
    const {files,rows,savedMaterialReviews} = await request(endpoint + '?' + query);
    const scope = ['批次 ' + batchId,
      '原始快照 ' + count(rows.snapshots) + ' 条，核对明细 ' + count(rows.ledger) + ' 条。',
      '批次文件 ' + count(files.files) + ' 个，占 ' + size(files.bytes) + '。'];
    if (savedMaterialReviews) scope.push('此批次附有 ' + count(savedMaterialReviews) + ' 份已保存复核，随批次结果删除。');
    scope.push('删除涵盖此批次的检查和统计结果，完成后无法从本页撤销。');
    openConfirmation('delete',batchId,scope.join('\n'));
  } catch (failure) {
    show(error,failure.message || '无法取得删除范围，请刷新重试。');
  } finally {
    refresh.disabled = false;
    start.disabled=false;
    compact.disabled = !canCompact;
    for (const row of table.rows) {
      row.querySelector('button').disabled = row.cells[2].textContent===statuses.running;
    }
  }
}

confirmation.addEventListener('input',() => {
  confirmAction.disabled = confirmation.value!==selection?.expected;
});
byId('cancel').addEventListener('click',() => dialog.close());
dialog.addEventListener('cancel',event => {
  if (confirmation.disabled) event.preventDefault();
});
byId('confirm-form').addEventListener('submit',async event => {
  event.preventDefault();
  if (!selection || busy || confirmation.value!==selection.expected) return;
  confirmation.disabled = confirmAction.disabled = byId('cancel').disabled = true;
  try {
    const {action,batchId} = selection;
    const command={action,confirmation:confirmation.value};
    if(batchId) command.batchId=batchId;
    if(!validCommand(command)) throw new Error('请核对所选操作和确认内容。');
    const query=new URLSearchParams({action});
    if(batchId) query.set('batch',batchId);
    const headers={'X-Requested-With':'order-reconciliation'};
    const {ticket}=await request('/ops/api/ticket?'+query,{headers});
    show(dialogError,'正在建立并校验恢复副本，请等待处理结果。');
    const {operation}=await request(action==='inventory'?'/ops/api/batches':endpoint,{
      method:'POST',headers:{...headers,'Content-Type':'application/json','X-Ops-Ticket':ticket},
      body:JSON.stringify(command)
    });
    busy = true;
    if(operation) showOperation(operation);
    dialog.close();
    load();
  } catch (failure) {
    show(dialogError,failure.message || '提交结果待核实，请关闭本框后刷新结果。');
    confirmation.disabled = confirmAction.disabled = byId('cancel').disabled = false;
  }
});
compact.addEventListener('click',() => openConfirmation('compact',undefined,
  '回收会压缩 SQLite 主库，可能持续数分钟。回收期间暂停盘点和历史结果查询。'));
start.addEventListener('click',()=>openConfirmation('inventory',undefined,
  '本次将重新只读查询用友、转换平台和勤哲，生成新的批次及结果。原盘点记录保留。'));
refresh.addEventListener('click',load);
load();
