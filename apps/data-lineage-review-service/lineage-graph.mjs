import {createHash} from 'node:crypto';
import {fieldId, fieldsAt, lineageTarget, ReviewError} from './catalog-reader.mjs';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, canonical(value[key])]));
  return value;
}
export const fingerprint = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
export const natureLabels = {value_flow:'取值传递',correspondence:'字段对应',validation_reference:'核验依据',structural_projection:'结构投影',unspecified:'关系待核对'};
const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const legacyLabelKey = text => String(text||'').normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'');

/** Field occurrences are graph nodes. A common process/object/name never creates a field-to-field edge. */
export class LineageGraph {
  constructor({fields, fieldDigest, catalog, jsonCatalog, reviewContext, inputDigests, excludedIds = new Set()}) {
    this.fields = fields; this.fieldDigest = fieldDigest; this.excludedIds = excludedIds;
    this.edges = new Map(); this.gaps = new Map(); this.inputDigests = inputDigests;this.mappingCoverage={input:0,resolved:0,unresolved:0};this.templateCoverage={input:0,resolved:0,unresolved:0};
    this.boundaries = new Map();
    for(const context of reviewContext?.catalog.processes || [])if(context.negativeStatements?.length)this.boundaries.set(context.sha256+'#'+context.source,context.negativeStatements);
    const json = [...fields.values()].filter(f => f.jsonKind);
    for (const field of json) {
      for (const relation of field.jsonRelations || []) {
        if (relation.kind === 'form_item_backref') continue;
        if (relation.targetFieldId && fields.has(relation.targetFieldId)) {
          const formRef = relation.kind === 'form_field_ref', validation = relation.declaration?.source_role === 'validation_basis';
          this.add(formRef ? 'json_form_reference' : 'json_source_declaration', relation.targetFieldId, field.id, {
            nature: formRef ? 'correspondence' : validation ? 'validation_reference' : relation.declaration?.source_role === 'provides_value' ? 'value_flow' : 'unspecified',
            direction: formRef || validation ? 'association' : relation.declaration?.source_role === 'provides_value' ? 'forward' : 'unspecified',
            evidenceLevel:'JSON原文引用定位', assertion:relation.title,
            evidence:[{source:field.sourceFile,sha256:field.sourceSha256,pointer:relation.pointer,detail:relation.description,declaration:relation.declaration}]
          });
        } else this.gap(field.id, {reason:relation.title+'：尚未定位唯一源字段', evidence:relation});
      }
      for (const [index, source] of (field.objectSourceRelations || []).entries()) this.gap(field.id, {
        reason:'对象级来源声明尚未指定逐字段对应，不能据此推断本字段的传递',
        evidence:{source:field.sourceFile,sha256:field.sourceSha256,pointer:`/data_objects/${field.objectIndex}/source_relations/${index}`,declaration:source}
      });
    }
    const byPosition = new Map();
    for (const field of json) {
      const key = field.sourceSha256+'#'+field.sourcePointer;
      if (!byPosition.has(key)) byPosition.set(key, []);
      byPosition.get(key).push(field);
    }
    const offline = [...fields.values()].filter(f => f.system === '线下表单');
    for(const context of reviewContext?.catalog.processes || [])for(const template of context.derivedTemplates || [])for(const name of template.matchedFields){
      this.templateCoverage.input++;
      const matches=json.filter(f=>f.sourceSha256===context.sha256&&f.jsonKind==='data_field'&&f.dataRef===template.dataRef&&
        f.sourcePointer.startsWith(template.evidence.pointer+'/fields/')&&(f.displayName===name||f.name===name||legacyLabelKey(f.name)===name));
      const exact=matches.filter(f=>f.sourceFile===context.source),models=exact.length?exact:matches;
      // The older index removed punctuation. Resolve that index, then require the two original field labels to agree.
      const sheets=models.length===1?offline.filter(f=>f.sourceFile===template.offlineFile&&f.table===template.offlineFile+' ／ '+template.offlinePart&&(f.name===models[0].name||f.displayName===models[0].displayName)):[];
      if(models.length!==1||sheets.length!==1){this.templateCoverage.unresolved++;for(const f of models)this.gap(f.id,{reason:'模板派生对应未唯一定位，保留原文及字段交集待核对',evidence:template});continue;}
      this.templateCoverage.resolved++;
      this.add('derived_template_correspondence',models[0].id,sheets[0].id,{nature:'correspondence',direction:'association',
        evidenceLevel:'模板自述由JSON导出，非独立实际流转证据',assertion:template.status,
        evidence:[{source:models[0].sourceFile,sha256:models[0].sourceSha256,pointer:models[0].sourcePointer,detail:'相同数据对象标识及字段名，仅作模板结构对应'},
          {source:sheets[0].sourceFile,sha256:sheets[0].sourceSha256,pointer:sheets[0].sourceLocation,sourceStatement:template.offlineSourceStatement,exportDate:template.exportDate}]});
    }
    for (const context of reviewContext?.catalog.processes || []) for (const mapping of context.fieldMappings || []) {
      this.mappingCoverage.input++;
      const location = mapping.evidence.find(e => /\/items\/\d+$/.test(e.pointer || ''));
      const matches = byPosition.get((location?.sha256 || context.sha256)+'#'+location?.pointer) || [];
      const exact = matches.filter(f => f.sourceFile === context.source);
      const models = exact.length ? exact : matches;
      const sheets = offline.filter(f => f.sourceFile === mapping.offlineFile && f.table === mapping.offlineFile+' ／ '+mapping.offlinePart &&
        (f.displayName === mapping.offlineField || f.name === mapping.offlineField) && mapping.offlinePositions.every(p => f.sourceLocation.split(/[；;]/).includes(p)));
      if (models.length !== 1 || sheets.length !== 1 || !fields.has(mapping.physicalFieldId)) {
        this.mappingCoverage.unresolved++;
        for (const f of models) this.gap(f.id, {reason:'三层字段候选的端点未唯一定位，保留原证据待核对',evidence:mapping});
        continue;
      }
      const model = models[0], sheet = sheets[0];
      this.mappingCoverage.resolved++;
      this.add('offline_json_candidate',sheet.id,model.id, {nature:'correspondence',direction:'unspecified',evidenceLevel:'跨来源字段对应候选',assertion:mapping.status,
        evidence:[{source:sheet.sourceFile,sha256:sheet.sourceSha256,pointer:sheet.sourceLocation,detail:sheet.table},...mapping.evidence.slice(0,2)]});
      this.add('json_system_candidate',model.id,mapping.physicalFieldId, {nature:'correspondence',direction:'unspecified',evidenceLevel:'跨来源字段对应候选',assertion:mapping.status,
        evidence:[{source:context.source,sha256:context.sha256,pointer:location.pointer,detail:mapping.system+' / '+mapping.table+'.'+mapping.physicalColumn}]});
    }
    for(const context of reviewContext?.catalog.processes || [])for(const mention of context.physicalColumns || []){
      const pointer=mention.evidence.pointer.replace(/\/(definition|description|instructions)(\/.*)?$/,''),matches=byPosition.get((mention.evidence.sha256||context.sha256)+'#'+pointer)||[];
      const exact=matches.filter(f=>f.sourceFile===context.source),models=exact.length?exact:matches;
      if(models.length!==1)continue;
      for(const id of mention.fieldIds || [])if(fields.has(id))this.add('json_physical_mention',id,models[0].id,{nature:'unspecified',direction:'unspecified',
        evidenceLevel:'JSON字段定义中的物理列名线索',assertion:'原文提及该物理列，取值、核验或其他关系及方向需单独评审。',
        evidence:[{...mention.evidence,source:context.source,detail:mention.snippet,status:mention.status}]});
    }
    for (const field of fields.values()) if (field.parentReference) {
      const origin = field.parentReference, source = origin.fieldId || fieldId(origin.system,origin.table,origin.name);
      if (fields.has(source)) this.add('view_projection',source,field.id,{nature:'structural_projection',direction:'forward',evidenceLevel:'数据库结果集来源元数据',
        assertion:'结构来源已定位；实际业务取值、刷新时点和变更处理仍待评审',evidence:[{source:origin.table+'.'+origin.name,detail:origin.evidence}]});
      else this.gap(field.id,{reason:'已声明视图来源，但源列尚不在本轮可见结构范围',evidence:origin});
    }
    // Legacy samples remain evidence. Multiple source/target columns are not paired by a Cartesian product.
    const physical = [...fields.values()].filter(f => !f.jsonKind && f.system !== '线下表单');
    const locations = new Map();
    for (const field of physical) {
      const key = field.table+'.'+field.name;
      if (!locations.has(key)) locations.set(key, []);
      locations.get(key).push(field.id);
    }
    const patterns = [...locations].map(([location,ids])=>({ids,regex:new RegExp('(?<![\\p{L}\\p{N}_])'+escapeRegex(location)+'(?![\\p{L}\\p{N}_])','u')}));
    for (const item of catalog.items.filter(i => i.group === 'lineage')) {
      const targets = fieldsAt(lineageTarget(item)).map(f => fieldId(item.system,f.table,f.name)).filter(id=>fields.has(id));
      const sources = patterns.filter(p=>p.regex.test(item.source)).flatMap(p=>p.ids.length===1?p.ids:[]);
      if (sources.length===1 && targets.length===1 && sources[0]!==targets[0]) this.add('legacy_lineage_candidate',sources[0],targets[0],{
        nature:'unspecified',direction:'unspecified',evidenceLevel:'既有血缘评审材料',assertion:item.title+'；不据材料自动认定实际写入',
        evidence:[{source:item.id,detail:item.source+'；'+item.evidence,pending:item.pending,write:item.write,change:item.change}]});
      else for (const id of targets) this.gap(id,{reason:'既有材料的逐字段或记录版本对应尚未唯一定位',evidence:item});
    }
    this.digest = fingerprint({format:'field-lineage-basis-v1',inputDigests,edgeFingerprints:[...this.edges.values()].map(e=>e.fingerprint).sort()});
  }
  endpoint(id) { return {id,catalogDigest:this.fieldDigest(this.fields.get(id))}; }
  definition(kind,source,target,details) {
    if (!this.fields.has(source) || !this.fields.has(target) || source === target) throw new ReviewError(400,'关系两端必须是两个已定位的字段。');
    return {kind,source,target,sourceCatalogDigest:this.endpoint(source).catalogDigest,targetCatalogDigest:this.endpoint(target).catalogDigest,...details};
  }
  make(kind,source,target,details) {
    const definition=this.definition(kind,source,target,details), hash=fingerprint(definition);
    return {...definition,id:'REL-'+hash.slice(0,32),fingerprint:hash};
  }
  add(kind,source,target,details) {
    if (source===target) return;
    const edge=this.make(kind,source,target,details);
    const old=this.edges.get(edge.id);
    if(old && old.fingerprint!==edge.fingerprint)throw new Error('Lineage relation identity collision');
    this.edges.set(edge.id,edge);
  }
  gap(id,entry) {
    if(!this.gaps.has(id))this.gaps.set(id,[]);
    const rows=this.gaps.get(id), key=fingerprint(entry);
    if(!rows.some(x=>x.key===key))rows.push({...entry,key});
  }
  node(id) {
    const f=this.fields.get(id);if(!f)return null;
    return {id:f.id,label:f.displayName||f.businessLabel||f.name,technicalName:f.name,system:f.system,table:f.table,tableLabel:f.tableLabel||f.table,
      processName:f.processName,materialId:f.materialId,jsonKind:f.jsonKind,sourceFile:f.sourceFile,sourceLocation:f.sourceLocation,sourcePointer:f.sourcePointer,
      sourceSha256:f.sourceSha256,excluded:this.excludedIds.has(id),formDesignState:f.formDesignState,
      actions:(f.behaviorLinks||[]).map(a=>({name:a.behaviorName||a.behavior_ref,operation:a.operation})),
      boundaries:this.boundaries.get(f.sourceSha256+'#'+f.sourceFile)||[],catalogDigest:this.fieldDigest(f)};
  }
  search(query,system='',limit=30) {
    const words=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if(!words.length)return [];
    return [...this.fields.values()].filter(f=>!this.excludedIds.has(f.id)&&(!system||f.system===system)&&words.every(w=>
      [f.system,f.name,f.displayName,f.businessLabel,f.table,f.tableLabel,f.processName,f.sourceFile].filter(Boolean).join(' ').toLowerCase().includes(w)))
      .sort((a,b)=>Number((b.displayName||b.name)===query)-Number((a.displayName||a.name)===query)).slice(0,limit).map(f=>this.node(f.id));
  }
}

