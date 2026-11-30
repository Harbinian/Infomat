const $ = id => document.getElementById(id);
const endpoint = '/api/directory/import';
const pageSize = 25;
const transferLabels = {
  transfer_apply:{title:'待办理调岗',template:'下载调岗办理模板',instruction:'核对并保存后生效。调入部门编码或调岗后职务留空的项目保留当前值。'},
  transfer_history:{title:'历史调岗补录',template:'下载历史补录模板',instruction:'填写原生效日期和调岗前后资料。保存后可在调岗记录查询。'}
};

function element(tag,text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent=text;
  return node;
}

function table(headers,rows,{file=false}={}) {
  const scroll=element('div');
  scroll.className='batch-table-scroll';
  scroll.tabIndex=0;
  const node=element('table');
  node.className=file ? 'changes batch-file-table':'changes';
  const head=node.createTHead().insertRow();
  for (const header of headers) head.append(element('th',header));
  const body=node.createTBody();
  for (const row of rows) {
    const line=body.insertRow();
    for (const value of row) line.append(element('td',value));
  }
  scroll.append(node);
  return scroll;
}

export function batchDifferences(changes, fieldLabel, displayValue) {
  const view=element('div');
  const rows=changes.filter(change => change.action!=='unchanged');
  const pages=Math.ceil(rows.length/pageSize);
  if (!pages) return element('p','没有字段变化。');
  const results=element('div');
  const controls=element('div');
  controls.className='batch-pages';
  const previous=element('button','上一页'), next=element('button','下一页'), counter=element('span');
  previous.type='button';
  next.type='button';
  let page=0;
  function render() {
    const shown=rows.slice(page*pageSize,(page+1)*pageSize).flatMap(change => {
      const keys=[String(change.row ?? ''),change.key,change.action==='added'?'新增':'更新'];
      if (!change.fields?.length) return [[...keys,'','空','空']];
      return change.fields.map(({field,before,after}) => [
        ...keys, fieldLabel(field),displayValue(field,before),displayValue(field,after)
      ]);
    });
    results.replaceChildren(table(['文件行','员工工号或组织编码','动作','字段','变更前','变更后'],shown));
    counter.textContent=`第 ${page+1} 页，共 ${pages} 页`;
    previous.disabled=page===0;
    next.disabled=page>=pages-1;
  }
  previous.addEventListener('click',() => { page--; render(); });
  next.addEventListener('click',() => { page++; render(); });
  controls.append(previous,counter,next);
  view.append(results,...(pages>1 ? [controls] : []));
  render();
  return view;
}

