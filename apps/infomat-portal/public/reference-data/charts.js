// Field descriptions and aggregate rows are exported from the reviewed 9998 visualization.
const number=new Intl.NumberFormat("zh-CN");

export function fieldCaption(field) {
  return field.label && field.label!==field.name ? `${field.label}（${field.name}）` : field.name;
}

function appendFieldLabel(container, field, conditional=false) {
  const wrapper=document.createElement('div');wrapper.className='field-name';
  if(conditional){const marker=document.createElement('span');marker.textContent='†';wrapper.append(marker);}
  const copy=document.createElement('div');copy.className='field-copy';
  const chinese=document.createElement('div');chinese.className='field-chinese';chinese.textContent=field.label||field.name;copy.append(chinese);
  if(field.label&&field.label!==field.name){
    const identifier=document.createElement('div');identifier.className='field-identifier text-small text-muted';
    field.name.split(/(?=[A-Z])/).forEach((part,i)=>{if(i)identifier.append(document.createElement('wbr'));identifier.append(document.createTextNode(part));});
    copy.append(identifier);
  }
  wrapper.append(copy);wrapper.setAttribute('data-tooltip',`${fieldCaption(field)}｜${field.description}`);container.append(wrapper);
}

export function renderDistribution(container, view, dataset) {
  const namespace = 'http://www.w3.org/2000/svg';
  const create = (tag, attributes = {}) => {const node = document.createElementNS(namespace, tag);for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));return node;};
  const fillFor = fraction => `color-mix(in srgb, var(--viz-series-1, var(--blue)) ${8 + fraction * 92}%, var(--muted))`;
  const makeText = (text, attributes) => {const node=create('text',attributes);node.textContent=text;return node;};
  const periods = view.timed ? view.groups : [{label:'当前快照',records:dataset.rows,values:dataset.fields.map(f=>f.n),placeholders:dataset.fields.map(f=>f.placeholder)}];
  container.replaceChildren();
  const grid = document.createElement('div');grid.className='distribution-grid';grid.setAttribute('role','group');grid.setAttribute('aria-label','字段、最早关联日期和各时段的字段有值比例');
  for(const label of ['中文说明／原字段名','最早关联日期']){const node=document.createElement('div');node.className='text-small text-muted';node.textContent=label;grid.append(node);}
  const axisHolder=document.createElement('div');axisHolder.className='period-axis';grid.append(axisHolder);
  const lanes=[];
  for(const item of view.selected){
    appendFieldLabel(grid,item.field,item.field.conditional);
    const date=document.createElement('div');date.className='tabular-nums first-date';date.textContent=item.first||(item.field.n>0?'日期未知':'未见有值');grid.append(date);
    const holder=document.createElement('div');holder.className='period-lane';grid.append(holder);lanes.push({item,holder});
  }
  container.append(grid);
  const legend=document.createElement('div');legend.className='distribution-legend text-small';
  const caption=document.createElement('span');caption.textContent='字段有值比例';legend.append(caption);
  for(const fraction of [0,.25,.5,.75,1]){
    const entry=document.createElement('span');entry.className='legend-entry';
    const mark=document.createElement('span');mark.className='legend-mark level-'+fraction*100;
    const label=document.createElement('span');label.textContent=`${fraction*100}%`;entry.append(mark,label);legend.append(entry);
  }
  const gap=document.createElement('span');gap.textContent='— 无采集记录';legend.append(gap);container.append(legend);
  function paint(){
    const width=axisHolder.getBoundingClientRect().width;if(width<=0)return;
    const unit=width/Math.max(1,periods.length);const base=parseFloat(getComputedStyle(container).getPropertyValue('--font-size-base'))||14;
    axisHolder.replaceChildren();
    const axis=create('svg',{width:'100%',height:base*2.25,viewBox:`0 0 ${width} ${base*2.25}`,role:'img','aria-label':'时间组：'+periods.map(p=>p.label).join('、')});
    const gapSize=base*.2;
    const compact=label=>label.includes('月')?label.replace('年','.').replace('月',''):label.replace('年','');
    const stride=Math.max(1,Math.ceil(base*3.4/unit));
    const ticks=[];
    for(let i=0;i<periods.length;i+=stride){if(i===0||i<periods.length-stride)ticks.push(i);}
    if(!ticks.includes(periods.length-1))ticks.push(periods.length-1);
    axisHolder.append(axis);
    const lastLabel=makeText(compact(periods.at(-1).label),{class:'text-small'});axis.append(lastLabel);
    const reserved=lastLabel.getComputedTextLength();lastLabel.remove();let previousRight=-base;
    for(const i of ticks){
      const last=i===periods.length-1;const x=i===0?0:last?width:(i+.5)*unit;
      const tick=makeText(compact(periods[i].label),{x,y:base*1.45,'text-anchor':i===0?'start':last?'end':'middle',class:'text-small',fill:'var(--muted-foreground)'});axis.append(tick);
      const textWidth=tick.getComputedTextLength();const left=i===0?0:last?width-textWidth:x-textWidth/2;const right=left+textWidth;
      if((i!==0&&left<previousRight+base*.5)||(!last&&right>width-reserved-base*.5)){tick.remove();continue;}
      previousRight=right;
    }
    for(const {item,holder} of lanes){
      holder.replaceChildren();
      const svg=create('svg',{width:'100%',height:base*2.7,viewBox:`0 0 ${width} ${base*2.7}`,role:'img','aria-label':`${fieldCaption(item.field)}；最早关联日期 ${item.first||'未知'}；精确计数见下方展开项`});
      for(let i=0;i<periods.length;i++){
        const period=periods[i];const n=period.values[item.index];const denominator=period.records;
        const text=`${fieldCaption(item.field)}｜${period.label}｜${denominator?`${number.format(n)} / ${number.format(denominator)} 条（${new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:3}).format(n/denominator)}）`:'无采集记录'}｜最早关联日期 ${item.first||'未知'}｜SQL占位 ${number.format(period.placeholders[item.index])} 条｜${item.field.description}`;
        if(denominator){
          svg.append(create('rect',{x:i*unit+gapSize/2,y:base*.2,width:Math.max(0,unit-gapSize),height:base*2.3,rx:base*.12,fill:fillFor(n/denominator),'data-tooltip':text,'aria-label':text}));
        }else svg.append(create('line',{x1:(i+.5)*unit-base*.12,x2:(i+.5)*unit+base*.12,y1:base*1.35,y2:base*1.35,stroke:'var(--muted-foreground)','stroke-width':1,'aria-label':text,'data-tooltip':text}));
      }

      svg.setAttribute('tabindex','0');svg.setAttribute('role','group');
      const marks=[...svg.querySelectorAll('[data-tooltip]')];let selected=marks.length-1;
      const announce=mark=>{const detail=document.getElementById('selection-detail');if(detail&&mark)detail.textContent=mark.getAttribute('data-tooltip');};
      svg.addEventListener('focus',()=>announce(marks[selected]));
      svg.addEventListener('keydown',event=>{if(['ArrowLeft','ArrowRight','Home','End','Enter'].includes(event.key)){event.preventDefault();if(event.key==='ArrowLeft')selected=Math.max(0,selected-1);if(event.key==='ArrowRight')selected=Math.min(marks.length-1,selected+1);if(event.key==='Home')selected=0;if(event.key==='End')selected=marks.length-1;announce(marks[selected]);}});
      svg.addEventListener('click',event=>{const mark=event.target.closest('[data-tooltip]');if(mark){selected=marks.indexOf(mark);announce(mark);}});
      svg.addEventListener('pointerover',event=>{const mark=event.target.closest('[data-tooltip]');if(mark)announce(mark);});
      holder.append(svg);
    }
  }
  paint();
  const observer=new ResizeObserver(paint);observer.observe(axisHolder);
  return ()=>observer.disconnect();
}

