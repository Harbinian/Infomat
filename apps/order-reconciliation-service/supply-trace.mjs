// Append-only supplemental reviews. Original batches, checks and statistics are
// never updated. The separate database contains only completed recheck runs.
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,openSync,readSync,closeSync,readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {createHash} from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';
import {deflateSync,inflateSync} from 'node:zlib';

export const supplyClasses=['associated','source_missing','business_review'];
export const supplyColumns=['原盘点核查项','原盘点','补采复核','复核分类','核查原因','销售订单','生产订单','BOM行号','物料编码','仓库','批号','材料出库单','来源生产订单','完整追溯依据'];
const validId=v=>typeof v==='string'&&/^[\w-]{1,100}$/.test(v);
const invalid=()=>{throw new Error('SUPPLY_TRACE_INVALID');};
const decode=raw=>JSON.parse(inflateSync(raw).toString('utf8'));
const hash=value=>createHash('sha256').update(value).digest('hex');
const identity=row=>hash(JSON.stringify(['id','productionDetailId','productionOrder','salesOrder','bomLine','material','allocationIds','baselineIssueIds'].map(key=>row[key])));
export function* jsonLines(path){
 const fd=openSync(path,'r'),decoder=new StringDecoder('utf8'),buffer=Buffer.alloc(1024*1024);let rest='';
 try{let size;while((size=readSync(fd,buffer,0,buffer.length,null))){rest+=decoder.write(buffer.subarray(0,size));let index;while((index=rest.indexOf('\n'))!==-1){const line=rest.slice(0,index);rest=rest.slice(index+1);if(line.trim())yield JSON.parse(line);}}rest+=decoder.end();if(rest.trim())yield JSON.parse(rest);}finally{closeSync(fd);}
}
export function fileHash(path){const fd=openSync(path,'r'),buffer=Buffer.alloc(1024*1024),digest=createHash('sha256');try{let size;while((size=readSync(fd,buffer,0,buffer.length,null)))digest.update(buffer.subarray(0,size));return digest.digest('hex');}finally{closeSync(fd);}}
export function supplyFilters(params){
 const allowed=['batch','run','classification','reason','salesOrder','productionOrder','material','page','pageSize'];
 for(const key of params.keys())if(!allowed.includes(key)||params.getAll(key).length!==1)throw new Error('INVALID_QUERY');
 const batch=params.get('batch'),run=params.get('run')||'';
 if(!validId(batch)||(run&&!validId(run)))throw new Error('INVALID_QUERY');
 const classification=params.get('classification')||'all',reason=params.get('reason')||'all';
 if(classification!=='all'&&!supplyClasses.includes(classification))throw new Error('INVALID_QUERY');
 if(!/^[a-z_]{1,100}$/.test(reason))throw new Error('INVALID_QUERY');
 const result={batch,run,classification,reason};
 for(const key of ['salesOrder','productionOrder','material']){result[key]=params.get(key)||'';if(result[key].length>128)throw new Error('INVALID_QUERY');}
 result.page=Number(params.get('page')||1);result.pageSize=Number(params.get('pageSize')||50);
 if(!Number.isSafeInteger(result.page)||result.page<1||result.page>1000000||![20,50,100].includes(result.pageSize))throw new Error('INVALID_PAGE');
 return result;
}
function viewRow(row){
 const groups=row.evidence.stockGroups,values=key=>[...new Set(groups.flatMap(group=>group[key]||[]))];
 const sources=groups.flatMap(group=>group.source?[group.source]:[]);
 const view={...row,warehouses:[...new Set(groups.map(g=>g.warehouse).filter(Boolean))],batches:[...new Set(groups.map(g=>g.batch).filter(Boolean))],
  issueCodes:values('issueCodes'),sourceOrders:[...new Set(sources.map(s=>s.productionOrder))]};
 delete view.evidence;delete view.originalFact;return view;
}
export class SupplyTraceStore{
 constructor(path){
  mkdirSync(dirname(path),{recursive:true});this.db=new DatabaseSync(path,{timeout:5000,defensive:true});
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
   CREATE TABLE IF NOT EXISTS reviews(run_id TEXT PRIMARY KEY,batch_id TEXT NOT NULL,created_at TEXT NOT NULL,payload TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS reviews_batch ON reviews(batch_id,created_at DESC);
   CREATE TABLE IF NOT EXISTS rows(run_id TEXT NOT NULL REFERENCES reviews(run_id),id TEXT NOT NULL,classification TEXT NOT NULL,sales_order TEXT NOT NULL,production_order TEXT NOT NULL,material TEXT NOT NULL,payload BLOB NOT NULL,PRIMARY KEY(run_id,id));
   CREATE INDEX IF NOT EXISTS rows_filter ON rows(run_id,classification,production_order,id);
   CREATE TABLE IF NOT EXISTS reasons(run_id TEXT NOT NULL,id TEXT NOT NULL,reason TEXT NOT NULL,PRIMARY KEY(run_id,id,reason),FOREIGN KEY(run_id,id) REFERENCES rows(run_id,id));
   CREATE INDEX IF NOT EXISTS reasons_filter ON reasons(run_id,reason,id); PRAGMA user_version=1;`);
 }
 close(){this.db.close();}
 publish(folder){
  const report=JSON.parse(readFileSync(join(folder,'review.json'),'utf8'));
  const policy=JSON.parse(readFileSync(join(folder,'policy.json'),'utf8'));
  if(report.version!==1||report.status!=='available'||!validId(report.runId)||!validId(report.batchId)||report.cohort?.batchId!==report.batchId||report.rows?.file!=='rows.ndjson'||!Number.isSafeInteger(report.summary?.total)||report.summary.total!==report.cohort.count||report.rows.count!==report.cohort.count)invalid();
  if(fileHash(join(folder,'rows.ndjson'))!==report.rows.sha256||fileHash(join(folder,'cohort.ndjson'))!==report.cohort.sha256||fileHash(join(folder,'policy.json'))!==report.policySha256)invalid();
  if(!Array.isArray(report.sourceManifest)||report.sourceManifest.length!==5||new Set(report.sourceManifest.map(s=>s.dataset)).size!==5)invalid();
  if(policy.batchId!==report.batchId||policy.runId!==report.runId||policy.cohortSha256!==report.cohort.sha256)invalid();
  for(const source of report.sourceManifest){if(!['u8-production-links','u8-allocations','u8-product-receipts','u8-material-issues','u8-parts'].includes(source.dataset)||source.status!=='succeeded'||source.querySha256!==policy.queryHashes?.[source.dataset]||fileHash(join(folder,source.dataset+'.ndjson'))!==source.sha256)invalid();}
  const ids=new Map();for(const row of jsonLines(join(folder,'cohort.ndjson'))){if(ids.has(row.id))invalid();ids.set(row.id,identity(row));}
  if(ids.size!==report.summary.total)invalid();
  this.db.exec('BEGIN IMMEDIATE');
  try{
   if(this.db.prepare('SELECT 1 FROM reviews WHERE run_id=?').get(report.runId))throw new Error('SUPPLY_TRACE_ALREADY_SAVED');
   this.db.prepare('INSERT INTO reviews VALUES(?,?,?,?)').run(report.runId,report.batchId,report.createdAt,JSON.stringify(report));
   const insert=this.db.prepare('INSERT INTO rows VALUES(?,?,?,?,?,?,?)'),reasonInsert=this.db.prepare('INSERT INTO reasons VALUES(?,?,?)');
   const counts=Object.fromEntries(supplyClasses.map(k=>[k,0])),reasons={};let count=0;
   for(const row of jsonLines(join(folder,'rows.ndjson'))){
    if(ids.get(row.id)!==identity(row)||!ids.delete(row.id)||!supplyClasses.includes(row.classification)||row.classificationLabel!==report.labels?.[row.classification]||!/^\d+$/.test(row.productionDetailId)||typeof row.productionOrder!=='string'||typeof row.salesOrder!=='string'||typeof row.material!=='string'||!Array.isArray(row.reasonCodes)||!row.reasonCodes.length||new Set(row.reasonCodes).size!==row.reasonCodes.length||!Array.isArray(row.evidence?.stockGroups)||!row.evidence.stockGroups.length)invalid();
    counts[row.classification]++;count++;
    insert.run(report.runId,row.id,row.classification,row.salesOrder,row.productionOrder,row.material,deflateSync(Buffer.from(JSON.stringify(row)),{level:6}));
    for(const reason of row.reasonCodes){if(!Object.hasOwn(report.reasonLabels,reason))invalid();reasons[reason]=(reasons[reason]||0)+1;reasonInsert.run(report.runId,row.id,reason);}
   }
   if(ids.size||count!==report.summary.total||supplyClasses.some(key=>counts[key]!==report.summary[key]))invalid();
   if(JSON.stringify(Object.entries(reasons).sort())!==JSON.stringify(Object.entries(report.reasons).sort()))invalid();
   this.db.exec('COMMIT');return report;
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 review(batch,run=''){
  if(!validId(batch)||(run&&!validId(run)))throw new Error('INVALID_QUERY');
  const row=run?this.db.prepare('SELECT payload FROM reviews WHERE batch_id=? AND run_id=?').get(batch,run):this.db.prepare('SELECT payload FROM reviews WHERE batch_id=? ORDER BY created_at DESC,run_id DESC LIMIT 1').get(batch);
  if(!row)return {version:1,batchId:batch,status:'not-collected',message:'该盘点尚无已保存的上下级供料补采复核；原加工流转结果保持原样。'};
  return JSON.parse(row.payload);
 }
 where(f){
  const report=this.review(f.batch,f.run);if(report.status!=='available')throw new Error('SUPPLY_TRACE_NOT_COLLECTED');
  if(f.reason!=='all'&&!Object.hasOwn(report.reasonLabels,f.reason))throw new Error('INVALID_QUERY');
  const conditions=['r.run_id=?'],params=[report.runId];
  if(f.classification!=='all'){conditions.push('r.classification=?');params.push(f.classification);}
  for(const [key,column] of [['salesOrder','sales_order'],['productionOrder','production_order'],['material','material']])if(f[key]){conditions.push(`instr(r.${column},?)>0`);params.push(f[key]);}
  if(f.reason!=='all'){conditions.push('EXISTS (SELECT 1 FROM reasons q WHERE q.run_id=r.run_id AND q.id=r.id AND q.reason=?)');params.push(f.reason);}
  return {report,sql:' WHERE '+conditions.join(' AND '),params};
 }
 rows(f){const {report,sql,params}=this.where(f);return {batchId:f.batch,runId:report.runId,page:f.page,pageSize:f.pageSize,total:this.db.prepare('SELECT count(*) n FROM rows r'+sql).get(...params).n,rows:this.db.prepare('SELECT r.payload FROM rows r'+sql+' ORDER BY r.production_order,r.id LIMIT ? OFFSET ?').all(...params,f.pageSize,(f.page-1)*f.pageSize).map(r=>viewRow(decode(r.payload)))};}
 detail(batch,run,id){const report=this.review(batch,run);if(report.status!=='available')throw new Error('SUPPLY_TRACE_NOT_COLLECTED');const row=this.db.prepare('SELECT payload FROM rows WHERE run_id=? AND id=?').get(report.runId,id);return row?decode(row.payload):null;}
 *export(f){const {report,sql,params}=this.where(f);for(const record of this.db.prepare('SELECT r.payload FROM rows r'+sql+' ORDER BY r.production_order,r.id').iterate(...params)){const row=decode(record.payload),view=viewRow(row);yield [row.id,f.batch,report.runId,row.classificationLabel,row.reasonLabels.join('；'),row.salesOrder,row.productionOrder,row.bomLine,row.material,view.warehouses.join('；'),view.batches.join('；'),view.issueCodes.join('；'),view.sourceOrders.join('；'),JSON.stringify(row.evidence)];}}
}
