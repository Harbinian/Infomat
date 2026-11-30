const control = (parent, tag, text) => {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  parent.append(element);
  return element;
};
function submissionId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(n=>n.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

export function createGovernance(dialog) {
  const form = dialog.querySelector('form'), history = dialog.querySelector('[data-history]');
  const notice = dialog.querySelector('[role=status]'), save = form.querySelector('[type=submit]');
  const rebase = dialog.querySelector('[data-rebase]'), matrix = dialog.querySelector('[data-matrix]');
  const drafts = new Map(), names = ['reviewer','evidence','question','decision'];
  let current, ticket=0, saving=false;
  function capture() {
    if (!current || !current.ready) return;
    const values=Object.fromEntries(names.map(key=>[key,form.elements[key].value]));
    if (!Object.values(values).some(Boolean)) { drafts.delete(current.url); return; }
    const old=drafts.get(current.url);
    drafts.set(current.url,{...values,expectedVersion:old?.expectedVersion??current.version,
      submissionId:old && names.every(k=>old[k]===values[k]) ? old.submissionId : submissionId()});
  }
  function showHistory(rows) {
    history.replaceChildren();
    control(history,'h3','评审历史 · '+rows.length);
    for (const row of rows) {
      const item=control(history,'article');
      control(item,'strong','版本 '+row.version+' · '+row.reviewer);
      control(item,'small',new Date(row.savedAt).toLocaleString('zh-CN'));
      for (const [k,title] of [['evidence','依据'],['question','待核问题'],['decision','结论']]) {
        if (row[k]) control(item,'p',title+'　'+row[k]);
      }
    }
  }
  async function read() {
    const serial=++ticket, subject=current;
    try {
      const res=await fetch(subject.url), data=await res.json();
      if (serial!==ticket || current!==subject) return;
      if (!res.ok) throw Error(data.message||'无法读取评审历史。');
      subject.version=data.history[0]?.version||0;
      const draft=drafts.get(subject.url), conflict=draft && draft.expectedVersion!==subject.version;
      showHistory(data.history); subject.ready=true;
      matrix.hidden=!data.matrixField;
      if(data.matrixField)matrix.href='/matrix?field='+encodeURIComponent(data.matrixField);
      for(const k of names)form.elements[k].value=draft?.[k]||'';
      form.querySelector('fieldset').disabled=false; save.disabled=Boolean(conflict);
      rebase.hidden=!conflict; notice.textContent=conflict?'有更新的版本。请核对历史，再采用最新版本继续填写。':draft?'已恢复此对象未保存的填写。':'';
    } catch(e) { if(serial===ticket)notice.textContent=e.message; }
  }
  dialog.querySelector('[data-close]').onclick=()=>{if(!saving)dialog.close()};
  dialog.addEventListener('cancel',e=>{if(saving)e.preventDefault()});
  dialog.addEventListener('close',()=>{capture();ticket++;current=null});
  form.addEventListener('input',capture);
  window.addEventListener('beforeunload',e=>{if(drafts.size){e.preventDefault();e.returnValue=''}});
  rebase.onclick=()=>{
    const draft=drafts.get(current.url);
    if(draft){draft.expectedVersion=current.version; draft.submissionId=submissionId()}
    rebase.hidden=true;save.disabled=false;notice.textContent='已采用当前版本，本次填写保留。';
  };
  form.onsubmit=async e=>{
    e.preventDefault();if(saving || !current?.ready)return;
    capture();const draft=drafts.get(current.url);
    if(!draft)return;
    if(!(draft.evidence.trim()||draft.question.trim()||draft.decision.trim()) || (draft.decision.trim()&&!draft.evidence.trim())){
      notice.textContent='请填写依据、待核问题或结论。记录结论时须同时填写依据。';return;
    }
    saving=true;dialog.querySelector('[data-close]').disabled=true;form.querySelector('fieldset').disabled=true;save.disabled=true;
    try{
      const res=await fetch(current.url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(draft)});
      const result=await res.json();
      if(!res.ok){
        if(res.status===409){current.ready=false;await read();return}
        throw Error(result.message||'保存失败。');
      }
      drafts.delete(current.url);form.reset();current.ready=false;
      await read();if(current?.ready)notice.textContent='已保存版本 '+result.review.version+'。';
    }catch(error){notice.textContent=error.message+'　填写已保留，可重试。'}
    finally{saving=false;dialog.querySelector('[data-close]').disabled=false;if(current?.ready){form.querySelector('fieldset').disabled=false;save.disabled=!rebase.hidden}}
  };
  return (basis,kind,id,title)=>{
    if(dialog.open)return;
    const url='/api/architecture/reviews?'+new URLSearchParams({model:basis.key,digest:basis.digest,kind,id});
    current={url,ready:false,version:0};form.reset();history.replaceChildren();matrix.hidden=true;rebase.hidden=true;
    form.querySelector('fieldset').disabled=true;save.disabled=true;notice.textContent='读取评审历史…';
    dialog.querySelector('h2').textContent=title;dialog.showModal();read();
  };
}
