import {openDialog} from './ui.js';
import {archiveVersions} from './archive-versions.js';
import {activeBatchVersion} from './batch-versions.js';

const versionLabel = v => `${v.name} · ${v.version} · ${v.file}`;
function addVersionSearch(list,versions) {
  const bar=document.createElement('div');
  bar.className='archive-version-search';
  bar.innerHTML=`<label for="archive-version-query">搜索流程版本</label>
    <input id="archive-version-query" type="search" placeholder="输入流程名称、文件名或版本" aria-controls="dialog-field-materials">
    <div class="button-row">
      <button type="button" class="button subtle" data-mode="clear">清除搜索</button>
      <button type="button" class="button subtle" data-mode="selected" aria-controls="dialog-field-materials" aria-pressed="false">只看已选</button>
      <button type="button" class="button subtle" data-mode="others" aria-controls="dialog-field-materials" aria-pressed="false">显示非当前版本</button>
    </div>
    <span class="subtle-text" role="status"></span>`;
  list.before(bar);
  const input=bar.querySelector('input'), status=bar.querySelector('[role="status"]');
  const clear=bar.querySelector('[data-mode="clear"]'), selectedButton=bar.querySelector('[data-mode="selected"]');
  const othersButton=bar.querySelector('[data-mode="others"]');
  const choices=[...list.querySelectorAll('.check-item')].map((row,i)=>({
    row, checkbox:row.querySelector('input'), text:row.textContent.toLowerCase(), current:versions[i].current
  }));
  let onlySelected=false, showOthers=false, previousQuery='';
  function filter(){
    const words=input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let shown=0, selected=0, hiddenSelected=0, available=0;
    for(const {row,checkbox,text,current} of choices){
      if(current||showOthers)available++;
      row.hidden=onlySelected ? !checkbox.checked : (!current&&!showOthers)||!words.every(word=>text.includes(word));
      if(!row.hidden)shown++;
      if(checkbox.checked){
        selected++;
        if(row.hidden)hiddenSelected++;
      }
    }
    clear.disabled=onlySelected||!input.value;
    if(onlySelected){
      status.textContent=selected?`已选 ${selected} 个版本，可取消勾选。`:'尚未勾选流程版本。再次点击「只看已选」可返回清单。';
    }else{
      const matches=words.length && !shown?'没有匹配的版本':`显示 ${shown} / ${available} 个版本`;
      status.textContent=`${showOthers?'全部版本':'当前评审版'} · ${matches} · 已选 ${selected} 个${hiddenSelected?`（其中 ${hiddenSelected} 个在筛选范围外）`:''}`;
    }
  }
  function markMode(button,on){
    button.setAttribute('aria-pressed',String(on));
    button.classList.toggle('primary',on);
    button.classList.toggle('subtle',!on);
  }
  selectedButton.addEventListener('click',()=>{
    onlySelected=!onlySelected;
    if(onlySelected)previousQuery=input.value;
    input.value=onlySelected?'':previousQuery;
    input.disabled=onlySelected;
    othersButton.disabled=onlySelected;
    markMode(selectedButton,onlySelected);
    filter();
    list.scrollTop=0;
  });
  othersButton.addEventListener('click',()=>{
    showOthers=!showOthers;
    markMode(othersButton,showOthers);
    filter();
    list.scrollTop=0;
  });
  input.addEventListener('input',event=>{
    // The filter is view state. Only changes to the archive fields belong in a retained draft.
    event.stopPropagation();
    filter();
    list.scrollTop=0;
  });
  input.addEventListener('keydown',event=>{
    if(event.key==='Enter'&&!event.isComposing)event.preventDefault();
  });
  clear.addEventListener('click',()=>{
    input.value='';
    filter();
    list.scrollTop=0;
    input.focus();
  });
  list.addEventListener('change',event=>{
    const visible=onlySelected?[...list.querySelectorAll('.check-item:not([hidden]) input')]:[];
    const index=visible.indexOf(event.target);
    filter();
    if(index>=0 && !event.target.checked){
      (visible[index+1]||visible[index-1]||selectedButton).focus();
    }
  });
  filter();
}
function display(c,title,details) {
  openDialog({key:'archive-receipt',userId:c.user.id,title,transient:true,
    fields:[{name:'details',label:'核对明细',type:'textarea',rows:12,readOnly:true,full:true}],
    values:{details},submit:'关闭',onSubmit:async()=>{}});
}
function showReceipt(c,r) {
  const title = r.status==='already-recorded'?'已核对原固化记录':'隔离成果库回执';
  const lines=[r.batchId,'记录人　'+c.userName(r.actorId),'',...r.versions.map(v=>versionLabel(v)+'\nSHA-256　'+v.sha256),
    '', '全部意见及现场补充',r.opinions,'','本轮逐人表决记录',r.ballots];
  display(c,title,lines.join('\n'));
}

