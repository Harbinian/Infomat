import {useState} from 'react';
import {Feedback, Field, Table, Loading, useAction, useResource, useDraft} from './EnterpriseShared.jsx';
const url = '/api/master/editions/inventory/rules';
const fields = [
  ['ruleRef','规则版本标识',true],['categoryName','存货分类',true],['basis','编码依据',true],['baselineBasis','历史编码衔接依据',true],
  ['effectiveFrom','生效时间',true,'datetime-local'],['effectiveUntil','截止时间',false,'datetime-local'],
  ['prefix','固定前缀'],['suffix','固定后缀'],['width','流水位数',true,'number'],['firstSerial','起始流水号',true],['lastSerial','截止流水号',true],
  ['supersedesRuleRef','承接的原规则版本'],['identityFields','识别属性（每行一个）',false]
];
function timestamp(value) {
  if (!value) return '';
  const date = value.replace('T',' ');
  return date.length === 16 ? date + ':00' : date;
}
export function EnterpriseStockRules({api,onSaved}) {
  const [open,setOpen] = useState(false);
  const draft = useDraft();
  const resource = useResource(api,url);
  const action = useAction();
  function save(event) {
    event.preventDefault();
    const values = draft.values;
    const body = {...values, prefix:values.prefix || '', suffix:values.suffix || '', width:Number(values.width),
      effectiveFrom:timestamp(values.effectiveFrom),effectiveUntil:timestamp(values.effectiveUntil) || null,
      identityFields:(values.identityFields || '').split(/\r?\n/).map(v=>v.trim()).filter(Boolean), confirmed:true};
    if (!window.confirm('确认按所填依据登记这版编码规则？保存后将保留该规则版本。')) return;
    action.run(async signal => {
      await api.request(url,{method:'POST',body,signal});
      if (signal.aborted) return;
      draft.reset();setOpen(false);resource.reload();onSaved();return '编码规则版本已登记。';
    });
  }
  return <section className="panel"><div className="section-head"><h2>存货编码规则版本</h2><button disabled={open} onClick={()=>{setOpen(true);action.clear();}}>登记规则版本</button></div>
    <Feedback action={action}/>{open && <form onSubmit={save}><fieldset disabled={action.busy}><div className="fields">{fields.map(([key,label,required,type])=><Field key={key} label={label} value={draft.values[key]} required={required} type={type} area={key==='identityFields'} onChange={v=>draft.change(key,v)}/>)}</div>
      <div className="actions"><button className="primary">保存规则版本</button><button type="button" onClick={()=>{if(draft.canDiscard()){draft.reset();setOpen(false);}}}>取消</button></div></fieldset></form>}
    {resource.data ? <Table label="存货编码规则" rows={resource.data.rows} rowKey={r=>r.ruleRef} columns={ [['规则版本','ruleRef'],['分类','categoryName'],['依据','basis'],['历史衔接依据','baselineBasis'],['生效时间','effectiveFrom'],['截止时间','effectiveUntil'],['识别属性',r=>r.identityFields.join('、')],['流水范围',r=>r.firstSerial+' 至 '+r.lastSerial]] }/> : <Loading resource={resource}/>}</section>;
}