export function traceGraph(graph,edges,root,{direction='both',confirmedOnly=false,includeReferences=false,depth=2,maxNodes=60,maxPaths=35}={}) {
  if(!graph.fields.has(root))throw new ReviewError(404,'字段不在本轮可追溯范围。');
  if(!['upstream','downstream','both'].includes(direction)||!Number.isInteger(depth)||depth<1||depth>5)throw new ReviewError(400,'追溯方向或深度无效。');
  const adjacency=new Map();
  for(const edge of edges.values()) {
    if(confirmedOnly&&edge.status!=='confirmed'||!includeReferences&&edge.nature==='validation_reference')continue;
    const from=edge.direction==='reverse'?edge.target:edge.source,to=edge.direction==='reverse'?edge.source:edge.target;
    const association=['association','unspecified'].includes(edge.direction)||edge.nature==='correspondence';
    const steps=association||direction==='both'?[[from,to],[to,from]]:direction==='upstream'?[[to,from]]:[[from,to]];
    for(const [a,b]of steps){if(!adjacency.has(a))adjacency.set(a,[]);adjacency.get(a).push({edge,next:b,association});}
  }
  for(const list of adjacency.values())list.sort((a,b)=>Number(b.edge.status==='confirmed')-Number(a.edge.status==='confirmed')||a.edge.id.localeCompare(b.edge.id));
  const nodes=new Set([root]),selected=new Map(),queue=[{nodes:[root],edges:[]}],paths=[];let truncated=false,cycleCount=0;
  let examined=0;
  while(queue.length&&paths.length<maxPaths){
    if(++examined>maxPaths*20){truncated=true;break;}
    const path=queue.shift(),last=path.nodes.at(-1);let continued=false;
    for(const step of adjacency.get(last)||[]){
      if(path.edges.length>=depth)break;
      if(path.nodes.includes(step.next)){cycleCount++;continue;}
      if(nodes.size>=maxNodes&&!nodes.has(step.next)){truncated=true;continue;}
      nodes.add(step.next);selected.set(step.edge.id,step.edge);continued=true;
      const next={nodes:[...path.nodes,step.next],edges:[...path.edges,step.edge.id]};
      if(next.edges.length===depth)paths.push(next);else queue.push(next);
      if(paths.length>=maxPaths){truncated=true;break;}
    }
    if(!continued&&path.edges.length)paths.push(path);
  }
  if(queue.length)truncated=true;
  // Keep cycle-closing relations visible without repeating a node indefinitely in a path.
  for(const edge of edges.values())if(nodes.has(edge.source)&&nodes.has(edge.target)&&
    (!confirmedOnly||edge.status==='confirmed')&&(includeReferences||edge.nature!=='validation_reference')){
    if(selected.size>=180&&!selected.has(edge.id)){truncated=true;break;}selected.set(edge.id,edge);
  }
  return {basisDigest:graph.digest,root:graph.node(root),direction,depth,confirmedOnly,includeReferences,
    nodes:[...nodes].map(id=>graph.node(id)),edges:[...selected.values()],paths:paths.slice(0,maxPaths).map(p=>({...p,
      confirmed:p.edges.every(id=>selected.get(id).status==='confirmed'),containsCorrespondence:p.edges.some(id=>selected.get(id).nature==='correspondence'),
      directionPending:p.edges.some(id=>selected.get(id).direction==='unspecified')})),
    gaps:graph.gaps.get(root)||[],cycleCount,truncated,maxNodes,maxPaths,maxEdges:180};
}
