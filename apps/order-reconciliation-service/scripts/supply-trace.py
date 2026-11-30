"""Recheck an immutable upstream cohort using separately audited current sources.

The export command reads results.sqlite in read-only mode. The analysis command
only reads frozen files and writes a new, append-only review directory. It never
writes U8/MES data or infers physical consumption from a unique record match.
"""
import argparse
from collections import Counter, defaultdict
from datetime import date, datetime, timezone
from fractions import Fraction
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import zlib

SOURCES = ['u8-production-links','u8-allocations','u8-product-receipts','u8-material-issues','u8-parts']
LABELS = {'associated':'可建立记录关联','source_missing':'源记录或必要字段缺失','business_review':'仍需业务确认'}
REASONS = {
 'linked':'有效出库与来源生产入库可建立唯一记录关联',
 'allocation_missing':'原用料引用未在补采源中找到',
 'issue_missing':'未在补采范围找到对应材料出库',
 'warehouse_missing':'材料出库仓库字段为空',
 'batch_missing':'启用批次管理的材料出库批号为空',
 'referenced_production_missing':'出库明确引用的来源生产明细未找到',
 'identity_conflict':'生产、用料或单据引用存在冲突',
 'unreviewed_issue':'出库存在审核依据不足，不能建立有效来源链',
 'no_positive_net':'出库红字抵扣后没有正净量',
 'zero_net_group':'本库存键出库正红字抵销，不形成正净领用来源要求',
 'non_batch_source':'未启用批次管理，需确认其他来源追溯方式',
 'batch_policy_unknown':'材料批次管理属性缺失或不一致',
 'no_product_source':'本次产品入库范围未定位来源，需确认外购、库存或跨期方式',
 'ambiguous_source':'同一库存键对应多个来源生产明细',
 'receipt_incomplete':'候选入库审核、数量、方向或生产引用依据不足',
 'date_scope_unknown':'入库日期缺失或晚于出库，适用关系需确认',
 'source_reference_conflict':'出库来源引用与库存键候选不一致',
 'consumer_as_source':'来源候选指向领用明细自身，不能作为上游供料',
}
EMPTY = (None, '')
FALSE = {'0','False','false'}
TRUE = {'1','True','true'}
def num(v):
    return Fraction(v) if isinstance(v,str) and re.fullmatch(r'[+-]?\d+(?:\.\d+)?',v) else None
def ident(v):
    return str(int(str(v))) if v is not None and re.fullmatch(r'\d+',str(v)) else None
def blank(v):
    return v is None or not str(v).strip()
def norm(v):
    return '' if v is None else str(v)
def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream,'sha256').hexdigest()
def load(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))
def stock_key(row, receipt=False):
    return tuple([norm(row.get('cWhCode' if receipt else 'WarehouseCode')),norm(row.get('cInvCode')),
                  norm(row.get('cBatch' if receipt else 'BatchNo')),norm(row.get('CustomerCode'))]
                 +[norm(row.get('cFree'+str(i))) for i in range(1,11)])
def day(v):
    try:
        return date.fromisoformat(v[:10]) if isinstance(v,str) else None
    except ValueError:
        return None

def export_cohort(database,batch,output):
    db=sqlite3.connect(Path(database).resolve().as_uri()+'?mode=ro',uri=True)
    row=db.execute("SELECT status FROM batches WHERE id=?",(batch,)).fetchone()
    if not row or row[0]!='succeeded':
        raise ValueError('BASELINE_NOT_SUCCEEDED')
    review_row=db.execute('SELECT payload FROM processing_reviews WHERE batch_id=?',(batch,)).fetchone()
    if not review_row:raise ValueError('BASELINE_PROCESSING_NOT_COLLECTED')
    baseline_review=json.loads(review_row[0])
    starts=[r['startedAt'] for r in baseline_review['sourceManifest'] if r.get('startedAt')]
    finishes=[r['finishedAt'] for r in baseline_review['sourceManifest'] if r.get('finishedAt')]
    target=Path(output)
    count=0
    with target.open('x',encoding='utf-8',newline='\n') as stream:
        for (payload,) in db.execute("SELECT payload FROM processing_checks WHERE batch_id=? AND category='upstream_supply_pending' AND classification='pending_evidence' ORDER BY id",(batch,)):
            item=json.loads(zlib.decompress(payload) if isinstance(payload,bytes) else payload)
            refs=item['evidence']['sourceReferences']
            slim={'id':item['id'],'productionDetailId':item['productionDetailId'],'productionOrder':item['productionOrder'],
                  'salesOrder':item['salesOrder'],'bomLine':item['bomLine'],'material':item['values']['物料编码'],
                  'allocationIds':[key for ref in refs if ref['dataset']=='u8-allocations' for key in ref['keys']],
                  'baselineIssueIds':[key for ref in refs if ref['dataset']=='u8-material-issues' for key in ref['keys']],
                  'originalFact':item['values'].get('记录事实'),'originalCategory':item['category']}
            stream.write(json.dumps(slim,ensure_ascii=False,separators=(',',':'))+'\n')
            count+=1
    db.close()
    manifest={'batchId':batch,'category':'upstream_supply_pending','classification':'pending_evidence','count':count,
              'sha256':sha(target),'file':target.name,'exportedAt':datetime.now(timezone.utc).isoformat(),
              'baselineReadStartedAt':min(starts) if starts else None,'baselineReadFinishedAt':max(finishes) if finishes else None,
              'baselineRowsSha256':baseline_review['rows']['sha256']}
    target.with_suffix('.manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8')
    return manifest

