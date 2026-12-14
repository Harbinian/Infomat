const { validateMatrix, failure, exportSpreadsheet } = require('../mdm-platform/server/publicationSpreadsheet');
const { directoryPlan, DIRECTORY_SOURCE_HASH_VERSION } = require('../mdm-platform/server/publicationRepository');
const { readDirectorySnapshot, readPersonnelTransfers } = require('../mdm-platform/server/directoryRepository');
const { hash } = require('../mdm-platform/server/directoryContract');

const field = (key,label,required=false) => ({key,label,required});
const employee = field('employee_no','工号',true);
const reason = field('transfer_reason','调岗原因');
const transferFields = {
  transfer_apply:[employee,field('after_department_code','调入部门编码'),field('after_job_title','调岗后职务'),reason],
  transfer_history:[
    employee,field('effective_date','生效日期',true),
    field('before_department_name','调出部门'),field('before_department_code','调出部门编码'),field('before_job_title','调岗前职务'),
    field('after_department_name','调入部门'),field('after_department_code','调入部门编码'),field('after_job_title','调岗后职务'),
    {...reason,required:true}
  ]
};
const transferModes = new Set(Object.keys(transferFields));
const chinaDate = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const clean = value => String(value ?? '').trim();
const folded = value => clean(value).toLowerCase();

function transferColumns(mode, headers, selected) {
  const mapping = {};
  const mapped = new Set();
  const columns = transferFields[mode].map(({key,label,required}) => {
    const header = clean(selected?.[key]);
    if (!header && required) throw failure('请选择“'+label+'”对应的文件列');
    const index = header ? headers.indexOf(header) : -1;
    if (header) {
      if (index < 0 || mapped.has(header)) throw failure('请为“'+label+'”选择有效且独立的文件列');
      mapping[key] = header;
      mapped.add(header);
    }
    const max = key === 'transfer_reason' ? 2000 : key.endsWith('_name') ? 255 : 128;
    return {key,label,required,index,max};
  });
  if (mode === 'transfer_apply' && !mapping.after_department_code && !mapping.after_job_title) {
    throw failure('请选择调入部门编码或调岗后职务对应的文件列');
  }
  return {mapping,columns};
}

function historicalTransferDate(raw, latestDate, sourceRow) {
  const date=/^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/.exec(raw);
  const value=date && [date[1],date[3].padStart(2,'0'),date[4].padStart(2,'0')].join('-');
  const time=Date.parse(value+'T00:00:00Z');
  if (!date || Number(date[1])<1000 || !Number.isFinite(time) || new Date(time).toISOString().slice(0,10)!==value || value>latestDate) {
    throw failure('第'+sourceRow+'行的生效日期须为有效日期，且最晚为当天');
  }
  return value;
}

function normalizeTransferBatch(input) {
  const transfer_mode = input.transfer_mode;
  if (!transferModes.has(transfer_mode)) throw failure('请选择调岗导入用途');
  const matrix = validateMatrix(input.headers,input.rows,input.sourceRows);
  const title=clean(input.title), sourceFileName=clean(input.sourceFileName).split(/[\\/]/).pop();
  if (!title || title.length>255 || !sourceFileName || sourceFileName.length>255) throw failure('请填写有效的导入名称并选择文件');
  const {mapping,columns} = transferColumns(transfer_mode, matrix.headers, input.mapping);
  const latestDate=chinaDate.format(new Date());
  const records=matrix.rows.map((cells,index)=>{
    const source_row=matrix.sourceRows[index];
    const record={source_row};
    for (const {key,label,required,index:column,max} of columns) {
      const cell = column < 0 ? '' : clean(cells[column]);
      if (required && !cell) throw failure('第'+source_row+'行的'+label+'为空');
      if (cell.length>max) throw failure('第'+source_row+'行的'+label+'超过'+max+'个字符');
      record[key]=cell;
    }
    if (transfer_mode==='transfer_history') {
      record.effective_date = historicalTransferDate(record.effective_date, latestDate, source_row);
    }
    return record;
  });
  const content={schemaVersion:'mdm-publication-v1',kind:'roster',transfer_mode,title,sourceFileName,
    sheetName:clean(input.sheetName),...matrix,mapping,keyHeader:mapping.employee_no};
  return {content,records,contentHash:hash(content)};
}

const position = (department, title) => ({
  department_name:department?.name || null,
  department_code:department?.code || null,
  job_title:title || null
});
const positionLabel = value => [value.department_name,value.department_code].filter(Boolean).join(' · ');
const positionKey = value => [folded(value.department_code),value.department_name,value.job_title];
const transferKey = (personId,date,before,after) => hash([personId,date,positionKey(before),positionKey(after)]);
const eventIdentity = (person, row, reason, before, after, mode) => ({
  person_id:person.person_id, employee_no:person.employee_no, person_name:person.person_name,
  before,after,reason:row.transfer_reason || reason,mode,source_row:row.source_row
});
const change = (field,before,after) => ({field,before:before || '',after:after || ''});