export function openPmoArchive(c,lookup=false) {
  if (!c.role('pmo')) return;
  const enabled=c.archiveEnabled;
  const batches=new Map(c.state.batches.map(batch=>[batch.id,batch]));
  const versions=archiveVersions(c.state).map(v=>({...v,current:activeBatchVersion(batches.get(v.batchId),v.base)===v.id}));
  const choices=versions.map(v=>({value:v.id,label:versionLabel(v)+' · '+v.sha256.slice(0,12)+(v.current?'':' · 非当前评审版')}));
  const batchName={name:'batchName',label:'固化批次名称',required:true,max:190,full:true};
  let receipt, selection;
  if (lookup && enabled) {
    openDialog({key:'archive-lookup',userId:c.user.id,title:'查阅固化回执',fields:[batchName],submit:'查询演练库',
      onSubmit:async data=>{receipt=await c.archiveRequest('?batch='+encodeURIComponent(data.batchName.trim()));},
      onSaved:()=>showReceipt(c,receipt)});
    return;
  }
  const materials={name:'materials',type:'checks',label:'会上表决的流程版本',choices,full:true,
    help:'按名称、文件和版本核对。同一流程选一个版本。若通过的是共享走查修订稿，先在版本管理中提交对应 JSON。'};
  const fields=enabled?[batchName,materials,
    {name:'opinions',type:'textarea',label:'全部意见、现场补充及讨论结果',help:'填写正文或可定位的档案位置。填写位置时，外部文件由 PMO 另存。',required:true,rows:2,full:true},
    {name:'ballots',type:'textarea',label:'本轮逐人表决记录',help:'填写姓名、轮次、表决版本和实际表态，或填写该记录的档案位置。',required:true,rows:2,full:true},
    {name:'confirmation',type:'checks',label:'表决结论',choices:[{value:'unanimous',label:'我已核对本轮逐人表决记录，全体表决人对所选版本明确赞成。'}],full:true}
  ]:[materials];
  openDialog({key:enabled?'archive-write':'archive-preview',userId:c.user.id,title:'固化通过流程',
    description:enabled?'当前为隔离演练。确认后将所选 JSON 原件、意见和表决依据写入演练成果库。':
      '当前 3090 尚未开启成果库写入。可在这里核对材料版本。',
    fields,submit:enabled?'确认固化到演练库':'核对所选版本',onSubmit:async data=>{
      selection=versions.filter(v=>data.materials.includes(v.id));
      if (!selection.length) throw Error('请选择会上表决的流程版本。');
      if (new Set(selection.map(v=>v.base)).size!==selection.length) throw Error('同一流程请只选一个版本。');
      if (!enabled) return;
      if (!data.confirmation.includes('unanimous')) throw Error('请先核对全体表决人的实际表态。');
      receipt=await c.archiveRequest('',{batchName:data.batchName,opinions:data.opinions,ballots:data.ballots,unanimous:true,
        materials:selection.map(({id,sha256})=>({id,sha256}))});
    },onSaved:()=>enabled?showReceipt(c,receipt):display(c,'版本核对 · 尚未固化',selection.map(v=>versionLabel(v)+'\nSHA-256　'+v.sha256).join('\n\n'))});
  addVersionSearch(document.getElementById('dialog-field-materials'),versions);
}
