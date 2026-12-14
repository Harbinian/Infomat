import {ReviewError} from './catalog-reader.mjs';
import {fingerprint,natureLabels,traceGraph} from './lineage-graph.mjs';

const registry={format:'field-relation-reviews-v1',scope:'isolated-review',identity:'edge-fingerprint',version:1};
export const relationRegistryDigest=fingerprint(registry);
const text=(value,name,max=2000,required=false)=>{
  if(typeof value!=='string'||value.length>max||required&&!value.trim())throw new ReviewError(400,name+'未填写或格式无效。');
  return value.trim();
};
const directKinds = new Set(['json_form_reference','derived_template_correspondence','view_projection']);
const recordFields=['reviewer','evidence','reason','method','joinKey','timing','changeRule'];

/** Relation confirmation is independent from field completion and stays bound to exact evidence and endpoints. */
export class LineageReview {
  constructor(graph,store,{directEvidence=false}={}){this.directEvidence=directEvidence;this.graph=graph;this.store=store;store.registerCatalog({digest:relationRegistryDigest,catalog:registry});}
  records(){return this.store.current(relationRegistryDigest);}
  edges(includeExcluded=false){
    const edges=new Map();
    for (const [id, edge] of this.graph.edges) {
      const direct = this.directEvidence && directKinds.has(edge.kind);
      edges.set(id,{...edge,status:direct?'confirmed':'candidate',version:0,
        ...(this.directEvidence ? {confirmationBasis:direct?'direct_evidence':'unresolved'} : {})});
    }
    for(const record of this.records()){
      let edge=edges.get(record.itemId);
      if(!edge&&record.edgeDefinition?.kind==='manual_candidate'){
        const d=record.edgeDefinition,source=this.graph.fields.get(d.source),target=this.graph.fields.get(d.target);
        if(!source||!target||this.graph.fieldDigest(source)!==d.sourceCatalogDigest||this.graph.fieldDigest(target)!==d.targetCatalogDigest)continue;
        if(fingerprint(d)!==record.edgeFingerprint)continue;
        edge={...d,id:record.itemId,fingerprint:record.edgeFingerprint};
      }
      if(!edge||edge.fingerprint!==record.edgeFingerprint)continue;
      edges.set(record.itemId,{...edge,status:record.status,version:record.version,
        ...(this.directEvidence ? {confirmationBasis:'review_record'} : {}),
        nature:record.nature==='unspecified'?edge.nature:record.nature,direction:record.direction==='unspecified'?edge.direction:record.direction,
        review:record});
    }
    for(const [id,edge]of edges){const excluded=this.graph.excludedIds.has(edge.source)||this.graph.excludedIds.has(edge.target);
      if(excluded&&!includeExcluded)edges.delete(id);else if(excluded)edges.set(id,{...edge,excludedFromCurrentReview:true});}
    return edges;
  }
  summary(){const edges=[...this.edges().values()];return {basisDigest:this.graph.digest,relations:edges.length,historicalRelations:this.edges(true).size-edges.length,confirmed:edges.filter(e=>e.status==='confirmed').length,
     ...(this.directEvidence ? {directEvidence:edges.filter(e=>e.confirmationBasis==='direct_evidence').length,reviewedConfirmed:edges.filter(e=>e.confirmationBasis==='review_record' && e.status==='confirmed').length} : {}),
    candidate:edges.filter(e=>e.status==='candidate').length,manual:edges.filter(e=>e.kind==='manual_candidate').length,
    fieldsWithRelations:new Set(edges.flatMap(e=>[e.source,e.target])).size,gaps:[...this.graph.gaps.values()].reduce((n,a)=>n+a.length,0),
    mappingCoverage:this.graph.mappingCoverage,
    templateCoverage:this.graph.templateCoverage,
    evidenceKinds:Object.fromEntries([...new Set(edges.map(e=>e.kind))].map(kind=>[kind,edges.filter(e=>e.kind===kind).length]))};}
  trace(id,options){return {...traceGraph(this.graph,this.edges(this.graph.excludedIds.has(id)),id,options),summary:this.summary()};}
  detail(id){const edge=this.edges(true).get(id);if(!edge)throw new ReviewError(404,'此关系不在当前证据范围。');
    return {basisDigest:this.graph.digest,edge,readOnly:!!edge.excludedFromCurrentReview,source:this.graph.node(edge.source),target:this.graph.node(edge.target),
      history:this.store.exportRecords(relationRegistryDigest).filter(r=>r.itemId===id)};}
  check(body){
    if(body?.basisDigest!==this.graph.digest)throw new ReviewError(409,'关系证据范围已变化，请保留填写并重新核对。');
    if(!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<0||typeof body.submissionId!=='string'||!/^[a-f0-9-]{36}$/i.test(body.submissionId))throw new ReviewError(400,'关系版本或提交标识无效。');
  }
  validate(body,edge){
    this.check(body);
    if(body.edgeFingerprint!==edge.fingerprint)throw new ReviewError(409,'关系原始证据已变化，请保留填写后核对。');
    if(this.graph.excludedIds.has(edge.source)||this.graph.excludedIds.has(edge.target))throw new ReviewError(409,'此关系包含已退出当前评审范围的全空字段，历史仅供追溯。');
    if(!['candidate','confirmed'].includes(body.status)||!Object.hasOwn(natureLabels,body.nature)||!['unspecified','forward','reverse','association'].includes(body.direction))throw new ReviewError(400,'关系状态、性质或方向无效。');
    const values=Object.fromEntries(recordFields.map(key=>[key,text(body[key],{reviewer:'确认／填报人',evidence:'确认依据',reason:'本次说明',method:'取值方式',joinKey:'关联键',timing:'发生时点',changeRule:'变更处理'}[key],2000,
      ['reviewer','evidence','reason'].includes(key)||body.status==='confirmed')]));
    if(body.status==='confirmed'&&(body.nature==='unspecified'||body.direction==='unspecified'))throw new ReviewError(400,'确认前请明确关系性质和方向；字段对应可选择不主张传递方向。');
    if(body.status==='confirmed'&&['value_flow','structural_projection'].includes(body.nature)&&body.direction==='association')throw new ReviewError(400,'取值传递或结构投影需明确来源和去向。');
    return {expectedVersion:body.expectedVersion,submissionId:body.submissionId,record:{status:body.status,nature:body.nature,direction:body.direction,...values,
      basisDigest:this.graph.digest,edgeFingerprint:edge.fingerprint,edgeDefinition:this.definition(edge),
      sourceSnapshot:this.graph.node(edge.source),targetSnapshot:this.graph.node(edge.target)}};
  }
  definition(edge){if(edge.review?.edgeDefinition)return edge.review.edgeDefinition;const original=this.graph.edges.get(edge.id)||edge;const {id,fingerprint,status,version,review,...definition}=original;return definition;}
  save(id,body){const edge=this.edges(true).get(id);if(!edge)throw new ReviewError(404,'关系不存在或证据已经变更。');
    const submission=this.validate(body,edge);return this.store.save(id,submission,relationRegistryDigest);}
  propose(body){
    this.check(body);
    if(body.expectedVersion!==0)throw new ReviewError(400,'新增候选应从版本0开始。');
    const reviewer=text(body.reviewer,'填报人',2000,true),evidence=text(body.evidence,'候选依据',2000,true),reason=text(body.reason,'本次说明',2000,true);
    const edge=this.graph.make('manual_candidate',body.sourceFieldId,body.targetFieldId,{nature:'unspecified',direction:'unspecified',evidenceLevel:'人工补充的候选关系',
      assertion:'人工填报，尚未确认实际业务传递',evidence:[{source:'人工补充',detail:evidence}]});
    return this.store.save(edge.id,this.validate({...body,reviewer,evidence,reason,status:'candidate',nature:'unspecified',direction:'unspecified',
      edgeFingerprint:edge.fingerprint,method:'',joinKey:'',timing:'',changeRule:''},edge),relationRegistryDigest);
  }
  export(){return {format:'field-lineage-trace-export-v1',exportedAt:new Date().toISOString(),basisDigest:this.graph.digest,inputDigests:this.graph.inputDigests,
    summary:this.summary(),edges:[...this.edges(true).values()],nodes:[...new Set([...this.edges(true).values()].flatMap(e=>[e.source,e.target]))].map(id=>this.graph.node(id)),
    gaps:[...this.graph.gaps].map(([fieldId,items])=>({fieldId,items})),relationHistory:this.store.exportRecords(relationRegistryDigest)};}
}