async function existingTransferKeys(db,events) {
  const found=new Set();
  if (!events.length) return found;
  const personIds=[...new Set(events.map(event=>event.person_id))];
  const keys=new Set(events.map(event=>event.dedupe_key));
  let before;
  do {
    const page=await readPersonnelTransfers(db,{personIds,before,limit:250});
    for (const row of page.rows) {
      const key=transferKey(row.person_id,row.effective_date,row.before,row.after);
      if (keys.has(key)) found.add(key);
    }
    const [auditId,item]=page.next_cursor?.split(':') || [];
    before=auditId ? {auditId,item:Number(item)} : null;
  } while (before && found.size<keys.size);
  return found;
}

async function planTransferBatch(db, normalized, reason, lock) {
  const snapshot=await readDirectorySnapshot(db,{personnelDetails:true,lock});
  const people=new Map(snapshot.persons.map(person=>[folded(person.employee_no),person]));
  const departments=new Map(snapshot.departments.map(dept=>[dept.id,dept]));
  const byDepartmentCode=new Map(snapshot.departments.map(dept=>[folded(dept.code),dept]));
  const errors=[], records=[], preparedRows=[], events=[], seen=new Set();
  const historical=normalized.content.transfer_mode==='transfer_history';
  for (const row of normalized.records) {
    const person=people.get(folded(row.employee_no));
    const invalid=message=>errors.push({row:row.source_row,message});
    if (!person) { invalid('工号对应的员工不存在'); continue; }
    if (historical) {
      const before=position({name:row.before_department_name,code:row.before_department_code},row.before_job_title);
      const after=position({name:row.after_department_name,code:row.after_department_code},row.after_job_title);
      if (JSON.stringify(positionKey(before))===JSON.stringify(positionKey(after))) { invalid('调岗前后部门和职务均无变化'); continue; }
      const dedupe_key=transferKey(person.person_id,row.effective_date,before,after);
      if (seen.has(dedupe_key)) { invalid('同一调岗记录在文件内重复'); continue; }
      seen.add(dedupe_key);
      events.push({...eventIdentity(person,row,reason,before,after,'historical'),effective_date:row.effective_date,dedupe_key});
      continue;
    }
    if (seen.has(person.person_id)) { invalid('同一员工每批只能办理一次调岗'); continue; }
    seen.add(person.person_id);
    const original=departments.get(person.current_department_id);
    const destination=row.after_department_code ? byDepartmentCode.get(folded(row.after_department_code)) : original;
    if (!destination || destination.status!=='active') { invalid('调入部门不存在或未启用'); continue; }
    const jobTitle=row.after_job_title || person.job_title || '';
    if (original?.id===destination.id && jobTitle===(person.job_title || '')) { invalid('所属部门和职务均无变化'); continue; }
    records.push({employee_no:person.employee_no,person_name:person.person_name,department_code:destination.code,job_title:jobTitle});
    preparedRows.push(row.source_row);
    events.push(eventIdentity(person,row,reason,position(original,person.job_title),position(destination,jobTitle),'applied'));
  }
  if (historical) {
    const existing=await existingTransferKeys(db,events);
    const ready=events.filter(event=>{
      if (!existing.has(event.dedupe_key)) return true;
      errors.push({row:event.source_row,message:'同一调岗记录已登记'});
      return false;
    });
    const reviewChanges=ready.map(event=>({
      row:event.source_row,key:event.employee_no,action:'added',
      fields:[change('effective_date',null,event.effective_date),
        change('department_name',positionLabel(event.before),positionLabel(event.after)),
        change('job_title',event.before.job_title,event.after.job_title),change('transfer_reason',null,event.reason)]
    }));
    const personnelTransfers=ready.map(({dedupe_key,...event})=>event);
    return {errors,summary:{added:ready.length,updated:0,unchanged:0,removed:0},changes:[],reviewChanges,personnelTransfers,
      sourceHash:hash([events,ready]),sourceHashVersion:DIRECTORY_SOURCE_HASH_VERSION};
  }
  const roster={content:{kind:'roster',mapping:{job_title:'job_title'},sourceRows:preparedRows},records};
  const plan=await directoryPlan(db,roster,lock,{personnelDetails:true});
  for (const [index,review] of plan.reviewChanges.entries()) {
    const event=events[index];
    const department=review.fields.find(item=>item.field==='department_name');
    if (department) {
      department.before=positionLabel(event.before);
      department.after=positionLabel(event.after);
    }
    review.fields.push(change('transfer_reason',null,event.reason));
  }
  return {...plan,errors:[...errors,...plan.errors],personnelTransfers:events};
}

async function exportTransferWorkbook(records) {
  const registeredAt=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const headers=[...transferFields.transfer_history.map(item=>item.label),'姓名','登记方式','登记时间','登记人','来源文件','来源工作表','原文件行号'];
  const rows=records.map(row=>[
    row.employee_no,row.effective_date,
    row.before.department_name,row.before.department_code,row.before.job_title,
    row.after.department_name,row.after.department_code,row.after.job_title,row.reason,
    row.person_name,row.mode==='historical' ? '历史补录' : row.source_row ? '批量办理' : '单条办理',
    registeredAt.format(new Date(row.operated_at)),row.actor_name,row.source_file_name,row.source_sheet_name,row.source_row
  ]);
  return Buffer.from(await exportSpreadsheet({headers,rows},{textHeaders:['工号','调出部门编码','调入部门编码','生效日期']}));
}

module.exports={transferFields,transferModes,normalizeTransferBatch,planTransferBatch,exportTransferWorkbook};
