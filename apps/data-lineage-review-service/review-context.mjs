import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const read = file => { const bytes=readFileSync(file); return {catalog:JSON.parse(bytes.toString('utf8')),digest:createHash('sha256').update(bytes).digest('hex')}; };
export function loadOfflineCatalog(file, reviewDigest) {
  if (!file) return null;
  const snapshot=read(file), catalog=snapshot.catalog;
  if(catalog.format!=='review-offline-fields-v1'||catalog.reviewCatalogDigest!==reviewDigest||!Array.isArray(catalog.fields)||!catalog.fields.length)throw new Error('Offline catalog identity mismatch');
  const fields=new Map();
  for(const field of catalog.fields){
    if(!/^offline:[a-f0-9]{28}$/.test(field.id)||fields.has(field.id)||field.system!=='线下表单'||
      ![field.table,field.name,field.displayName,field.sourceFile,field.sourceLocation].every(x=>typeof x==='string'&&x.trim())||
      !/^[a-f0-9]{64}$/.test(field.sourceSha256)||field.usageStatus!=='offline_unconfirmed'||!Array.isArray(field.evidence))throw new Error('Invalid offline field');
    fields.set(field.id,{...field,supplemental:true,catalogDigest:snapshot.digest});
  }
  return {...snapshot,fields};
}
export function loadReviewContext(file, reviewDigest, offline, fields) {
  if(!file)return null;
  const snapshot=read(file), c=snapshot.catalog;
  if(c.format!=='review-evidence-context-v1'||c.reviewCatalogDigest!==reviewDigest||c.offlineCatalogDigest!==offline?.digest||
    !Array.isArray(c.processes)||!Array.isArray(c.batches)||!c.fieldReferences)throw new Error('Review evidence identity mismatch');
  const references=new Map();
  for(const [id,rows]of Object.entries(c.fieldReferences)){
    if(!fields.has(id)||!Array.isArray(rows)||!rows.length||new Set(rows.map(r=>r.id)).size!==rows.length||
      rows.some(r=>![r.id,r.title,r.source,r.pending].every(v=>typeof v==='string'&&v.trim())))throw new Error('Invalid review evidence target');
    references.set(id,rows);
  }
  if(c.batches.some(b=>!/^[-a-z0-9]+$/.test(b.id)||!Array.isArray(b.fieldIds)||new Set(b.fieldIds).size!==b.fieldIds.length||b.fieldIds.some(id=>!references.has(id))))throw new Error('Invalid evidence batch');
  return {...snapshot,references,summary:{digest:snapshot.digest,revision:c.revision,...c.summary,notes:c.notes,warnings:c.warnings}};
}
