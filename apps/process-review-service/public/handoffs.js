import {splitActorRole,actorRoleValue} from './actor-selection.js';
import {controlLaneLabel} from './walk-edits.js';
import {inventoryExecutionActor,inventoryLaneLabels} from './inventory-actors.js';

// This is a source-reading aid, not an assignment or organization master.
export function describeActor(node,departments=[],roles={},document){
  const role=String(node?.current_actor_role||'').trim();
  const assigned=node && inventoryExecutionActor(node,document,departments);
  if(assigned)return assigned;
  if(node?.walkthrough_actor_kind==='process_control'){
    if(role||node.countersign_all_required||node.countersign_target_departments?.length)return {role,department:'',status:'pending',reason:'流程控制仍列有办理或会签主体，请核对。'};
    return {role:'',department:'',status:'control',scope:'process_control',scopeLabel:controlLaneLabel,reason:'本步标记流程起止、汇合或依已有结果流转，无需另行办理。'};
  }
  if(node?.walkthrough_actor_kind==='documented_role'){
    return {role,department:'',status:'pending',reason:role?'办理角色已有材料依据，具体岗位仍待对应。':'尚未填写材料所述办理角色。'};
  }
  const selected=splitActorRole(role,roles);
  const catalogPair=roles[selected.department]?.includes(selected.position)&&role===actorRoleValue(selected.department,selected.position);
  const known=catalogPair?[...new Set([...departments,selected.department])]:departments;
  const mentioned=[...known].sort((a,b)=>b.length-a.length).filter(name=>role.includes(name));
  const prefix=mentioned.find(name=>role.startsWith(name)&&role[name.length]!=='门');
  const position=prefix?role.slice(prefix.length).replace(/^[\s/／:：·-]+/,''):role;
  const mixed=/[、；;/／]|或|以及/.test(position)||mentioned.length>1;
  const rule=String(node?.actor_position_rule||'');
  const unresolvedRule=/部门.{0,16}(待.{0,8}(确认|核对)|另行确定|按.{0,8}(确定|确认))|责任主体待确认|按.{0,8}(项目|申请|单据|数据).{0,8}确定.{0,8}部门/.test(rule);
  if(node?.actor_assignment_mode==='company_wide'&&role){
    return {role,department:'',mentioned:'',status:'scope',scope:'company_wide',scopeLabel:'全公司适用',reason:'全公司通用；具体办理部门依本次事项和所述职责确定，不表示全公司每个人都参与'};
  }
  const fixed=node?.actor_assignment_mode==='fixed_department';
  const explicit=Boolean(fixed&&prefix&&!mixed&&!unresolvedRule);
  const reason=!role?'材料未填写办理角色':!fixed?'部门按材料规则动态确定':mixed?'材料列有多个或条件性办理主体':unresolvedRule?'分配规则仍要求核对实际部门':!prefix?'角色尚未明确到本轮部门名称':'角色明示固定部门';
  return {role,department:explicit?prefix:'',mentioned:prefix||'',status:explicit?'explicit':'pending',reason};
}
export function actorLane(actor){
  if(actor.department)return {id:`department:${actor.department}`,label:actor.department};
  if(actor.scope==='company_wide')return {id:'scope:company-wide',label:'全公司适用'};
  if(actor.scope==='process_control')return {id:'scope:process-control',label:controlLaneLabel};
  if(inventoryLaneLabels.has(actor.scope))return {id:`scope:${actor.scope}`,label:inventoryLaneLabels.get(actor.scope)};
  return {id:'pending',label:'待核对'};
}
export const actorDisplayName=actor=>actor.status==='control'?'无需办理人':actor.role||'办理角色待补充';

function endpointReason(reference,matches,endpoint,party){
  if(!reference)return `${endpoint}未指定步骤引用`;
  if(!matches.length)return `找不到${endpoint}引用的步骤`;
  if(matches.length>1)return `${endpoint}步骤标识重复`;
  const {actor}=matches[0];
  return actor.status==='pending'?`${party} ${actor.reason}`:'';
}

export function classifyHandoffs(document,departments=[],roles={}){
  const nodes=Array.isArray(document?.behaviors)?document.behaviors:[];
  const references=new Map();
  nodes.forEach((node,index)=>{const list=references.get(node.behavior_ref)||[];list.push({node,index,actor:describeActor(node,departments,roles,document)});references.set(node.behavior_ref,list);});
  return (Array.isArray(document?.flow_relations)?document.flow_relations:[]).map((relation,index)=>{
    const {from_behavior_ref:from,to_behavior_ref:to}=relation;
    const sources=from?references.get(from)||[]:[],targets=to?references.get(to)||[]:[];
    const source=sources.length===1?sources[0]:null,target=targets.length===1?targets[0]:null;
    const known=source?.actor.status==='explicit'&&target?.actor.status==='explicit';
    const scoped=source&&target&&[source.actor,target.actor].some(actor=>actor.status==='scope')&&[source.actor,target.actor].every(actor=>actor.status==='explicit'||actor.status==='scope');
    const control=source&&target&&[source.actor,target.actor].some(actor=>actor.status==='control')&&[source.actor,target.actor].every(actor=>actor.status!=='pending');
    const kind=known?(source.actor.department===target.actor.department?'internal':'cross'):scoped?'scope':control?'control':'pending';
    const reasons=kind==='pending'?[endpointReason(from,sources,'起点','交出方'),endpointReason(to,targets,'终点','接收方')].filter(Boolean):[];
    return {index,relation,source,target,kind,reasons,label:kind==='cross'?`${source.actor.department} → ${target.actor.department}`:kind==='internal'?`${source.actor.department}内部流转`:kind==='scope'?`${actorLane(source.actor).label} → ${actorLane(target.actor).label}（按本次事项衔接）`:control?'流程控制衔接':'交接部门待核对'};
  });
}
