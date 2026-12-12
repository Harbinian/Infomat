import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPartLookup, validatePart } from '../workflow.mjs';

async function connectReadOnly(env) {
  const { createLookupAdapters } = await import('../sqlserver.mjs');
  return createLookupAdapters(env);
}

function domainResult(domain) {
  const {name, unavailable=false, rows, preserved=[], findings=[], certificates=[]} = domain;
  return {
    name, unavailable,
    sourceKeys: [...new Set(rows.map(row=>row.sourceKey).filter(Boolean))],
    rows: rows.map(({fingerprint, ...row}) => row),
    preserved, findings, certificates,
    // On an unavailable connection the driver message can contain server details.
    issues: unavailable ? ['此系统读取失败，请核对只读连接、目标数据库和读取权限。'] : domain.issues,
  };
}

export async function runLookup(args, {connect=connectReadOnly, env=process.env}={}) {
  if (args.length!==1) return {code:2, result:{ok:false, issues:['用法：node scripts/lookup-part.mjs <完整SC零件编号>']}};
  const [part]=args;
  try { validatePart(part); }
  catch { return {code:2, result:{ok:false, issues:['请输入完整的 SC 零件编号。']}}; }

  let connection, report;
  try {
    connection=await connect(env);
    const lookup=createPartLookup(connection.adapters, {includeSalesReference:true});
    const snapshot=await lookup(part);
    const domains=snapshot.domains.map(domainResult);
    const issues=domains.flatMap(domain=>domain.issues.map(message=>({domain:domain.name,message})));
    const ok=!issues.length;
    report={code:ok?0:1, result:{ok, ...snapshot, sourceKey:ok?domains[0].sourceKeys[0]:null, domains, issues}};
  } catch {
    report={code:1, result:{ok:false, part, issues:['无法完成三域查询，请核对只读配置、目标实例和数据库。']}};
  } finally {
    if (connection) {
      try { await connection.close(); }
      catch { report={code:1, result:{ok:false, part, issues:['三域只读连接未能正常关闭。']}}; }
    }
  }
  return report;
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const {code,result}=await runLookup(process.argv.slice(2));
    console.log(JSON.stringify(result,null,2));
    process.exitCode=code;
  } catch {
    console.log(JSON.stringify({ok:false,issues:['只读查询未能正常结束。']},null,2));
    process.exitCode=1;
  }
}