export function renderExactCounts(container, view, dataset) {
  const table=document.createElement('table');table.className='table table-sm';
  const caption=document.createElement('caption');caption.textContent='当前字段页：采集记录口径的精确计数';table.append(caption);
  const head=document.createElement('thead');const heading=document.createElement('tr');
  for(const label of ['中文说明／原字段名','时间组','有值／采集记录','SQL占位','最早关联日期','全快照有值但无所选有效日期']){const th=document.createElement('th');th.scope='col';th.textContent=label;heading.append(th);}head.append(heading);table.append(head);
  const body=document.createElement('tbody');
  for(const row of view.heatmap.rows){
    const tr=document.createElement('tr');
    const fieldCell=document.createElement('td');appendFieldLabel(fieldCell,dataset.fields.find(f=>f.name===row[10]));tr.append(fieldCell);
    for(const value of [row[0],`${number.format(row[3])} / ${number.format(row[4])}`,number.format(row[7]),row[5],number.format(row[6])]){const td=document.createElement('td');td.textContent=value;tr.append(td);}body.append(tr);
  }
  table.append(body);container.replaceChildren(table);
}

export function renderFunnel(stages,container,rows) {
  stages.replaceChildren();
  for(const [label,value] of rows){
    const stage=document.createElement('div');stage.className='scope-stage';
    const caption=document.createElement('span');caption.textContent=label;
    const count=document.createElement('strong');count.textContent=value===null?'—':number.format(value);
    stage.append(caption,count);stages.append(stage);
  }
  const namespace='http://www.w3.org/2000/svg';
  function node(tag,attrs){const element=document.createElementNS(namespace,tag);for(const [key,value] of Object.entries(attrs))element.setAttribute(key,String(value));return element;}
  function paint(){
    const width=container.getBoundingClientRect().width;if(!width)return;
    const slot=width/rows.length;const first=rows[0][1];
    const svg=node('svg',{width:'100%',height:96,viewBox:`0 0 ${width} 96`,class:'funnel-svg',role:'img','aria-label':rows.map(([label,value])=>`${label} ${value===null?'未知':value+'个字段'}`).join('；')});
    for(let i=0;i<rows.length;i++){
      const value=rows[i][1];const x=i*slot;const middle=x+slot/2;
      if(value!==null&&first>0){
        const leftHeight=value/first*70;
        const next=rows[i+1]?.[1];const rightHeight=next==null?leftHeight:next/first*70;
        svg.append(node('polygon',{points:`${x},${48-leftHeight/2} ${x+slot},${48-rightHeight/2} ${x+slot},${48+rightHeight/2} ${x},${48+leftHeight/2}`,class:'funnel-ribbon',opacity:1-i*.18}));
      }
      svg.append(node('rect',{x:middle-29,y:37,width:58,height:23,rx:11,fill:'var(--bg)'}));
      const text=node('text',{x:middle,y:53,'text-anchor':'middle',class:'funnel-label'});
      text.textContent=value===null||!first?'—':new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:1}).format(value/first);
      svg.append(text);
    }
    container.replaceChildren(svg);
  }
  paint();const observer=new ResizeObserver(paint);observer.observe(container);
  return ()=>observer.disconnect();
}