def frozen_rows(folder,key,audits):
    path=folder/(key+'.ndjson')
    audit=load(str(path)+'.audit.json')
    if audit.get('status')!='succeeded' or audit.get('valueEncoding')!='server-nvarchar-lossless-numeric':
        raise ValueError('SOURCE_AUDIT_INVALID:'+key)
    count=0
    digest=hashlib.sha256()
    with path.open('rb') as stream:
        for line in stream:
            digest.update(line)
            if line.strip():
                count+=1
                yield json.loads(line)
    if digest.hexdigest()!=audit['sha256'] or count!=audit['count']:
        raise ValueError('SOURCE_HASH_OR_COUNT_MISMATCH:'+key)
    audits.append(audit)

def analyze(cohort,production,allocations,receipts,issues,parts):
    """Pure matching seam used by both the real run and synthetic regressions."""
    prod=defaultdict(list)
    for p in production: prod[ident(p.get('MoDId'))].append(p)
    alloc=defaultdict(list)
    for a in allocations: alloc[ident(a.get('AllocateId'))].append(a)
    part_index=defaultdict(list)
    for p in parts: part_index[p.get('InvCode')].append(p)
    by_aid=defaultdict(list)
    by_business=defaultdict(list)
    issue_ids=Counter(norm(r.get('IssueLineId')) for r in issues)
    for r in issues:
        by_aid[ident(r.get('AllocationId'))].append(r)
        by_business[(r.get('cmocode'),ident(r.get('imoseq')),r.get('cInvCode'))].append(r)
    receipt_keys=defaultdict(list)
    receipt_ids=Counter(norm(r.get('ReceiptLineId')) for r in receipts)
    for r in receipts:
        if not blank(r.get('cWhCode')) and not blank(r.get('cBatch')):
            receipt_keys[stock_key(r,True)].append(r)

    def receipt_candidates(key,issue_date):
        rows=receipt_keys.get(key,[])
        groups=defaultdict(list)
        incomplete=False
        late=False
        for r in rows:
            pid=ident(r.get('ProductionDetailId'))
            pp=prod.get(pid,[])
            valid=(receipt_ids[norm(r.get('ReceiptLineId'))]==1 and bool(r.get('ReceiptLineId'))
                   and r.get('HeaderMissing')=='0' and r.get('bRdFlag')=='1' and r.get('HasAuditHandler')=='1'
                   and len(pp)==1 and pp[0].get('InvCode')==r.get('cInvCode')
                   and pp[0].get('MoCode')==r.get('cmocode')
                   and ident(pp[0].get('SortSeq'))==ident(r.get('imoseq')) and num(r.get('iQuantity')) is not None)
            if not valid:
                incomplete=True
                continue
            rd=day(r.get('ReceiptDate'))
            if not rd or not issue_date or rd>issue_date:
                late=True
                continue
            groups[pid].append(r)
        candidates=[]
        for pid,rr in groups.items():
            net=sum((num(r['iQuantity']) for r in rr),Fraction(0))
            if net>0:
                p=prod[pid][0]
                candidates.append({'productionDetailId':pid,'productionOrder':p['MoCode'],'bomLine':p['SortSeq'],
                                   'receiptLineIds':[r['ReceiptLineId'] for r in rr],
                                   'receiptCodes':sorted({r['ReceiptCode'] for r in rr}),
                                   'positiveReceiptNet':str(net)})
        return candidates,incomplete,late,len(rows)

    def result_line(category,reason,**extra):
        return {'classification':category,'reason':reason,'reasonLabel':REASONS[reason],**extra}

    for item in cohort:
        pid=item['productionDetailId']
        material=item['material']
        aids={ident(v) for v in item['allocationIds']}
        facts=[]
        source_rows=[]
        if not aids or None in aids or any(not alloc.get(aid) for aid in aids):
            facts.append(result_line('source_missing','allocation_missing'))
        elif any(len(alloc[aid])!=1 or ident(alloc[aid][0].get('MoDId'))!=pid or alloc[aid][0].get('InvCode')!=material for aid in aids):
            facts.append(result_line('business_review','identity_conflict'))
        else:
            picked={id(r):r for aid in aids for r in by_aid.get(aid,[])}
            for r in by_business.get((item['productionOrder'],ident(item['bomLine']),material),[]):picked[id(r)]=r
            source_rows=list(picked.values())
            if not source_rows:
                facts.append(result_line('source_missing','issue_missing'))
            elif any(issue_ids[norm(r.get('IssueLineId'))]!=1 or not r.get('IssueLineId') or r.get('HeaderMissing')!='0'
                     or r.get('IssueDirection')!='0' or ident(r.get('AllocationId')) not in aids
                     or ident(r.get('MoDId'))!=pid or r.get('cInvCode')!=material or r.get('AllocationMaterial')!=material
                     or r.get('VerifiedProductionCode')!=item['productionOrder'] or r.get('cmocode')!=item['productionOrder']
                     or ident(r.get('imoseq'))!=ident(item['bomLine']) for r in source_rows):
                facts.append(result_line('business_review','identity_conflict',issueLineIds=[r.get('IssueLineId') for r in source_rows]))
            else:
                grouped=defaultdict(list)
                for r in source_rows:grouped[stock_key(r)].append(r)
                for key,rr in grouped.items():
                    evidence={'issueLineIds':[r['IssueLineId'] for r in rr], 'issueCodes':sorted({r['IssueCode'] for r in rr}),
                              'warehouse':key[0],'material':key[1],'batch':key[2],'customer':key[3],'freeAttributes':list(key[4:])}
                    quantities=[num(r.get('iQuantity')) for r in rr]
                    if any(r.get('HasAuditHandler')!='1' for r in rr):
                        facts.append(result_line('business_review','unreviewed_issue',**evidence));continue
                    if any(q is None for q in quantities):
                        facts.append(result_line('business_review','receipt_incomplete',**evidence));continue
                    net=sum(quantities,Fraction(0))
                    evidence['issueNet']=str(net)
                    if net==0:
                        facts.append(result_line('not_required','zero_net_group',**evidence));continue
                    if net<0:
                        facts.append(result_line('business_review','no_positive_net',**evidence));continue
                    if not key[0].strip():
                        facts.append(result_line('source_missing','warehouse_missing',**evidence));continue
                    if not key[2].strip():
                        flags={p.get('InventoryBatchManaged') for p in part_index.get(material,[])}
                        if flags and flags.issubset(TRUE):status,reason='source_missing','batch_missing'
                        elif flags and flags.issubset(FALSE):status,reason='business_review','non_batch_source'
                        else:status,reason='business_review','batch_policy_unknown'
                        facts.append(result_line(status,reason,**evidence));continue
                    issue_date=min((day(r.get('IssueDate')) for r in rr if day(r.get('IssueDate'))),default=None)
                    candidates,incomplete,late,source_count=receipt_candidates(key,issue_date)
                    evidence.update({'candidateCount':len(candidates),'candidates':candidates[:20],
                                     'candidatePreviewLimit':20,'matchingReceiptRows':source_count})
                    explicit={ident(r.get('iSourceMODetailsid')) for r in rr if ident(r.get('iSourceMODetailsid')) not in [None,'0']}
                    if explicit and any(not prod.get(ref) for ref in explicit):
                        facts.append(result_line('source_missing','referenced_production_missing',**evidence));continue
                    if pid in explicit or any(c['productionDetailId']==pid for c in candidates):
                        facts.append(result_line('business_review','consumer_as_source',**evidence));continue
                    if incomplete:
                        facts.append(result_line('business_review','receipt_incomplete',**evidence));continue
                    if late:
                        facts.append(result_line('business_review','date_scope_unknown',**evidence));continue
                    if not candidates:
                        facts.append(result_line('business_review','no_product_source',**evidence));continue
                    if explicit:
                        codes={r.get('cSourceMOCode') for r in rr if not blank(r.get('cSourceMOCode'))}
                        selected=[c for c in candidates if c['productionDetailId'] in explicit]
                        if len(explicit)!=1 or len(selected)!=1 or (codes and codes!={selected[0]['productionOrder']}):
                            facts.append(result_line('business_review','source_reference_conflict',**evidence));continue
                        chosen=selected[0];basis='explicit-reference-and-stock-key'
                    elif len(candidates)==1:
                        chosen=candidates[0];basis='unique-production-receipt-stock-key'
                    else:
                        facts.append(result_line('business_review','ambiguous_source',**evidence));continue
                    facts.append(result_line('associated','linked',associationBasis=basis,source=chosen,**evidence))
        if facts and all(f['classification']=='not_required' for f in facts):
            facts.append(result_line('business_review','no_positive_net'))
        status='business_review' if any(f['classification']=='business_review' for f in facts) else 'source_missing' if any(f['classification']=='source_missing' for f in facts) else 'associated'
        current_ids={r['IssueLineId'] for r in source_rows if r.get('IssueLineId')}
        reason_codes=sorted({f['reason'] for f in facts})
        yield {**item,'classification':status,'classificationLabel':LABELS[status],
               'reasonCodes':reason_codes,'reasonLabels':[REASONS[r] for r in reason_codes],
               'evidence':{'stockGroups':facts,'currentIssueIds':sorted(current_ids),
                           'baselineIssueIdsNotInCurrent':sorted(set(item['baselineIssueIds'])-current_ids),
                           'currentIssueIdsNotInBaseline':sorted(current_ids-set(item['baselineIssueIds'])),
                           'limits':['关联只说明记录可追溯，不证明实物归属、实际消耗量或数量充分性。',
                                     '当前补采与原盘点读取窗口不同；未改写历史结论。']}}

