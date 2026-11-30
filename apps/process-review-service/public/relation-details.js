import {openDialog,closeDialog,dialogOpen} from './ui.js';
import {relationTypes} from './walk-edits.js';

export function relationDetailValues(document,relation) {
  const endpoint=reference=>{
    const matches=(document.behaviors||[]).filter(node=>node.behavior_ref===reference);
    return matches.length===1 ? matches[0].behavior_name||'材料未填写步骤名称' : `${reference||'未填写标识'}（端点待核对）`;
  };
  return {
    relationFrom:endpoint(relation.from_behavior_ref),relationTo:endpoint(relation.to_behavior_ref),
    relationType:relationTypes.find(type=>type.value===relation.relation_type)?.label||relation.relation_type||'材料未填写关系类型',
    relationCondition:relation.condition||'材料未填写流转条件'
  };
}

// Reading a full label is independent of graph layout and every editing buffer.
export function mountRelationDetails(container,document) {
  const ownerDocument=container.ownerDocument,panel=container.closest('.graph-panel');
  const button=ownerDocument.createElement('button');button.type='button';button.className='button small';
  button.textContent='展开连线说明';button.disabled=true;button.setAttribute('aria-haspopup','dialog');
  button.setAttribute('data-relation-details-button','');button.title='请先选中一条连线';
  panel?.querySelector('.graph-actions')?.append(button);
  const hint=ownerDocument.createElement('span');
  hint.textContent=' 连线说明已在图中完整显示，可拖动浏览；“全图”用于概览，“清晰阅读”恢复可读字号，双击连线可独立查看。';
  panel?.querySelector('.graph-caption')?.append(hint);
  let selected=null;
  const open=()=>{
    if(!selected||dialogOpen())return;
    openDialog({key:'walk-relation-details',userId:'read-only',title:'连线完整说明',
      description:'当前连线的起点、终点及完整流转条件。内容可选择和复制。',
      transient:true,values:relationDetailValues(document,selected),submit:'关闭',
      fields:[
        {name:'relationFrom',label:'起点步骤',type:'textarea',rows:2,readOnly:true},
        {name:'relationTo',label:'终点步骤',type:'textarea',rows:2,readOnly:true},
        {name:'relationType',label:'关系类型',readOnly:true,full:true},
        {name:'relationCondition',label:'流转条件 / 连线说明',type:'textarea',rows:10,readOnly:true,full:true}
      ],onSubmit:async()=>{}});
    ownerDocument.querySelector('#work-dialog').addEventListener('close',()=>{if(!dialogOpen()&&button.isConnected&&!button.disabled)button.focus({preventScroll:true});},{once:true});
  };
  button.addEventListener('click',open);
  return {
    select(relation){selected=relation||null;button.disabled=!selected;button.title=selected?'查看所选连线的完整说明':'请先选中一条连线';},open,
    destroy(){if(dialogOpen()&&ownerDocument.querySelector('#dialog-field-relationCondition'))closeDialog(true);button.remove();hint.remove();}
  };
}
