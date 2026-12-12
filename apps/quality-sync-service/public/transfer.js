'use strict';

const $ = id => document.getElementById(id);
const kind = 'transfer-correction';
const systems = {kfu:'KFU',qinzhe:'勤哲'};
const states = {preview:'待确认',needs_review:'待核实',pending:'待处理',running:'办理中',partial:'部分完成',
  failed:'待重试',conflict:'数据已变化',complete:'已完成'};
let settings, view, intent, expiryTimer;
let kfuCheck;
let requestRevision = 0, loading = false, writing = false;
let occupiedRevision = 0, occupiedLoading = false, occupiedPage = null, pendingSelected = false;
const archiveStates = {active:'未归档',archived:'已归档',unknown:'归档待核实'};

function node(tag,text,className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}
const selectedPart = () => $('part').value.trim();
const validPart = part => /^SC[0-9]+$/.test(part) && part.length <= 128;
const display = value => value === null || value === undefined || value === '' ? '未填写' : String(value);

function tell(message='',error=false) {
  $('feedback').textContent = message;
  $('feedback').hidden = !message;
  $('feedback').classList.toggle('error',error);
}
async function api(route,body) {
  const options = body === undefined ? {} : {
    method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'quality-sync'},body:JSON.stringify(body),
  };
  const response = await fetch('/api/'+route,{...options,cache:'no-store'});
  deskSession.check(response);
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || '请求未完成，请重试。');
    if (response.status === 409 && data.kfuCheck) error.kfuCheck = data.kfuCheck;
    throw error;
  }
  return data;
}
function showKfuCheck(check) {
  kfuCheck = check;
  $('transfer-kfu').replaceChildren(kfuCheckUI.render(check));
}
function canConfirm() {
  if (!settings?.writeEnabled || !view || view.part !== selectedPart() || view.target !== $('target').value ||
      !view.id || view.supersededBy || view.ownCardStatus==='issued' || kfuCheckUI.blocks(kfuCheck) ||
      kfuCheckUI.blocks(view.kfuCheck)) return false;
  const rows = view.rows;
  if (rows.length !== 2 || !Object.keys(systems).every(name=>rows.some(row=>row.system === name)) ||
      rows.some(row=>row.after !== view.target)) return false;
  if (view.status === 'preview') return view.ownCardStatus==='not_issued' && view.writeAllowed===true && !view.issues.length && view.evidence.length > 0 &&
    !view.targetEvidence.length && (!view.expiresAt || Date.parse(view.expiresAt)>Date.now()) &&
    rows.some(row=>row.before !== view.target);
  return ['partial','failed'].includes(view.status);
}
function controls() {
  const available = settings?.transferCorrection === true && validPart(selectedPart());
  $('part').disabled = writing;
  $('target').disabled = writing;
  $('load-occupied').hidden = settings?.transferOccupied !== true;
  const busyOccupied = occupiedLoading || loading;
  $('load-occupied').disabled = $('load-occupied').hidden || !available || busyOccupied;
  const page = selectedPage();
  $('issued-group').disabled = busyOccupied;
  $('pending-group').disabled = busyOccupied;
  $('occupied-prev').disabled = busyOccupied || !page?.offset;
  $('occupied-next').disabled = busyOccupied || page?.nextOffset == null;
  $('preview').disabled = !available || !$('target').value.trim() || loading || occupiedLoading;
  $('load-history').disabled = !available || loading;
  $('actions').hidden = !canConfirm();
  $('stage').disabled = loading || occupiedLoading || !canConfirm();
  $('confirm').disabled = loading || occupiedLoading || !intent || !canConfirm();
  for (const button of $('history').querySelectorAll('button')) button.disabled = loading;
}
function clearView() {
  clearTimeout(expiryTimer);
  intent = null;
  if ($('transfer-dialog').open) $('transfer-dialog').close();
  view = null;
  $('detail').hidden = true;
  $('detail-content').replaceChildren();
}
function clearOccupied() {
  occupiedRevision++;
  occupiedLoading = false;
  occupiedPage = null;
  pendingSelected = false;
  $('occupied').hidden = true;
  $('number-groups').hidden = true;
  $('own-card').replaceChildren();
  $('occupied-pages').hidden = true;
  $('occupied-context').textContent = '';
  $('occupied-feedback').textContent = '';
  $('occupied-list').replaceChildren();
  $('occupied-issues').replaceChildren();
}
function cardNotice(data) {
  const hold = node('div',undefined,'card-hold');
  const issued = data.ownCardStatus==='issued';
  const [message,...issues] = data.ownCardIssues || [];
  hold.append(node('strong',message || (issued ? '本件已下发流转卡，不能只改两处订单。' : '本件流转卡归属待核实。')));
  if (issued) {
    const link = node('a','打开本件三库调整');
    link.href='/#'+data.part;
    hold.append(' ',link);
  }
  for (const issue of issues) hold.append(node('p',issue));
  if (data.ownCards?.length) {
    const detail = node('details');
    detail.append(node('summary','查看本件流转卡明细（'+data.ownCards.length+'）'),
      table(['零组件图号','零件质量编号','归档状态','流转卡定位'],data.ownCards.map(card=>[
        card.drawing,card.quality,archiveStates[card.archiveState] || archiveStates.unknown,locator(card)])));
    hold.append(detail);
  }
  return hold;
}
function locator(item) {
  return '模板 '+display(item.template)+' · 实例 '+display(item.instance)+' · 第 '+display(item.row)+' 行';
}
function selectedPage() {
  return pendingSelected ? occupiedPage?.pending : occupiedPage;
}
function validateNumberPage(data,offset,pending) {
  if (data?.offset !== offset || !Number.isSafeInteger(data.total) || data.total < 0 ||
      !(data.nextOffset === null || (Number.isSafeInteger(data.nextOffset) && data.nextOffset > offset)) ||
      !Array.isArray(data.issues) || !Array.isArray(data.items) || data.items.some(item=>
        typeof item.quality !== 'string' || typeof item.matchesCurrent !== 'boolean' ||
        !Array.isArray(item.owners) || !item.owners.length ||
        item.owners.some(owner=>!owner.part || (!pending && !Object.hasOwn(archiveStates,owner.archiveState))))) {
    throw new Error('返回的质量编号与本页不符，请重新读取。');
  }
}
function showNumberGroup(pending) {
  pendingSelected = pending;
  const data = selectedPage();
  const {offset} = data;
  $('issued-group').setAttribute('aria-pressed',String(!pending));
  $('pending-group').setAttribute('aria-pressed',String(pending));
  $('group-note').textContent = pending ? '其他 SC 在中间表使用的编号，仅供选号参考。' : '含已归档的流转卡，同图号下已占用的编号不能选用。';
  $('occupied-issues').replaceChildren(...data.issues.map(issue=>node('p',issue)));
  const listing = table(pending ? ['待下发质量编号','其他零件编号','生产订单中间表新定位'] :
    ['已占质量编号','其他零件编号','归档状态','流转卡定位'],[]);
  for (const item of data.items) {
    for (const [index,owner] of item.owners.entries()) {
      const row = listing.tBodies[0].insertRow();
      if (index === 0) {
        const cell = row.insertCell();
        cell.rowSpan = item.owners.length;
        cell.textContent = item.quality;
        if (item.matchesCurrent) cell.append(node('span','本件原号','badge warn'));
      }
      row.insertCell().textContent = owner.part;
      if (!pending) row.insertCell().textContent = archiveStates[owner.archiveState];
      row.insertCell().textContent = locator(owner);
    }
  }
  const list = $('occupied-list');
  list.replaceChildren(...(data.items.length ? [listing] : []));
  list.scrollTop = 0;
  $('occupied-feedback').textContent = data.items.length ? '' : data.issues.length ?
    '本页未列出可核实的编号。' : offset ? '本页暂无记录，请重新查询。' :
      pending ? '未查到其他 SC 的同图号待下发编号。' : '未查到其他 SC 在同图号追溯页上占用的质量编号。';
  $('occupied-range').textContent = data.items.length ? '第 '+(offset+1)+'–'+(offset+data.items.length)+' 个，共 '+data.total+' 个编号' : '共 '+data.total+' 个编号';
  $('occupied-pages').hidden = !data.total && !offset;
  controls();
}
async function loadOccupied(offset=0,pendingOffset=0,refresh=false) {
  const part = selectedPart();
  if (writing || occupiedLoading || !validPart(part) || settings?.transferOccupied !== true) return;
  const revision = ++occupiedRevision;
  occupiedLoading = true;
  controls();
  $('occupied').hidden = false;
  $('occupied-feedback').textContent = '正在读取同图号的质量编号…';
  try {
    const data = await api('platform/transfer-occupied',{part,offset,pendingOffset});
    if (revision !== occupiedRevision) return;
    if (data?.part!==part || !['issued','not_issued','uncertain'].includes(data.ownCardStatus))
      throw new Error('未核实本件流转卡状态，请重新查询。');
    validateNumberPage(data,offset,false);
    validateNumberPage(data.pending,pendingOffset,true);
    $('occupied-context').textContent = part+'　·　中间表零件图号 '+display(data.drawing)+'　·　本件原质量编号 '+display(data.current);
    const held = data.ownCardStatus!=='not_issued';
    $('own-card').replaceChildren(held ? cardNotice(data) : node('span','本件未下发流转卡','badge'));
    showKfuCheck(data.kfuCheck);
    if ((held || kfuCheckUI.blocks(kfuCheck)) && view?.status==='preview') clearView();
    occupiedPage = data;
    $('number-groups').hidden = false;
    $('issued-group').textContent='已下发占用（'+data.total+'）';
    $('pending-group').textContent='待下发参考（'+data.pending.total+'）';
    showNumberGroup(refresh ? !data.total && !data.issues.length && data.pending.total>0 : pendingSelected);
  } catch (error) {
    if (revision === occupiedRevision) {
      if (error.kfuCheck) showKfuCheck(error.kfuCheck);
      $('occupied-feedback').textContent = error.message;
    }
  } finally {
    if (revision === occupiedRevision) {occupiedLoading=false;controls();}
  }
}
function changeNumberPage(next) {
  const page = selectedPage();
  const offset = next ? page.nextOffset : Math.max(0,page.offset-25);
  if (pendingSelected) return loadOccupied(occupiedPage.offset,offset);
  return loadOccupied(offset,occupiedPage.pending.offset);
}
function readAction(message,action) {
  const revision = ++requestRevision;
  loading = true;
  controls();
  tell(message);
  const current = () => revision === requestRevision;
  return action(current).catch(error=>{
    if (!current()) return;
    if (error.kfuCheck) showKfuCheck(error.kfuCheck);
    tell(error.message,true);
  })
    .finally(()=>{if (current()) {loading=false;controls();}});
}
function block(title) {
  const section = node('section',undefined,'transfer-block');
  section.append(node('h3',title));
  return section;
}
function table(labels,values) {
  const result = node('table');
  const head = result.createTHead().insertRow();
  for (const label of labels) {
    const th = node('th',label);
    th.scope='col';
    head.append(th);
  }
  const body = result.createTBody();
  for (const cells of values) {
    const row = body.insertRow();
    for (const cell of cells) row.insertCell().textContent = display(cell);
  }
  return result;
}
function evidence(title,records,empty) {
  const section = block(title);
  if (records.length) section.append(table(['其他零件编号','追溯页零组件图号','追溯页零件质量编号','流转卡定位'],
    records.map(item=>[item.part,item.drawing,item.quality,locator(item)])));
  else section.append(node('p',empty,'domain-note'));
  return section;
}
function showDetail(data,part,target,id) {
  if (!data || data.kind !== kind || data.part !== part || data.target !== target || (id && data.id !== id) ||
      !['preview','needs_review','partial','failed','running','complete','conflict'].includes(data.status) ||
      ![data.rows,data.evidence,data.targetEvidence,data.issues,data.permissionIssues].every(Array.isArray) ||
      data.rows.some(row=>!Object.hasOwn(systems,row.system))) throw new Error('返回的更正明细与本次办理内容不符，请重新读取。');
  view = data;
  showKfuCheck(data.kfuCheck);
  $('detail').hidden=false;
  const isPreview = ['preview','needs_review'].includes(view.status);
  if (isPreview && occupiedPage && (data.ownCardStatus!=='not_issued' || occupiedPage.ownCardStatus!==data.ownCardStatus))
    clearOccupied();
  $('detail-title').textContent=isPreview ? '转入订单改号预览' : '转入订单改号办理结果';
  $('detail-context').textContent=part+'　·　中间表零件图号 '+display(data.drawing)+'　·　目标质量编号 '+target;
  $('detail-state').textContent=states[view.status];
  $('detail-state').className='badge '+(data.status==='complete'?'good':data.status==='preview'?'':'warn');
  const changes = block('订单质量编号');
  const headers = ['系统','单据及定位','原质量编号','新质量编号'];
  if (!isPreview) headers.push('办理状态','回读质量编号');
  changes.append(table(headers,data.rows.map(row=>{
    const cells = [systems[row.system],row.id ? row.label+'　'+row.id : row.label,row.before,row.after];
    if (!isPreview) {
      const domain = data.domains?.find(d=>d.name===row.system);
      cells.push(states[domain?.status] || '待核对',Object.hasOwn(row,'readback') ? display(row.readback) : '待回读');
    }
    return cells;
  })));
  const content=$('detail-content');
  if (data.ownCardStatus==='issued' || data.ownCardStatus==='uncertain') {
    changes.prepend(cardNotice(data));
    if (!isPreview && data.domains?.some(domain=>domain.confirmedAt || domain.status==='complete'))
      changes.prepend(node('p','已有订单完成更正，请先核对两处回读值及本件流转卡。','domain-note issue'));
  }
  content.replaceChildren(changes);
  if (data.supersedes || data.supersededBy) {
    const link=block('关联更正单');
    link.append(node('p',data.supersededBy ? '本单已由更正单 '+data.supersededBy+' 接替。' :
      (isPreview ? '确认后将接替原更正单 ' : '本单接替原更正单 ')+data.supersedes+'，保留原单办理记录。'));
    content.append(link);
  }
  const issues = [...data.issues,...data.permissionIssues].filter(issue=>!data.ownCardIssues?.includes(issue));
  let message = data.message || '';
  for (const reason of data.ownCardIssues || []) message = message.replace(reason,'').trim();
  if (message || issues.length) {
    const problems=block('办理提示');
    if (message) problems.append(node('p',message));
    const list=node('ul');
    for (const item of issues) list.append(node('li',item));
    problems.append(list);
    content.append(problems);
  }
  content.append(evidence('原质量编号对应的已下发追溯页',data.evidence,'未列出可确认占用原质量编号的追溯页。'));
  if (data.targetEvidence.length) content.append(evidence('新质量编号已被占用',data.targetEvidence));
  const changed=data.observedConflict;
  if (changed) {
    const latest=block('最近一次冲突复核');
    latest.append(node('p','复核时间 '+new Date(changed.observedAt).toLocaleString('zh-CN',{hour12:false})+
      '　·　中间表零件图号 '+display(changed.drawing)));
    latest.append(table(['系统','记录定位','复核时的质量编号'],changed.rows.map(r=>[systems[r.system],r.id,r.value])));
    content.append(latest,evidence('复核时占用原号的追溯页',changed.evidence,'复核时未查到占用原号的追溯页。'),
      evidence('复核时占用新号的追溯页',changed.targetEvidence,'复核时未查到占用新号的追溯页。'));
  }
  $('stage').textContent=isPreview ? '办理本次更正' : data.ownCardStatus==='uncertain' ? '重新核对' : '重新核对并续办';
  clearTimeout(expiryTimer);
  if (view.status==='preview' && view.expiresAt) {
    expiryTimer=setTimeout(()=>{
      if (view!==data || writing) return;
      clearView();controls();tell('这次预览已过期，请重新预览。');
    },Math.max(0,Date.parse(view.expiresAt)-Date.now()));
  }
  controls();
}
function recordList(items,part) {
  if (!Array.isArray(items) || items.some(item=>item.kind!==kind || item.part!==part || !item.id))
    throw new Error('返回记录与当前零件不符。');
  const area=$('history');
  area.replaceChildren();
  if (!items.length) area.append(node('p',part+' 暂无转入改号记录。','empty'));
  for (const item of items) {
    const button=node('button',undefined,'history-item');
    button.type='button';
    button.append(node('strong',item.target+' · '+(states[item.status] || item.status)),
      node('p',item.part+'　'+new Date(item.updatedAt).toLocaleString('zh-CN',{hour12:false})),
      node('p','更正单 '+item.id));
    button.addEventListener('click',()=>{
      if (loading || item.part!==selectedPart()) return;
      clearView();
      $('target').value=item.target;
      void readAction('正在读取原单…',async current=>{
        const data=await api('platform/transfer-detail',{part,id:item.id});
        if (current()) {showDetail(data,part,item.target,item.id);tell();}
      });
    });
    area.append(button);
  }
}
function resetInputs(event) {
  requestRevision++;
  loading=false;
  clearView();
  tell();
  if (event.target===$('part')) {
    clearOccupied();
    showKfuCheck(null);
    $('target').value='';
    $('history').replaceChildren(node('p','查看本件记录可续办未完成的更正。','empty'));
  }
  controls();
}
$('part').addEventListener('input',resetInputs);
$('target').addEventListener('input',resetInputs);
$('load-occupied').addEventListener('click',()=>loadOccupied(0,0,true));
$('issued-group').addEventListener('click',()=>showNumberGroup(false));
$('pending-group').addEventListener('click',()=>showNumberGroup(true));
$('occupied-prev').addEventListener('click',()=>changeNumberPage(false));
$('occupied-next').addEventListener('click',()=>changeNumberPage(true));
$('transfer-form').addEventListener('submit',event=>{
  event.preventDefault();
  if ($('preview').disabled) return;
  const part=selectedPart(),target=$('target').value;
  clearView();
  void readAction('正在核对转入订单和已下发的追溯页…',async current=>{
    const data=await api('platform/transfer-preview',{part,target});
    if (current()) {showDetail(data,part,target);tell();}
  });
});
$('load-history').addEventListener('click',()=>{
  const part=selectedPart();
  void readAction('正在读取转入改号记录…',async current=>{
    const data=await api('platform/transfer-history',{part});
    if (current()) {recordList(data.operations,part);tell();}
  });
});
$('stage').addEventListener('click',()=>{
  if (loading || !canConfirm()) return;
  intent={part:view.part,id:view.id,target:view.target};
  $('intent').textContent='零件 '+view.part+'，图号 '+display(view.drawing)+'，目标质量编号 '+view.target+'。'+
    (view.supersedes && view.status==='preview' ? '将接替原更正单 '+view.supersedes+' 并保留原单记录。' : '')+
    (['partial','failed'].includes(view.status) ? '将复核本件流转卡、权限和两处现值，确认未下发且核对通过后写入未完成的订单。' : '');
  controls();
  $('transfer-dialog').showModal();
  $('cancel').focus();
});
$('cancel').addEventListener('click',()=>$('transfer-dialog').close());
$('transfer-dialog').addEventListener('close',()=>{intent=null;controls();});
$('confirm-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if (!intent || loading || !canConfirm() || view.id!==intent.id || view.part!==intent.part || view.target!==intent.target) return;
  const confirmed=intent;
  $('transfer-dialog').close();
  clearOccupied();
  writing=true;
  await readAction('正在按本单核对并更正两处订单…',async current=>{
    const {part,id,target}=confirmed;
    try {
      const data=await api('platform/transfer-execute',{part,id,target,confirmedTarget:target});
      if (current()) {showDetail(data,part,target,id);tell();}
    } catch (error) {
      clearView();
      try {
        const original=await api('platform/transfer-detail',{part,id});
        if (current()) showDetail(original,part,target,id);
      } catch { /* The history action can re-read durable progress after a network failure. */ }
      throw error;
    } finally {
      try {
        const data=await api('platform/transfer-history',{part});
        if (current()) recordList(data.operations,part);
      } catch { $('history').replaceChildren(node('p','请点击「查看本件记录」重新读取进度。','empty')); }
    }
  });
  writing=false;
  controls();
});
(async()=>{
  try {
    settings=await api('status');
    deskSession.configure(settings);
    if (settings.authRequired && !settings.authenticated) return;
    if (!settings.transferCorrection) throw new Error('当前工作台未开放转入订单改号。');
    const initial=location.hash.slice(1);
    if (validPart(initial)) $('part').value=initial;
    if (!settings.writeEnabled) tell('当前工作台可核对和预览转入订单。');
    controls();
  } catch (error) {tell(error.message,true);}
})();
