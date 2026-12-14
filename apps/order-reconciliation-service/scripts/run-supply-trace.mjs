// Maintenance entry: SELECT-only source reads, immutable baseline cohort export,
// local analysis, and atomic publication into the separate supplemental store.
// Usage: node scripts/run-supply-trace.mjs ROOT BATCH --baseline-root ROOT
//        [--expected-count N] [--publish-folder FOLDER] [--run-id ID]
import {spawn} from 'node:child_process';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve,join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {readNodeDataset} from '../source-node.mjs';
import {createOrderGateway} from '../source-gateway.mjs';
import {SupplyTraceStore,fileHash} from '../supply-trace.mjs';
const app=fileURLToPath(new URL('../',import.meta.url)),args=process.argv.slice(2),root=resolve(args.shift()||''),batch=args.shift();
if(!/^[\w-]{1,100}$/.test(batch||''))throw new Error('INVALID_BATCH');
const options={};while(args.length){const key=args.shift();if(!['--baseline-root','--expected-count','--publish-folder','--run-id'].includes(key)||Object.hasOwn(options,key)||!args.length)throw new Error('INVALID_ARGUMENT');options[key]=args.shift();}
const sources=['u8-production-links','u8-parts','u8-allocations','u8-product-receipts','u8-material-issues'];
const hash=v=>createHash('sha256').update(v).digest('hex');
const python=process.platform==='win32'?'python':'python3';
async function runPython(values){
 return await new Promise((resolvePromise,reject)=>{const child=spawn(python,['-X','utf8',join(app,'scripts/supply-trace.py'),...values],{windowsHide:true,stdio:['ignore','pipe','pipe']});let out='',error='';child.stdout.on('data',b=>{out+=b.toString('utf8');});child.stderr.on('data',b=>{error=(error+b.toString('utf8')).slice(-2000);});child.on('error',reject);child.on('exit',code=>code===0?resolvePromise(JSON.parse(out)):reject(new Error('SUPPLY_ANALYSIS_FAILED:'+error)));});
}
async function verifyBaseline(folder,baselineRoot){
 await mkdir(join(root,'supply-trace-verifications'),{recursive:true});
 const path=join(root,'supply-trace-verifications',randomUUID()+'.ndjson');
 const cohort=await runPython(['--export-cohort','--database',join(baselineRoot,'results.sqlite'),'--batch',batch,'--output',path]);
 const report=JSON.parse(await readFile(join(folder,'review.json'),'utf8'));
 if(report.batchId!==batch||cohort.count!==report.cohort.count||cohort.sha256!==report.cohort.sha256)throw new Error('BASELINE_COHORT_CHANGED');
}
if(options['--publish-folder']){
 const folder=resolve(options['--publish-folder']);await verifyBaseline(folder,resolve(options['--baseline-root']||root));
 const store=new SupplyTraceStore(join(root,'supply-trace.sqlite'));
 try{const report=store.publish(folder);console.log(JSON.stringify({published:true,runId:report.runId,batchId:batch,summary:report.summary}));}finally{store.close();}
}else{
 const runId=options['--run-id']||new Date().toISOString().replace(/[-:.]/g,'')+'-'+randomUUID().slice(0,8);
 if(!/^[\w-]{1,100}$/.test(runId))throw new Error('INVALID_RUN');
 await mkdir(join(root,'supply-trace-runs'),{recursive:true});
 const folder=join(root,'supply-trace-runs',runId);await mkdir(folder,{recursive:false});
 try{
  const cohort=await runPython(['--export-cohort','--database',join(resolve(options['--baseline-root']||root),'results.sqlite'),'--batch',batch,'--output',join(folder,'cohort.ndjson')]);
  if(!cohort.count||(options['--expected-count']&&cohort.count!==Number(options['--expected-count'])))throw new Error('COHORT_COUNT_MISMATCH');
  const queryHashes={};for(const key of sources)queryHashes[key]=hash(await readFile(join(app,'sql',key+'.sql')));
  const policy={version:1,runId,batchId:batch,cohortSha256:cohort.sha256,createdAt:new Date().toISOString(),queryHashes,
   engineSha256:fileHash(join(app,'scripts/supply-trace.py')),scope:'original-upstream-supply-pending-cohort',publication:'append-only-separate-review',
   association:'exact-stock-key-and-unique-audited-production-receipt-or-corroborated-explicit-reference',
   exclusions:'no-same-material-only-matching; no-assumed-physical-consumption; no-historical-rewrite'};
  await writeFile(join(folder,'policy.json'),JSON.stringify(policy,null,2),{flag:'wx'});
  if(process.env.ORDER_DB_DRIVER&&!['node','powershell','gateway','embedded'].includes(process.env.ORDER_DB_DRIVER))throw new Error('SOURCE_DRIVER_INVALID');
  const read=['gateway','embedded'].includes(process.env.ORDER_DB_DRIVER)?createOrderGateway(process.env).snapshot:readNodeDataset;
  for(let offset=0;offset<sources.length;offset+=2){
   const results=await Promise.allSettled(sources.slice(offset,offset+2).map(key=>read({key,source:'u8',batch,queryFile:join(app,'sql',key+'.sql'),outputFile:join(folder,key+'.ndjson'),expectedHash:queryHashes[key],retainRows:false})));
   for(const result of results)if(result.status==='rejected')throw result.reason;
   console.log(JSON.stringify({phase:'read',datasets:sources.slice(offset,offset+2),counts:results.map(r=>r.value.audit.count)}));
  }
  const summary=await runPython([folder]);
  const store=new SupplyTraceStore(join(root,'supply-trace.sqlite'));
  try{store.publish(folder);}finally{store.close();}
  console.log(JSON.stringify({published:true,runId,batchId:batch,summary}));
 }catch(error){await writeFile(join(folder,'failure.json'),JSON.stringify({status:'failed',code:error.message,at:new Date().toISOString()})).catch(()=>{});throw error;}
}
