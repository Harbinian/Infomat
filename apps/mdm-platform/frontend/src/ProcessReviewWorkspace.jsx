import {useEffect,useRef,useState} from 'react';
import {BusinessDetails} from './BusinessDetails.jsx';
import {businessText} from './businessPresentation.js';

const text=(value,fallback='原文未填写')=>value==null||value===''?fallback:businessText(value,fallback);
const same=(a,b)=>a!=null&&b!=null&&String(a)===String(b);
const canDecide=item=>item.allowed_actions?.includes('record_department_decision');

// All task permissions, decisions and blockers come from the existing case API.
// Selecting a task or diagram node changes reading context only.
export function ProcessReviewWorkspace({detail,progress,label,departmentStatus,selectedBehavior,onBehaviorChange,onDecision,disabled,editor,diagram,blockers,onConditions}){
 const [filter,setFilter]=useState('mine'),[query,setQuery]=useState(''),[chosen,setChosen]=useState('');
 const wasEditing=useRef(false),actionButton=useRef(null),inspectorHeading=useRef(null);
 const editing=Boolean(editor);
 useEffect(()=>{if(wasEditing.current&&!editing)(actionButton.current&&!actionButton.current.disabled?actionButton.current:inspectorHeading.current)?.focus({preventScroll:true});wasEditing.current=editing;},[editing]);
 const items=detail.items||[],mine=items.filter(canDecide),source=detail.revision.document;
 const scoped=filter==='mine'?mine:items;
 const rows=scoped.filter(item=>[item.behavior_name,item.origin_department_name,item.target_department_name].some(value=>String(value||'').includes(query.trim())));
 const selected=items.find(item=>same(item.id,chosen)&&(!selectedBehavior||item.behavior_ref===selectedBehavior))
  ||(selectedBehavior?items.find(item=>item.behavior_ref===selectedBehavior):null)
  ||(!selectedBehavior?(mine[0]||items[0]):null);
 const behaviorRef=selectedBehavior||selected?.behavior_ref;
 const behavior=source.behaviors?.find(row=>row.behavior_ref===behaviorRef);
 const relations=(source.flow_relations||[]).filter(row=>row.from_behavior_ref===behaviorRef||row.to_behavior_ref===behaviorRef);
 const objects=(source.data_objects||[]).filter(row=>row.behavior_links?.some(link=>link.behavior_ref===behaviorRef));
 const choose=item=>{if(disabled)return;setChosen(String(item.id));onBehaviorChange(source.behaviors?.some(row=>row.behavior_ref===item.behavior_ref)?item.behavior_ref:'');};
 return <section className="online-review" aria-label="线上流程核对工作区">
  <header className="online-review-heading">
   <div><span className="online-kicker">线上核对 · 当前修订</span><h2>{detail.case.process_name}</h2><p>{detail.case.owning_department_name||'归口待分派'}<span>·</span>{progress?.label||label(detail.case.status)}</p></div>
   <div className="online-review-summary"><span><strong>{mine.length}</strong>本部门可核对</span><span><strong>{items.length}</strong>全部核对项</span><button onClick={onConditions}>查看办理条件{blockers.length>0?`（${blockers.length}）`:''}</button></div>
  </header>
  <div className="online-review-grid">
   <aside className="online-task-list" aria-label="核对事项列表">
    <div className="online-list-heading"><h3>从核对事项开始</h3><p>选择事项，查看对应环节与双方依据。</p></div>
    <div className="online-task-filter"><button aria-pressed={filter==='mine'} onClick={()=>setFilter('mine')}>本部门可核对 {mine.length}</button><button aria-pressed={filter==='all'} onClick={()=>setFilter('all')}>全部 {items.length}</button></div>
    <label className="online-search"><span className="visually-hidden">查找核对事项</span><input aria-label="查找核对事项" value={query} onChange={event=>setQuery(event.target.value)} placeholder="搜索环节或部门"/></label>
    <div className="online-task-scroll">{rows.map(item=><button className="online-task-choice" key={item.id} aria-current={same(selected?.id,item.id)?'true':undefined} disabled={disabled} onClick={()=>choose(item)}><strong>{text(item.behavior_name,'参与范围核对')}</strong><span>{text(item.origin_department_name,'归口待明确')} → {text(item.target_department_name,'参与部门待明确')}</span><small>{departmentStatus(item,'origin',detail)} / {departmentStatus(item,'counterparty',detail)}</small></button>)}
     {!rows.length&&<div className="online-empty"><strong>{query?'没有匹配的事项':filter==='mine'?'当前没有可由本部门核对的事项':'当前没有跨部门核对项'}</strong><p>{filter==='mine'?'可切换“全部”查阅已有结论；本人其他办理事项见下方办理区。':'仍须查看材料及办理条件，不能据此认定核对已完成。'}</p></div>}
    </div>
   </aside>
   <div className="online-flow" aria-label="流程图与环节定位">
    <div className="online-flow-heading"><h3>流程与交接</h3><span>点击节点，查看原文</span></div>
    {diagram(behavior?.behavior_ref)}
   </div>
   <aside className="online-inspector" aria-label="环节详情与部门核对">
    {editor||<>
     <div className="online-inspector-heading"><span className="online-kicker">{behavior?'所选环节':'所选核对范围'}</span><h3 ref={inspectorHeading} tabIndex={-1}>{text(behavior?.behavior_name||selected?.behavior_name,'选择一个环节或核对事项')}</h3></div>
     <div className="online-inspector-scroll">
      {behavior?<><dl className="online-facts">{[['执行角色',behavior.current_actor_role],['办理说明',behavior.behavior_description],['输入',behavior.input_description],['输出',behavior.output_description],['完成标准',behavior.completion_standard]].map(([name,value])=><div key={name}><dt>{name}</dt><dd>{text(value)}</dd></div>)}</dl>
       <details><summary>触发、前置条件与时限</summary><dl className="online-facts">{[['触发条件',behavior.trigger],['前置条件',behavior.precondition],['时限',behavior.timing]].map(([name,value])=><div key={name}><dt>{name}</dt><dd>{text(value)}</dd></div>)}</dl></details>
       <details><summary>上下游交接（{relations.length}）</summary>{relations.map((relation,index)=><div className="online-evidence" key={relation.relation_ref||index}><p>{text(source.behaviors?.find(b=>b.behavior_ref===relation.from_behavior_ref)?.behavior_name,'原起点未定位')} → {text(source.behaviors?.find(b=>b.behavior_ref===relation.to_behavior_ref)?.behavior_name,'原终点未定位')}</p><p>流转条件：{text(relation.condition)}</p></div>)}</details>
       <details><summary>关联数据（{objects.length}）</summary>{objects.map(object=><div className="online-evidence" key={object.data_ref}><strong>{text(object.data_name)}</strong><p>{(object.fields||[]).map(field=>text(field.field_name)).join('、')||'原文未登记字段'}</p></div>)}</details>
      </>:selected?<p className="online-helper">本项核对部门参与范围，不对应单一流程环节。范围与依据以原事项为准。</p>:<p className="online-helper">点击图中环节，或从左侧选择事项。这里只展示已保存的当前修订。</p>}
      {selected&&<section className="online-decisions"><h4>双方核对与依据</h4>{[['origin','归口部门',selected.origin_department_name,selected.origin_basis],['counterparty','参与部门',selected.target_department_name,selected.counterparty_basis]].map(([party,title,name,basis])=><article key={party}><small>{title} · {text(name,'部门待明确')}</small><strong>{departmentStatus(selected,party,detail)}</strong><p>{text(basis,'尚未记录核对依据')}</p></article>)}<details><summary>核对范围的完整说明</summary><BusinessDetails value={selected.item_snapshot}/></details></section>}
     </div>
     <div className="online-inspector-action">{selected&&canDecide(selected)?<><button ref={actionButton} className="primary" disabled={disabled||detail.department_accountability?.eligible!==true} onClick={()=>onDecision(selected)}>记录本部门核对结果</button><p>仅记录当前所选事项；保存后仍按原规则核验。</p>{detail.department_accountability?.eligible!==true&&<p role="status">当前负责人资格未满足，请在下方办理区核对条件。</p>}</>:<p>当前所选事项仅供查阅。其他部门仍须由其有权人员分别核对。</p>}</div>
    </>}
   </aside>
  </div>
 </section>;
}