export function createBatchImport({ request, message, fieldLabel, displayValue, onSaved, onAudit }) {
  let selectedFile, parsed, mapping={}, review, pending, receipt, dirty=false, busy=false;
  const kind=() => $('batch-kind').value;
  const historical=() => kind()==='transfer_history';
  const sheet=() => $('batch-sheet').value || '';
  const fileInput=$('batch-file');
  const checkBox=$('batch-confirm');

  function updateActions() {
    $('batch-inputs').disabled=busy || Boolean(pending);
    $('batch-read').disabled=!selectedFile || busy;
    $('batch-save').disabled=busy || (!pending && (!review || review.errors.length>0 || !checkBox.checked));
    checkBox.disabled=busy || Boolean(pending);
    $('batch-save').textContent=pending ? '核对保存结果' : historical() ? '保存历史记录' : '保存整批并生效';
  }

  function clearReview() {
    review=null;
    checkBox.checked=false;
    $('batch-review').hidden=true;
    $('batch-save-status').hidden=true;
    $('batch-view-audit').hidden=true;
    updateActions();
  }

  function selectOptions(select, choices, text='', selected='') {
    const empty=element('option',text);
    empty.value='';
    select.replaceChildren(empty,...choices.map(value => {
      const option=element('option',value);
      option.value=value;
      return option;
    }));
    select.value=selected;
  }

  function renderParsed() {
    $('batch-sheet-field').hidden=!(parsed?.sheets.length>1);
    selectOptions($('batch-sheet'),parsed?.sheets || [],'请选择工作表',parsed?.sheetName || '');
    $('batch-mapping-section').hidden=!(parsed?.headers.length);
    if (!parsed?.headers.length) return;
    $('batch-mapping').replaceChildren(...parsed.fields.map(field => {
      const wrapper=element('div');
      wrapper.className='field';
      const label=element('label',field.label+(field.required?'（必填）':''));
      const select=element('select');
      label.htmlFor=`mapping-${field.key}`;
      select.id=label.htmlFor;
      select.required=field.required;
      selectOptions(select,parsed.headers,field.required?'请选择文件列':'不映射',mapping[field.key]);
      select.addEventListener('change',() => {
        mapping[field.key]=select.value;
        clearReview();
        dirty=true;
      });
      wrapper.append(label,select);
      return wrapper;
    }));
    const sample=element('details');
    sample.append(element('summary',`查看文件样例（共 ${parsed.rowCount} 行，显示前 ${parsed.sample.length} 行）`),table(parsed.headers,parsed.sample,{file:true}));
    $('batch-sample').replaceChildren(sample);
  }

  function form(extra={}) {
    const formData=new FormData();
    formData.append('file',selectedFile);
    for (const [key,value] of Object.entries({kind:kind(),title:$('batch-title').value,reason:$('batch-reason').value,
      sheetName:sheet(),mapping:JSON.stringify(mapping),...extra})) formData.append(key,value);
    return formData;
  }

  async function read() {
    if (!selectedFile || busy || pending) return;
    busy=true;
    clearReview();
    try {
      const body=await request(`${endpoint}/parse`,form());
      const sameTable=parsed?.sheetName===body.sheetName &&
        parsed.headers.length===body.headers.length && parsed.headers.every((header,index) => header===body.headers[index]);
      parsed=body;
      if (!sameTable) mapping=body.suggestedMapping;
      renderParsed();
      message(body.headers.length ? '文件已读取，请核对列对应关系。' : '请选择需要导入的工作表。');
    } catch (error) { message(error.message,true); }
    finally { busy=false; updateActions(); }
  }

  async function preview(event) {
    event.preventDefault();
    if (busy || pending || !parsed?.headers.length) return;
    busy=true;
    clearReview();
    try {
      review=await request(`${endpoint}/preview`,form());
      const {summary,errors,changes}=review;
      $('batch-summary').textContent=`新增 ${summary.added} 行 · 更新 ${summary.updated} 行 · 无变化 ${summary.unchanged} 行`;
      $('batch-errors').replaceChildren(...errors.map(item => element('li',`${item.row ? `第 ${item.row} 行　` : ''}${item.message}`)));
      $('batch-errors').hidden=!errors.length;
      $('batch-differences').replaceChildren(batchDifferences(changes,fieldLabel,displayValue));
      $('batch-review').hidden=false;
      $('batch-confirmation').hidden=Boolean(errors.length);
      $('batch-save').hidden=Boolean(errors.length);
      $('batch-review').scrollIntoView({block:'nearest'});
      message(errors.length ? '请处理核对结果中的问题，整批尚未保存。':'请核对逐行差异，确认后保存整批。',Boolean(errors.length));
    } catch (error) { message(error.message,true); }
    finally { busy=false; updateActions(); }
  }

  async function save() {
    if (busy || (!pending && (!review || review.errors.length || !checkBox.checked))) return;
    pending ||= form({confirmed:'true',checked:JSON.stringify(review.checked),checkToken:review.checkToken});
    busy=true;
    updateActions();
    try {
      const result=await request(`${endpoint}/commit`,pending);
      pending=null;
      receipt={id:result.id,kind:result.kind};
      dirty=false;
      selectedFile=null;
      fileInput.value='';
      parsed=null;
      mapping={};
      $('batch-reason').value='';
      clearReview();
      renderParsed();
      $('batch-view-audit').hidden=false;
      await onSaved();
      message(historical() ? `已保存 ${result.row_count} 条历史调岗记录。` : `整批已保存并生效，共 ${result.row_count} 行。`);
    } catch (error) {
      if (!pending) { message('整批已保存，请刷新查看最新记录。',true); return; }
      if (!error.status || error.status>=500) {
        const status=$('batch-save-status');
        status.textContent='整批保存结果暂未确认。文件、列对应关系及原因已保留，请使用原请求核对保存结果。';
        status.hidden=false;
        status.scrollIntoView({block:'nearest'});
      } else {
        pending=null;
        clearReview();
        message(`${error.message}。文件、列对应关系及原因已保留。`,true);
      }
    } finally { busy=false; updateActions(); }
  }

  function showKind() {
    const transfer=transferLabels[kind()];
    $('batch-title').value=transfer?.title || (kind()==='roster'?'员工目录导入':'组织目录导入');
    $('batch-template').href=`${endpoint}/template?kind=${kind()}`;
    $('batch-template').textContent=transfer?.template || '下载 Excel 模板';
    $('batch-reason-label').textContent=historical() ? '补录说明' : '变更原因';
    $('batch-transfer-instructions').textContent=transfer?.instruction || '';
    $('batch-transfer-instructions').hidden=!transfer;
  }
  $('batch-kind').addEventListener('change',() => {
    showKind();
    parsed=null; mapping={}; dirty=true;
    renderParsed(); clearReview();
  });
  $('batch-sheet').addEventListener('change',() => {
    $('batch-mapping-section').hidden=true;
    clearReview(); dirty=true;
    if (sheet()) read();
  });
  fileInput.addEventListener('change',() => {
    if (!fileInput.files[0]) return;
    selectedFile=fileInput.files[0];
    parsed=null; mapping={}; dirty=true;
    renderParsed(); clearReview();
  });
  for (const id of ['batch-reason','batch-title']) $(id).addEventListener('input',() => { dirty=true; clearReview(); });
  $('batch-read').addEventListener('click',read);
  $('batch-form').addEventListener('submit',preview);
  checkBox.addEventListener('change',updateActions);
  $('batch-save').addEventListener('click',save);
  $('batch-view-audit').addEventListener('click',() => onAudit(receipt).catch(error => message(error.message,true)));
  $('batch-template').target='_blank';
  $('batch-template').rel='noopener';
  return {
    hasDraft:() => dirty || Boolean(pending),
    canLeave() {
      if (busy || pending) { message('请先完成当前操作或核对整批保存结果。',true); return false; }
      return !dirty || confirm('批量导入尚未保存。确定放弃文件和列对应关系吗？');
    },
    reset(nextKind='roster') {
      $('batch-form').reset();
      $('batch-kind').value=nextKind;
      showKind();
      selectedFile=null; parsed=null; mapping={}; pending=null; receipt=null; dirty=false;
      renderParsed(); clearReview();
    }
  };
}