def run(folder):
    policy=load(folder/'policy.json')
    cohort_file=folder/'cohort.ndjson'
    cohort_meta=load(folder/'cohort.manifest.json')
    cohort=[json.loads(line) for line in cohort_file.read_text(encoding='utf-8-sig').splitlines() if line.strip()]
    if sha(cohort_file)!=cohort_meta['sha256'] or len(cohort)!=cohort_meta['count'] or len({r['id'] for r in cohort})!=len(cohort):
        raise ValueError('COHORT_INVALID')
    aids={ident(v) for item in cohort for v in item['allocationIds']}
    business={(r['productionOrder'],ident(r['bomLine']),r['material']) for r in cohort}
    audits=[]
    production=list(frozen_rows(folder,'u8-production-links',audits))
    allocations=[r for r in frozen_rows(folder,'u8-allocations',audits) if ident(r.get('AllocateId')) in aids]
    receipts=list(frozen_rows(folder,'u8-product-receipts',audits))
    issues=[r for r in frozen_rows(folder,'u8-material-issues',audits) if ident(r.get('AllocationId')) in aids or (r.get('cmocode'),ident(r.get('imoseq')),r.get('cInvCode')) in business]
    parts=list(frozen_rows(folder,'u8-parts',audits))
    if {a['dataset']:a['querySha256'] for a in audits}!=policy['queryHashes']:
        raise ValueError('SOURCE_QUERY_POLICY_MISMATCH')
    counts=Counter();reasons=Counter();seen=set()
    output=folder/'rows.ndjson'
    with output.open('x',encoding='utf-8',newline='\n') as stream:
        for row in analyze(cohort,production,allocations,receipts,issues,parts):
            if row['id'] in seen:raise ValueError('DUPLICATE_RESULT')
            seen.add(row['id']);counts[row['classification']]+=1;reasons.update(row['reasonCodes'])
            stream.write(json.dumps(row,ensure_ascii=False,separators=(',',':'))+'\n')
    if seen!={r['id'] for r in cohort}:raise ValueError('COHORT_COVERAGE_MISMATCH')
    report={'version':1,'runId':policy['runId'],'batchId':cohort_meta['batchId'],'status':'available',
            'createdAt':datetime.now(timezone.utc).isoformat(),'cohort':cohort_meta,'summary':{'total':len(seen),**{key:counts[key] for key in LABELS}},
            'labels':LABELS,'reasonLabels':REASONS,'reasons':dict(reasons),'sourceManifest':audits,
            'policySha256':sha(folder/'policy.json'),'rows':{'file':'rows.ndjson','count':len(seen),'sha256':sha(output)},
            'sourceReuse':policy.get('sourceReuse'),
            'boundary':'仅复核原清单的当前单据来源关系；可建立关联不等于实物、数量充分性或业务验收。原盘点及全域统计保持原结果。',
            'classificationPolicy':'有业务歧义优先归待确认，其次归源记录或字段缺失；全部有效出库组均建立关联才归可关联。缺少产品入库候选不直接认定源记录缺失，可能为外购、库存或跨期供料。',
            'normalization':'仓库、物料、批号和客户代码原值精确比较；自由项仅将NULL与空文本视为同一空值。技术数字标识按整数比较。',
            'quantityPolicy':'只计算审核后的有符号净量是否为正，不分配或推定实际应耗量，不以唯一记录关联证明库存数量满足。'}
    (folder/'review.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    return report['summary']

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('folder',nargs='?')
    parser.add_argument('--export-cohort',action='store_true')
    parser.add_argument('--database');parser.add_argument('--batch');parser.add_argument('--output')
    args=parser.parse_args()
    if args.export_cohort:
        if not re.fullmatch(r'[\w-]{1,100}',args.batch or ''):raise ValueError('INVALID_BATCH')
        print(json.dumps(export_cohort(args.database,args.batch,args.output),ensure_ascii=False))
    else:
        print(json.dumps(run(Path(args.folder)),ensure_ascii=False))
