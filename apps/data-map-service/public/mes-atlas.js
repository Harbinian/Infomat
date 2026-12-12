(() => {
  'use strict';
  const ns = 'http://www.w3.org/2000/svg';
  const mainOrder = ['ACT-01','ACT-02','ACT-03','ACT-04','ACT-05','ACT-20','ACT-06','ACT-07','ACT-08','ACT-09','ACT-10','ACT-17','ACT-18','ACT-19'];
  const main = new Set(mainOrder);
  const concepts = new Map([['node:woop','OBJ-06'],['node:pinq','OBJ-07']]);
  const origin = new Set(['读取','核对','引用','回查','读取冻结证据']);
  const destination = new Set(['创建','更新']);
  const pending = value => /待|缺证/.test(value ?? '');
  const svgNode = (tag, attrs) => {
    const node = document.createElementNS(ns,tag);
    for (const [name,value] of Object.entries(attrs)) node.setAttribute(name,value);
    return node;
  };
  const html = (tag, label, attrs = {}) => {
    const node = document.createElement(tag);
    if (label) node.textContent = label;
    for (const [name,value] of Object.entries(attrs)) node.setAttribute(name,value);
    return node;
  };
  const byId = (rows, id) => rows.find(row => row.id === id);
  const lanes = [
    {title:'计划',color:'#326c82'}, {title:'检验',color:'#48734f'},
    {title:'工艺',color:'#785e8c'}, {title:'生产',color:'#996638'},
    {title:'自动执行',color:'#536c85'}, {title:'主体待确认',color:'#736d60'}
  ];
  function actorOf(row) {
    // The project assistant's four planning assignments were confirmed on 2026-12-03.
    if (row.role==='项目管理部-项目助理' && ['ACT-01','ACT-02','ACT-03','ACT-04'].includes(row.id)) return '计划';
    if (row.role==='质量管理部-检验工') return '检验';
    if (['复材车间-班组长','复材车间-操作者'].includes(row.role)) return '生产';
    if (row.role==='自动进行' || row.role?.startsWith('自动进行，')) return '自动执行';
    return '主体待确认';
  }
  const behaviorLabel=row=>row.role==='无审核' ? row.title+'（底稿标注无审核）' : row.title;

  window.mountMesAtlas = ({root, svg, queue, systems}) => {
    const model = JSON.parse(document.getElementById('md-atlas-mes').textContent);
    const params = new URLSearchParams(location.search);
    const command = root.querySelector('.atlas-command');
    const head = root.querySelector('.atlas-side');
    const holder = html('section',null,{class:'mes-atlas-panel','aria-label':'MES 用数与流程','aria-live':'polite'});
    const toggle = html('button','MES 制造执行',{type:'button','aria-pressed':'false'});
    command.insertBefore(toggle,document.getElementById('atlas-neighbours'));
    head.append(holder);
    const baseCaption = root.querySelector('[data-caption]');
    const caption = html('div',null,{class:'map-caption mes-atlas-caption','aria-live':'polite'});
    baseCaption.after(caption);
    const layer = svgNode('g',{class:'mes-atlas-layer','aria-label':'制造执行流程与勤哲对象'});
    svg.append(layer);
    layer.addEventListener('pointerdown',event=>{if(event.target.closest('[role=button],[data-mes-label]'))event.stopPropagation();});
    const baseRole = svg.getAttribute('role');
    const baseLabel=svg.getAttribute('aria-label');
    const pageTitle=root.querySelector('h1'), sourceLine=root.querySelector('.source-line');
    const atlasTitle=pageTitle.textContent, atlasSource=sourceLine.textContent;
    const legend = html('div',null,{class:'legend mes-atlas-legend'});
    legend.append(html('span','● 勤哲对象',{class:'data'}),html('span','● 业务行为',{class:'activity'}),
      html('span','┄ 待核对或需查看依据'));
    svg.parentElement.append(legend);
    const source = JSON.parse(document.getElementById('md-atlas-data').textContent);
    const activeVersion = params.get('version');
    let notice = activeVersion && activeVersion !== model.version ? '链接所指版本不可用。当前显示 ' + model.version + '。' : '';
    let enabled = params.get('mes') === '1';
    let object = notice ? null : byId(model.objects,params.get('mesObject'))?.id;
    let behavior = notice ? null : byId(model.behaviors,params.get('mesBehavior'))?.id;
    if (!notice && ((params.has('mesObject') && !object) || (params.has('mesBehavior') && !behavior))) {
      notice = '原链接的对象或行为在当前候选中不可定位。';
    }
    let expanded = params.get('branches') === '1';
    let overview = params.get('flow') === '1';
    let concept;
    const connectors = [...model.flows,...model.uses];
    let relation = !notice && byId(connectors,params.get('mesRelation'));
    let previousBehavior;
    let lastOriginal;

    function endpoints(row) {
      if (row.from) return [row.from,row.to];
      return origin.has(row.kind) ? [row.object,row.behavior] : [row.behavior,row.object];
    }
    function relationTitle(row) {
      const names=endpoints(row).map(id=>(byId(model.objects,id)||byId(model.behaviors,id)).title);
      return names.join(row.from || origin.has(row.kind) || destination.has(row.kind) ? ' → ' : ' 与 ');
    }
    function urlFor() {
      const url = new URL(location.href);
      for (const key of ['mes','mesObject','mesBehavior','mesRelation','branches','flow','version']) url.searchParams.delete(key);
      if (enabled) {
        url.searchParams.set('mes','1');
        url.searchParams.set('version',model.version);
        if (object) url.searchParams.set('mesObject',object);
        if (behavior) url.searchParams.set('mesBehavior',behavior);
        if (relation) url.searchParams.set('mesRelation',relation.id);
        if (expanded) url.searchParams.set('branches','1');
        if (overview) url.searchParams.set('flow','1');
      }
      return url;
    }

    function action(label, callback, pressed) {
      const button = html('button',label,{type:'button'});
      if (pressed !== undefined) button.setAttribute('aria-pressed',String(pressed));
      button.addEventListener('click',callback);
      return button;
    }

    function selectObject(id,step=true) {
      previousBehavior = behavior && step ? {object,behavior,overview,expanded} : null;
      object = id;
      behavior = null;
      relation = null;
      notice = '';
      sync(true,step);
    }

    function selectBehavior(id) {
      previousBehavior = null;
      behavior = id;
      relation = null;
      notice = '';
      const use = model.uses.find(row => row.behavior === id && row.object === object);
      if (!use) {
        object = null;
        overview = true;
      }
      sync();
    }

    function group(title) {
      const section = html('section');
      section.append(html('h3',title));
      holder.append(section);
      return section;
    }

    function evidence(parent, ids, title = '证据') {
      if (!ids.length) return;
      const details = html('details');
      details.append(html('summary',title));
      for (const id of new Set(ids)) {
        const row = byId(model.evidence,id);
        if (row) details.append(html('p',row.id + ' · ' + row.title + ' · ' + row.category));
      }
      parent.append(details);
    }

    function appendFieldLinks(panel, fieldRows) {
      for (const field of fieldRows) {
        const item = html('div',null,{class:'mes-atlas-field'});
        if (field.state === 'linked') {
          const url = '/trace?' + new URLSearchParams({field:field.fieldId,mesReturn:urlFor().pathname+urlFor().search});
          item.append(html('a',field.column,{href:url}));
        } else {
          item.append(html('span',field.column + ' · 字段绑定待复核'));
        }
        item.append(html('small',field.table));
        panel.append(item);
      }
    }

    function renderPanel() {
      holder.replaceChildren();
      caption.replaceChildren();
      toggle.setAttribute('aria-pressed',String(enabled));
      holder.hidden = caption.hidden = !enabled;
      if (!enabled) return;
      const selectedObject = byId(model.objects,object);
      const selectedBehavior = byId(model.behaviors,behavior);
      const count = selectedObject ? new Set(model.uses.filter(row=>row.object===object).map(row=>row.behavior)).size : 0;
      const detail = relation ? relation.kind+' · '+relation.status : selectedBehavior ? selectedBehavior.status :
        selectedObject ? '关联 '+count+' 项业务行为 · '+selectedObject.table : '点选行为查看操作角色和用数，点选箭头查看关系依据。';
      const currentTitle = relation ? relationTitle(relation) : selectedBehavior?.title || selectedObject?.title || 'MES 制造执行';
      caption.append(html('div',currentTitle,{class:'caption-title'}),
        html('p',detail,{class:'secondary'}));
      const title = html('div',null,{class:'mes-atlas-heading'});
      title.append(html('div',currentTitle,{class:'mes-atlas-title'}),action('返回系统地图',() => {enabled=false;object=null;behavior=null;relation=null;previousBehavior=null;overview=false;concept=null;sync();}));
      holder.append(title,html('p','勤哲复核候选 · ' + model.version,{class:'secondary'}));
      if (notice) holder.append(html('p',notice,{class:'mes-atlas-note',role:'status'}));
      if (!relation && concept && concept.object === object) holder.append(html('p','原图「' + concept.title + '」与当前勤哲对象按业务用途参照，映射待复核。',{class:'mes-atlas-note'}));
      const buttons = html('div',null,{class:'mes-atlas-actions'});
      buttons.append(action('候选对象',() => {object=null;behavior=null;relation=null;overview=false;concept=null;sync();},!object&&!overview),
        action('流程全貌',() => {overview=true;relation=null;sync();},overview),
        action(expanded ? '收起分支' : '展开分支',() => {expanded=!expanded;relation=null;sync();},expanded));
      holder.append(buttons);

      if (relation) {
        const panel = group('关系依据');
        panel.append(html('p',detail,{class:'mes-atlas-note'}),html('p',relation.condition || relation.note));
        evidence(panel,relation.evidence);
        for (const id of endpoints(relation)) {
          const data=byId(model.objects,id);
          const row=data || byId(model.behaviors,id);
          panel.append(action(row.title,()=>data ? selectObject(id) : selectBehavior(id)));
        }
        return;
      }
      if (previousBehavior && object && !behavior) {
        const previous=previousBehavior;
        holder.append(action('返回「'+byId(model.behaviors,previous.behavior).title+'」',()=>{
          ({object,behavior,overview,expanded}=previous);
          previousBehavior=null;
          sync();
        }));
      }
      if (behavior) {
        const row = byId(model.behaviors,behavior);
        const panel = group(row.title);
        panel.append(html('p','分层 · '+actorOf(row)),html('p','操作角色 · ' + (row.role || '待补录')),
          html('p',row.status,{class:'mes-atlas-note'}),html('p',row.action),html('p',row.next));
        for (const use of model.uses.filter(use => use.behavior === behavior)) {
          panel.append(action(use.kind + ' · ' + byId(model.objects,use.object).title,() => selectObject(use.object),use.object===object));
        }
        evidence(panel,row.evidence,'行为证据');
      }
      if (object) {
        const data = byId(model.objects,object);
        const fields = group('关键字段');
        fields.append(html('p',data.table,{class:'secondary'}));
        const entries = model.fields.filter(field => field.object === object);
        appendFieldLinks(fields,entries);
        if (!entries.length) fields.append(html('p','当前候选尚无准确字段跳转。'));
        evidence(fields,[...data.evidence,...entries.flatMap(field => field.evidence)],'字段与对象证据');
        const panel = group('对象的业务行为');
        for (const use of model.uses.filter(use => use.object === object)) {
          const item = byId(model.behaviors,use.behavior);
          panel.append(action(use.kind + ' · ' + item.title,() => selectBehavior(item.id),use.behavior===behavior));
        }
      } else if (behavior) {
        const fields = model.fields.filter(field => field.behaviors.includes(behavior));
        if (fields.length) appendFieldLinks(group('关键字段'),fields);
      } else {
        if (overview) {
          for (const lane of lanes) {
            const panel=group(lane.title);
            const choices=model.behaviors.filter(row=>actorOf(row)===lane.title && (main.has(row.id)||expanded));
            for(const row of choices) panel.append(action(behaviorLabel(row),()=>selectBehavior(row.id)));
            if(!choices.length) panel.append(html('p',model.behaviors.some(row=>actorOf(row)===lane.title)?'展开分支查看行为':'暂无已确认归属的行为',{class:'secondary'}));
          }
        } else {
          const panel=group('业务数据对象');
          for (const row of model.objects) panel.append(action(row.title,()=>selectObject(row.id)));
        }
      }
      if (behavior && ['ACT-17','ACT-18','ACT-19'].includes(behavior)) {
        const panel = group('交接证据');
        for (const row of model.handoff) {
          const item = html('details');
          item.append(html('summary',row.title + ' · ' + row.status),html('p',row.note));
          evidence(item,row.evidence,'本条依据');
          panel.append(item);
        }
      }
    }

    function sync(updateAddress = true,step=true) {
      root.dataset.mesLayer = enabled ? 'open' : 'closed';
      toggle.hidden=enabled;
      layer.style.display=enabled ? '' : 'none';
      svg.setAttribute('role',enabled ? 'group' : baseRole);
      svg.setAttribute('aria-label',enabled ? '按实施主体分层的 MES 业务流，拖动旋转，滚轮缩放。' : baseLabel);
      pageTitle.textContent=enabled ? 'MES 业务流' : atlasTitle;
      sourceLine.textContent=enabled ? '按实施主体查看业务行为与数据关系' : atlasSource;
      document.getElementById('atlas-search-open').disabled=!enabled && !systems().length;
      const url = urlFor();
      if (updateAddress && url.href !== location.href) {
        if (step && window.mapFrameAddress) window.mapFrameAddress.push(url);
        else history.replaceState(null,'',url);
      }
      renderPanel();
      document.dispatchEvent(new Event('mes-layer-change'));
      queue();
    }

    window.restoreMesSelection = url => {
      const p=url.searchParams;
      if (p.get('subject')!==(new URL(location.href)).searchParams.get('subject') ||
          (p.has('version') && p.get('version')!==model.version)) return false;
      enabled=p.get('mes')==='1';
      object=byId(model.objects,p.get('mesObject'))?.id;
      behavior=byId(model.behaviors,p.get('mesBehavior'))?.id;
      relation=byId(connectors,p.get('mesRelation'));
      overview=p.get('flow')==='1';
      expanded=p.get('branches')==='1';
      previousBehavior=null;
      notice='';
      sync(false);
      return true;
    };
    document.addEventListener('mes-locate',({detail:id}) => {
      enabled=true;
      if (byId(model.objects,id)) selectObject(id);
      else if (byId(model.behaviors,id)) selectBehavior(id);
    });
    toggle.addEventListener('click',() => {enabled=!enabled;if(enabled&&!object&&!behavior) overview=true;notice='';sync();});
    document.addEventListener('atlas-selection',() => {
      const selected = root.dataset.atlasItem;
      if (lastOriginal === selected) return;
      lastOriginal = selected;
      if (concepts.has(selected) && systems().includes('MES')) {
        const link = source.nodes.find(row => 'node:'+row.id===selected);
        const target = concepts.get(selected);
        concept = {title:link?.t,object:target};
        if (root.dataset.restoringAtlas && params.get('mes')==='1') {sync(false);return;}
        if (enabled && object === target) {
          sync(false);
          return;
        }
        enabled = true;
        overview = false;
        selectObject(target,false);
      } else if (enabled) sync(false);
    });
    root.querySelector('[data-systems]').addEventListener('change',() => sync(false));
    const color = {data:'var(--mes)',action:'var(--erp)',used:'#426f84',pending:'#9a6939'};
    function pin(group, projected, row, kind, picked, choose) {
      const x=projected.x,y=projected.y, r=picked ? 8 : 6.3;
      const label=kind==='action' ? behaviorLabel(row) : row.title;
      const target=svgNode('g',{class:'mes-atlas-pin','data-mes-node':row.id,tabindex:0,role:'button','aria-label':label,'aria-pressed':String(picked)});
      if(kind==='action') target.setAttribute('data-mes-actor',actorOf(row));
      const info=svgNode('title',{});
      info.textContent=label;
      target.append(svgNode('circle',{cx:x,cy:y,r:r+4,fill:'var(--paper)',stroke:color[kind],'stroke-width':picked?2:1}),
        svgNode('circle',{cx:x,cy:y,r,fill:kind==='data'?'url(#md-orb-MES)':'url(#md-orb-ERP)'}),info);
      target.addEventListener('click',event => {event.stopPropagation();choose(row.id);});
      target.addEventListener('keydown',event => {if([' ','Enter'].includes(event.key)){event.preventDefault();choose(row.id);}});
      group.append(target);
    }

    function draw({width,height,camera}) {
      layer.replaceChildren();
      const useRows = model.uses.filter(row => row.object === object || row.behavior === behavior);
      const selectedActions = new Set(useRows.map(row=>row.behavior));
      if (behavior) selectedActions.add(behavior);
      const showFlows = overview || selectedActions.size>0;
      const visibleActions = model.behaviors.filter(row => selectedActions.has(row.id) || overview && (expanded || main.has(row.id)));
      const visibleObjects = !object && !behavior && !overview ? model.objects :
        model.objects.filter(row => row.id===object || useRows.some(use=>use.behavior===behavior && use.object===row.id));
      const decks=visibleActions.length || overview ? lanes.map(lane=>({...lane,rows:visibleActions.filter(row=>actorOf(row)===lane.title)})) : [];
      if(visibleObjects.length) decks.push({title:'业务数据',color:'#956035',rows:visibleObjects});
      const columns=4, margin=22, left=115, usable=width-left-24;
      const tracks=deck=>Math.max(1,Math.ceil(deck.rows.length/columns));
      const trackHeight=Math.min(95,(height-2*margin-18)/decks.reduce((n,deck)=>n+tracks(deck),0));
      const yaw=camera.yaw-.23, pitch=camera.pitch*.48;
      function project(x,y,z) {
        const dx=x-width/2, dy=y-height/2;
        const depth=dx*Math.sin(yaw)+z*Math.cos(yaw);
        return {x:width/2+camera.zoom*(dx*Math.cos(yaw)-z*Math.sin(yaw)),
          y:height/2+camera.zoom*(dy*Math.cos(pitch)+depth*Math.sin(pitch))};
      }
      const positions=new Map(), occupiedDeckText=[];
      const floors=svgNode('g',{'pointer-events':'none'});
      layer.append(floors);
      let top=margin;
      for (const deck of decks) {
        const rows=tracks(deck),bottom=top+rows*trackHeight;
        const group=svgNode('g',{'data-mes-deck':deck.title});
        const corners=[[14,top,-10],[width-14,top,-10],[width-14,bottom-4,10],[14,bottom-4,10]]
          .map(([x,y,z])=>project(x,y,z));
        group.append(svgNode('polygon',{points:corners.map(p=>p.x+','+p.y).join(' '),fill:deck.color,'fill-opacity':.055,stroke:deck.color,'stroke-opacity':.22}));
        function deckText(value,x,y,size,attr) {
          const pos=project(x,y,0);
          const word=svgNode('text',{x:pos.x,y:pos.y,fill:deck.color,'font-size':size,...attr});
          word.textContent=value;
          group.append(word);
          occupiedDeckText.push({x:pos.x,y:pos.y-size,w:size*value.length,h:size+4});
        }
        deckText(deck.title,26,top+Math.min(28,trackHeight*.55),14,{'font-weight':650});
        if (!deck.rows.length) {
          const known=model.behaviors.some(row=>actorOf(row)===deck.title);
          deckText(known?'当前视图无行为':'暂无已确认归属的行为',left+12,top+trackHeight*.55,12,{});
        }
        floors.append(group);
        deck.rows.forEach((row,index)=>{
          const line=Math.floor(index/columns);
          const count=Math.min(columns,deck.rows.length-line*columns);
          const x=left+usable*((index%columns+.5)/count);
          const y=top+(line+.61)*trackHeight;
          positions.set(row.id,project(x,y,index%2 ? 5 : -5));
        });
        top=bottom;
      }
      const lines = svgNode('g',{class:'mes-atlas-links'});
      const points = svgNode('g',{});
      const words = svgNode('g',{});
      layer.append(lines,points,words);
      const nodeBounds = [];
      const names = [];
      const edgeEnds = new Set(relation ? endpoints(relation) : []);
      function curve(from,to,connector,isUse) {
        const a=positions.get(from),b=positions.get(to);
        if (!a||!b)return;
        const dx=b.x-a.x,dy=b.y-a.y,l=Math.hypot(dx,dy);
        if(l<12)return;
        const ux=dx/l,uy=dy/l;
        const end={x:b.x-13*ux,y:b.y-13*uy};
        const start={x:a.x+10*ux,y:a.y+10*uy};
        const offset=connector.kind==='循环'||connector.kind==='复入'?31:0;
        const d='M '+start.x+' '+start.y+' Q '+((a.x+b.x)/2-offset*uy)+' '+((a.y+b.y)/2+offset*ux)+' '+end.x+' '+end.y;
        const dashed=pending(connector.status) || isUse && !origin.has(connector.kind) && !destination.has(connector.kind);
        const col=dashed?color.pending:isUse?color.used:color.action;
        const path=svgNode('path',{d,fill:'none',stroke:col,'stroke-width':relation?.id===connector.id?2.5:1.55,
          'stroke-dasharray':dashed?'5 4':'','stroke-opacity':isUse?.75:.9});
        const group=svgNode('g',{'data-mes-edge':connector.id,role:'button','aria-label':relationTitle(connector)+' · '+connector.kind+' · '+connector.status,tabindex:0});
        group.append(path);
        if(!isUse || origin.has(connector.kind) || destination.has(connector.kind)){
          group.append(svgNode('path',{d:'M '+end.x+' '+end.y+' L '+(end.x-7*ux-3.5*uy)+' '+(end.y-7*uy+3.5*ux)+' L '+(end.x-7*ux+3.5*uy)+' '+(end.y-7*uy-3.5*ux)+' Z',fill:col}));
        }
        group.append(svgNode('path',{d,fill:'none',stroke:'transparent','stroke-width':9,'pointer-events':'stroke'}));
        const inspect = () => {relation=connector;previousBehavior=null;sync();};
        group.addEventListener('click',event=>{event.stopPropagation();inspect();});
        group.addEventListener('keydown',event=>{if([' ','Enter'].includes(event.key)){event.preventDefault();inspect();}});
        lines.append(group);
      }
      if (showFlows) for (const row of model.flows) curve(row.from,row.to,row,false);
      for (const use of useRows) {
        if (origin.has(use.kind)) curve(use.object,use.behavior,use,true);
        else curve(use.behavior,use.object,use,true);
      }
      for(const [rows,kind,selected,choose] of [[visibleObjects,'data',object,selectObject],[visibleActions,'action',behavior,selectBehavior]]){
        for(const row of rows){
          const p=positions.get(row.id);
          if(p.x<12||p.x>width-12||p.y<12||p.y>height-12)continue;
          const picked=relation ? edgeEnds.has(row.id) : row.id===selected;
          pin(points,p,row,kind,picked,choose);
          nodeBounds.push({x:p.x-10,y:p.y-10,w:20,h:20});
          names.push({p,row,kind,selected:picked,choose});
        }
      }
      const occupied=[...nodeBounds,...occupiedDeckText];
      const allNames=root.querySelector('[data-show-names]').checked;
      const adjacent=new Set(relation ? edgeEnds :
        useRows.filter(use=>behavior ? use.behavior===behavior : use.object===object).flatMap(use=>[use.behavior,use.object]));
      function priority(item) {
        if (relation && adjacent.has(item.row.id)) return 4;
        if (item.row.id===behavior) return 3;
        if (item.selected) return 2;
        return adjacent.has(item.row.id) ? 1 : 0;
      }
      for(const item of names.sort((a,b)=>priority(b)-priority(a))){
        const {p,row,kind,selected,choose}=item;
        if (!allNames && !priority(item)) continue;
        const label=svgNode('text',{class:'mes-atlas-label '+kind+(selected?' selected':''),'data-mes-label':row.id});
        label.textContent=kind==='action' ? behaviorLabel(row) : row.title;
        words.append(label);
        const w=label.getComputedTextLength(),h=16;
        const spots=[[p.x+12,p.y-5],[p.x-w-12,p.y-5],[p.x-w/2,p.y+24],[p.x-w/2,p.y-16]];
        const fits=([x,y])=>x>=3&&x+w<width-4&&y-h>3&&y<height-15&&
          occupied.every(b=>x+w+3<b.x || x-3>b.x+b.w || y+3<b.y || y-h>b.y+b.h);
        let slot=spots.find(fits);
        if (!slot) {
          // Locate the nearest free caption space and keep its connection to the pin visible.
          let best=Infinity;
          for(let y=h+5;y<height-15;y+=h+7) for(let x=5;x+w<width-4;x+=18) {
            const distance=Math.hypot(x+w/2-p.x,y-h/2-p.y);
            if(distance<best && fits([x,y])) {best=distance;slot=[x,y];}
          }
          if(slot) {
            const [x,y]=slot;
            lines.append(svgNode('line',{x1:p.x,y1:p.y,x2:Math.max(x,Math.min(x+w,p.x)),
              y2:Math.max(y-h,Math.min(y,p.y)),stroke:color[kind],'stroke-width':0.8,'stroke-opacity':0.6,'pointer-events':'none'}));
          }
        }
        if(!slot){label.remove();continue;}
        const [x,y]=slot;
        label.setAttribute('x',x);
        label.setAttribute('y',y);
        label.addEventListener('click',event=>{event.stopPropagation();choose(row.id);});
        occupied.push({x,y:y-h,w,h:h+3});
      }
      root.dataset.mesObjectCount=String(visibleObjects.length);
      root.dataset.mesBehaviorCount=String(visibleActions.length);
    }

    sync(false);
    return {draw};
  };
})();
