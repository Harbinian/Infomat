import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, ReviewError } from '../data-lineage-review-service/store.mjs';

export const atlasDigest = 'e8feaa790e8d3333c4a96c6f88c22b517ba14a4a54049e2f434024e25d450976';
const defaultSource = fileURLToPath(new URL('../../artifacts/data-map-service/source/desktop-atlas-20261128.html', import.meta.url));
const examplePath = '/atlas/examples/material';
const isExampleItem = id => /^(?:case|case-edge):/.test(id || '');
export function atlasRedirect(url) {
  if (!['/', '/atlas', examplePath].includes(url.pathname)) return null;
  const subject=url.searchParams.get('subject');
  const example=subject ? isExampleItem(subject) : url.pathname===examplePath || url.searchParams.get('view')==='life';
  return example !== (url.pathname===examplePath) ? (example?examplePath:'/atlas')+url.search : null;
}
const assets = new Map();
const verbs = new Map([['evidence', '补充依据'], ['question', '登记待核问题'], ['decision', '记录核对结论']]);
let snapshot;
let archive;

function bytes(file) { return readFileSync(new URL(file, import.meta.url)); }

function insertOnce(text, anchor, extra) {
  if (text.indexOf(anchor) < 0 || text.indexOf(anchor) !== text.lastIndexOf(anchor)) throw new Error('地图适配位置未唯一定位');
  return text.replace(anchor, () => extra);
}

function readAtlas(mesModel) {
  if (snapshot) return snapshot;
  const source = readFileSync(process.env.DATA_MAP_ATLAS_PATH || defaultSource);
  if (createHash('sha256').update(source).digest('hex') !== atlasDigest) throw new Error('地图版本与核对的来源不一致');
  let page = source.toString('utf8');
  page=insertOnce(page,'<head>','<head><script src="/view-bridge.js"></script>\n  <meta name="description" content="在三维数据地图中查询对象、字段与流转关系，办理治理事项，查阅用友、勤哲与KFU专题。">');
  const model = JSON.parse(page.match(/<script type="application\/json" id="md-atlas-data">([\s\S]+?)<\/script>/)[1]);
  const example = JSON.parse(page.match(/<script type="application\/json" id="lc-case-data">([\s\S]+?)<\/script>/)[1]);
  const items = new Map();
  const itemLayers = new Map();
  const details = new Map();
  const relations = [];
  function add(id, label, kind, description, terms = [], layers) {
    if (items.has(id)) throw new Error('地图对象定位重复');
    items.set(id, {id, label, kind, description, search: [id,label,kind,description,...terms].join(' ').toLowerCase()});
    if (layers) itemLayers.set(id,layers);
  }
  const nodes = new Map(model.nodes.map(n => [n.id,n]));
  for (const n of model.nodes) {
    const layers=[n.sys];
    add('node:'+n.id, n.t, '对象', n.sys+' · '+n.step, [n.desc,n.note],layers);
    details.set('node:'+n.id,{system:n.sys,description:n.desc,reviewNote:n.note,fields:n.f.map((name,i)=>({id:'field:'+n.id+':'+i,name}))});
    n.f.forEach((field,index) => add('field:'+n.id+':'+index, field, '字段条目', n.sys+' · '+n.t, [n.id],layers));
  }
  for (const e of model.edges) {
    const label = nodes.get(e.s).t+' → '+nodes.get(e.t).t;
    add('edge:'+e.id,label,'对象关系',e.id+' · '+e.type+' · '+e.label,[e.s,e.t],[nodes.get(e.s).sys,nodes.get(e.t).sys]);
    relations.push({id:'edge:'+e.id,from:'node:'+e.s,to:'node:'+e.t,type:e.type,label:e.label});
  }
  const inline = Array.from(page.matchAll(/<script>([\s\S]*?)<\/script>/g), m => m[1]);
  if (inline.length !== 2) throw new Error('地图脚本结构已变化');
  const [atlas,life] = inline;
  const recordText = life.slice(life.indexOf('const records = {'),life.indexOf('const stages='));
  const steps = new Map();
  for (const m of recordText.matchAll(/^\s{2}(\w+): \{\s*title:'([^']+)',stage:'([^']+)',status:'([^']+)',state:'([^']+)'/gm)) {
    steps.set(m[1], m[2]);
    const descriptors = [example.u8.code, example.u8.material, example.u8.specification];
    if (m[1] === 'request' || m[1] === 'line') descriptors.push(example.request.request_no, example.request.line_id);
    if (m[1] === 'hyms') descriptors.push(example.hyms.id,example.hyms.material_id);
    add('case:'+m[1],m[2],'生命周期环节',m[3]+' · '+m[5],descriptors);
    details.set('case:'+m[1],{stage:m[3],sourceStatus:m[5]});
  }
  const linkRows = [];
  for (const m of life.matchAll(/\{a:'(\w+)',b:'(\w+)',label:'([^']+)',kind:'([^']+)',status:'(\w+)'/g)) {
    if (!steps.has(m[1]) || !steps.has(m[2])) throw new Error('生命周期端点缺失');
    linkRows.push([m[1], m[2]]);
    add('case-edge:'+m[1]+':'+m[2], m[3], '生命周期关系', steps.get(m[1])+' → '+steps.get(m[2]),[example.u8.code,m[4]]);
    relations.push({id:'case-edge:'+m[1]+':'+m[2],from:'case:'+m[1],to:'case:'+m[2],type:m[4],label:m[3],sourceStatus:{known:'记录可核',part:'仅有留痕',missing:'本笔待核'}[m[5]]});
  }
  if (steps.size !== 9 || linkRows.length !== 7) throw new Error('生命周期索引与来源不一致');

  // The adapters expose selection events inside the two original renderers, including pointer and keyboard selections.
  let script = insertOnce(atlas,'function renderPanel(){',
    "function publish(key){root.dataset.atlasItem=key;root.dispatchEvent(new Event('atlas-selection',{bubbles:true}))}\n function renderPanel(field){\n publish(field || (state.key?(node.has(state.key)?'node:':'edge:')+state.key:''));");
  script = insertOnce(script,"const data=JSON.parse(get('#md-atlas-data').textContent);",
    "const sourceData=JSON.parse(get('#md-atlas-data').textContent);\n let data=sourceData;");
  script = insertOnce(script,'const node=new Map','let node=new Map');
  const legend="for(const sys of data.systems){const span=elem('span');span.append(dot(sys),document.createTextNode(sys));get('[data-systems]').append(span)}";
  script = insertOnce(script,legend,"if(get('.atlas-work').hidden){"+legend+"}else{\n"+bytes('./public/atlas-layers.js').toString('utf8')+"\n}");
  script = insertOnce(script,'projected=samples.map(', 'projected=samples.filter(sample=>edge.has(sample.e.id)).map(');
  script = insertOnce(script,'if(!count)host.append(', 'if(!count && data.systems.length)host.append(');
  script = insertOnce(script,'if(best)return [best];',
    "if(best)return [best];\n   const target=document.elementFromPoint(ev.clientX,ev.clientY);\n   const name=target?.closest('[data-object-name]')?.dataset.objectName;\n   if(node.has(name))return [name];\n   const annotation=target?.closest('[data-annotation]')?.dataset.annotation;\n   if(edge.has(annotation))return [annotation];");
  script = insertOnce(script,'if(!drag)return;const moved=drag.moved;enddrag();',
    'if(!drag||ev.button!==0)return;const moved=drag.moved||Math.hypot(ev.clientX-drag.x,ev.clientY-drag.y)>=4;enddrag();');
  script = insertOnce(script,'const all=optionsAt(ev);if(all.length)choose(all[0],all.slice(1).map(id=>edge.get(id)).filter(Boolean));',
    'const all=optionsAt(ev);if(all.length)choose(all[0],all.slice(1).map(id=>edge.get(id)).filter(Boolean));else if(state.key)index(state.tab);');
  const lifecycleButton = script.match(/if\(n\.id==='mat'\)head\.append\(button\('查看 \d+ 的生命周期','lcOpen','yes','lc-context-link'\)\);/g);
  if (lifecycleButton?.length !== 1) throw new Error('地图适配位置未唯一定位');
  script = insertOnce(script,lifecycleButton[0],'');
  script = insertOnce(script,"n.f.forEach(f=>list.append(elem('li',f)))",
    "n.f.forEach((f,i)=>{const li=elem('li');li.append(button(f,'atlasField','field:'+n.id+':'+i));list.append(li)})");
  script = insertOnce(script,'function zoom(mult){',
    "document.addEventListener('atlas-locate',({detail:id})=>{const [kind,key,index]=id.split(':');if(!['field','edge','node'].includes(kind)||!(kind==='edge'?edge:node).has(key))return;choose(key);if(kind==='field'){const entry=pane.querySelectorAll('[data-atlas-field]')[Number(index)];if(entry){entry.setAttribute('aria-current','true');entry.scrollIntoView({block:'nearest'});publish(id)}}});\n function zoom(mult){");
  script = insertOnce(script,' function draw(){',bytes('./public/atlas-names.js').toString('utf8')+
    "\n const nameControl=get('[data-show-names]');\n nameControl?.addEventListener('change',queue);\n function draw(){");
  const pointLabels=script.match(/   for\(const id of wanted\)\{[\s\S]*?\n   \}\n(?=   if\(focus\)\{)/);
  if (!pointLabels) throw new Error('地图名称绘制位置无法定位');
  script = insertOnce(script,pointLabels[0],
    '   const drawNames=()=>drawObjectNames({dots,wanted,all:nameControl?.checked,selected:state.key,relatedIds:near,edge:focus,occupied,width:W,height:H,labels,textCtx,make:S});\n');
  script = insertOnce(script,'if(anchor.x<0||anchor.x>W||anchor.y<0||anchor.y>H)return;',
    'if(anchor.x<0||anchor.x>W||anchor.y<0||anchor.y>H)return drawNames();');
  // Reserve the selected relationship's annotation before placing object names.
  script = insertOnce(script,'g.append(text);labels.append(g);\n   }',
    'g.append(text);labels.append(g);occupied.push({x,y,w:width,h:height});\n   }\n   drawNames();');
  if (mesModel) {
    script=insertOnce(script," const textCtx=document.createElement('canvas').getContext('2d');",
      " const mesLayer=window.mountMesAtlas?.({root,svg,queue,systems:()=>data.systems});\n const textCtx=document.createElement('canvas').getContext('2d');");
    script=insertOnce(script,'   const focus=edge.get(state.key)',
      "   if(root.dataset.mesLayer==='open'){dots=[];projected=[];mesLayer.draw({width:W,height:H,camera:state});return;}\n   const focus=edge.get(state.key)");
    script=insertOnce(script,'   const all=optionsAt(ev);',
      "   if(root.dataset.mesLayer==='open')return;\n   const all=optionsAt(ev);");
  }
  let lifecycle = insertOnce(life,'function update(){',
    "function publish(){const e=links[activeLink];root.dataset.lifeItem=e?'case-edge:'+e.a+':'+e.b:'case:'+chosen;root.dispatchEvent(new Event('atlas-selection',{bubbles:true}))}\nfunction update(){publish();");
  lifecycle = insertOnce(lifecycle,"openView(s.caseView==='atlas'?'atlas':'life',false);","openView('life',false);");
  lifecycle = insertOnce(lifecycle,"if(view==='life')update();if(save)remember();",
    "if(view==='life')update();else publish();if(save)remember();");
  lifecycle = insertOnce(lifecycle,'function restoreCase(saved){',
    "document.addEventListener('atlas-locate',({detail:id})=>{const [kind,a,b]=id.split(':');if(kind==='case')choose(a);if(kind==='case-edge'){const i=links.findIndex(e=>e.a===a&&e.b===b);if(i>=0)choose(b,i)}});\nfunction restoreCase(saved){");
  assets.set('/atlas/source-atlas.js',script);
  assets.set('/atlas/source-life.js',lifecycle);
  assets.set('/atlas-ui.js',bytes('./public/atlas-ui.js'));
  assets.set('/atlas-ui.css',bytes('./public/atlas-ui.css'));
  let index=0;
  page=page.replace(/<script>[\s\S]*?<\/script>/g,()=>'<script src="/atlas/source-'+(['atlas','life'][index++])+'.js"></script>');
  page=page.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i,'');
  page=insertOnce(page,'</head>','<link rel="stylesheet" href="/workspace.css"><script defer src="/workspace.js"></script></head>');
  page=insertOnce(page,'<body>','<body data-map-view="atlas"><main id="atlas-main">');
  page=insertOnce(page,'<section id="case-life"', bytes('./public/atlas-controls.html').toString()+'\n<section id="case-life"');
  page=insertOnce(page,'</body>','</main><link rel="stylesheet" href="/atlas-ui.css"><script defer src="/atlas-ui.js"></script></body>');
  const switcher=page.match(/<nav class="atlas-switch"[^>]*>[\s\S]*?<\/nav>/)[0];
  const examplePage=insertOnce(page,switcher,'<nav class="atlas-switch"><a href="/atlas">返回三维数据地图</a></nav>')
    .replace('data-map-view="atlas"', 'data-map-view="atlas" data-atlas-scope="example"')
    .replace('<h1>三维数据地图</h1>', '<h1>物料生命周期范例</h1>')
    .replace('<title>三维数据地图 · 数据架构与流转关系</title>', '<title>物料生命周期范例 · 三维数据地图</title>')
    .replace('<div class="atlas-work">','<div class="atlas-work" hidden>')
    .replace('<option>对象</option><option>字段条目</option><option>对象关系</option>', '')
    .replaceAll('查询地图','查询本范例');
  // Serve the general map without the case record, case payload, or case bootstrap script.
  const caseStart=page.indexOf('<section id="case-life"');
  const mapStart=page.indexOf('<div class="atlas-work">',caseStart);
  if (caseStart<0 || mapStart<caseStart) throw new Error('通用地图与范例的内容位置无法定位。');
  page=insertOnce(page.slice(0,caseStart)+page.slice(mapStart),switcher,'')
    .replace(/<script type="application\/json" id="lc-case-data">[\s\S]*?<\/script>/,'')
    .replace('<script src="/atlas/source-life.js"></script>','')
    .replace('<section id="md-atlas"', '<section id="md-atlas" data-display="atlas"')
    .replace('<option>生命周期环节</option><option>生命周期关系</option>','')
    .replace('对象、字段、连线编号、单据号或生命周期环节','对象、字段、系统或连线编号');
  page=insertOnce(page,'<div class="camera-tools">','<div class="camera-tools"><label class="object-names-control"><input type="checkbox" data-show-names checked>显示全部名称</label>');
  page=insertOnce(page,'<div class="space">','<div class="space"><p class="layer-empty" data-layer-empty role="status" hidden>勾选上方任一系统层以显示地图。</p>');
  const mesItems=[];
  if (mesModel) {
    for (const [rows,kind] of [[mesModel.objects,'勤哲候选对象'],[mesModel.behaviors,'MES 业务行为']]) {
      for (const row of rows) {
        const description=row.table || row.role || '操作角色待补录';
        const id='mes:'+row.id;
        mesItems.push({id,label:row.title,kind,description,search:[row.id,row.title,kind,description].join(' ').toLowerCase()});
        itemLayers.set(id,['MES']);
      }
    }
    page=page.replace('<option>对象关系</option>','<option>对象关系</option><option>勤哲候选对象</option><option>MES 业务行为</option>')
      .replace('placeholder="对象、字段、系统或连线编号"','placeholder="对象、字段、业务行为或连线编号"');
    const payload=JSON.stringify(mesModel).replaceAll('<','\\u003c');
    page=insertOnce(page,'<script src="/atlas/source-atlas.js"></script>',
      '<script type="application/json" id="md-atlas-mes">'+payload+'</script>'+
      '<script src="/atlas/mes-coupling.js"></script><script src="/atlas/source-atlas.js"></script>');
    assets.set('/atlas/mes-coupling.js',bytes('./public/mes-atlas.js'));
  }
  snapshot={items,mesItems,itemLayers,systems:model.systems,details,relations,page,examplePage,source:model.source};
  return snapshot;
}

const policy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
function send(req,res,status,type,content,extra={}) {
  res.writeHead(status,{'Content-Type':type,'Content-Security-Policy':policy,'X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin','Cache-Control':'no-store',...extra});
  res.end(req.method==='HEAD' ? undefined : content);
}
function json(req,res,status,value,headers) { send(req,res,status,'application/json; charset=utf-8',JSON.stringify(value),headers); }
function selectedLayerFilter(snap,params) {
  if (!params.has('systems')) return () => true;
  const selected=new Set(params.get('systems').split(',').filter(Boolean));
  if ([...selected].some(system=>!snap.systems.includes(system))) throw new ReviewError(400,'所选系统层不存在。');
  return id=>snap.itemLayers.get(id)?.every(system=>selected.has(system)) ?? false;
}
async function readSubmission(req) {
  if (req.headers.origin !== 'http://'+req.headers.host && req.headers.origin !== 'https://'+req.headers.host) throw new ReviewError(403,'请从当前地图保存。');
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new ReviewError(415,'提交内容应为 JSON。');
  let length=0; const parts=[];
  for await (const part of req) { length+=part.length; if(length>32768) throw new ReviewError(413,'记录内容过长。');parts.push(part); }
  let body;try {body=JSON.parse(Buffer.concat(parts).toString('utf8'));} catch {throw new ReviewError(400,'提交内容无法读取。');}
  if (!body || body.digest!==atlasDigest) throw new ReviewError(409,'地图版本已改变，请核对来源后再保存。');
  if (!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<0||typeof body.submissionId!=='string'||!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(body.submissionId)) throw new ReviewError(400,'记录版本或提交编号无效。');
  if (!verbs.has(body.action)) throw new ReviewError(400,'请选择治理动作。');
  for (const [key,max] of [['reviewer',100],['note',3000],['evidence',3000]]) {
    if (typeof body[key]!=='string'||body[key].length>max) throw new ReviewError(400,'填写内容超过限制或格式无效。');
    body[key]=body[key].trim();
  }
  if (!body.reviewer||!body.note) throw new ReviewError(400,'请填写记录人和具体内容。');
  if (body.action!=='question'&&!body.evidence) throw new ReviewError(400,'请写明可复核的材料或记录位置。');
  return body;
}

export async function handleAtlas(req,res,url,dataDir,mesModel) {
  const p=url.pathname;
  if (!['/','/atlas',examplePath,'/atlas-ui.js','/atlas-ui.css','/atlas/source-atlas.js','/atlas/source-life.js','/atlas/mes-coupling.js'].includes(p)&&!p.startsWith('/api/atlas/')) return false;
  try {
    const snap=readAtlas(mesModel);
    const reading=['GET','HEAD'].includes(req.method);
    if (!reading && !(req.method==='POST' && p==='/api/atlas/reviews')) throw new ReviewError(405,'此入口不支持该操作。');
    if (p==='/'||p==='/atlas'||p===examplePath) {
      const redirect=atlasRedirect(url);
      if (redirect) send(req,res,302,'text/plain; charset=utf-8','',{Location:redirect});
      else send(req,res,200,'text/html; charset=utf-8',p===examplePath?snap.examplePage:snap.page);
    }
    else if (assets.has(p)) send(req,res,200,p.endsWith('css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8',assets.get(p));
    else if (p==='/api/atlas/search') {
      const q=(url.searchParams.get('q') || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
      const kind=url.searchParams.get('kind');
      const scope=url.searchParams.get('scope');
      if(scope && !['model','example','mes'].includes(scope)) throw new ReviewError(400,'查询范围无效。');
      const inLayers=selectedLayerFilter(snap,url.searchParams);
      const candidates=scope==='mes' ? snap.mesItems : [...snap.items.values(),...snap.mesItems];
      const matches=candidates.filter(item=>inLayers(item.id)&&(!scope || isExampleItem(item.id)===(scope==='example'))&&(!kind||item.kind===kind)&&q.every(word=>item.search.includes(word)));
      const offset=Math.min(matches.length,Math.max(0,Number.parseInt(url.searchParams.get('offset'),10)||0));
      json(req,res,200,{digest:atlasDigest,total:matches.length,offset,items:matches.slice(offset,offset+50).map(({search,...row})=>row)});
    } else if (p==='/api/atlas/item') {
      const id=url.searchParams.get('subject'), item=snap.items.get(id);
      if(!item) throw new ReviewError(404,'当前地图中没有这个对象或关系。');
      const direction=url.searchParams.get('direction') || 'both';
      if(!['upstream','downstream','both'].includes(direction)) throw new ReviewError(400,'请选择上游、下游或双向。');
      const parent=id.startsWith('field:')?'node:'+id.split(':')[1]:null;
      const target=parent || id;
      const inLayers=selectedLayerFilter(snap,url.searchParams);
      const adjacent=snap.relations.filter(r=>inLayers(r.id) && (r.id===id || (direction!=='downstream' && r.to===target) || (direction!=='upstream' && r.from===target)));
      const {search,...subject}=item;
      json(req,res,200,{digest:atlasDigest,source:snap.source,subject,details:snap.details.get(id)||{},parent,
        relations:adjacent.map(r=>({...r,fromLabel:snap.items.get(r.from).label,toLabel:snap.items.get(r.to).label}))});
    } else if (p==='/api/atlas/reviews' || p==='/api/atlas/export') {
      archive ??=new Store(path.join(dataDir,'desktop-atlas'),{catalog:{source:snap.source,digest:atlasDigest,subjects:[...snap.items.keys()]},digest:atlasDigest});
      if (p==='/api/atlas/export') json(req,res,200,{format:'desktop-atlas-reviews-v1',digest:atlasDigest,source:snap.source,history:archive.exportRecords()},{'Content-Disposition':'attachment; filename="atlas-governance.json"'});
      else {
        const id=url.searchParams.get('subject');
        const item=snap.items.get(id);
        if(!item) throw new ReviewError(404,'当前地图中没有这个对象或关系。');
        if(reading) json(req,res,200,{digest:atlasDigest,subject:id,label:item.label,kind:item.kind,source:snap.source,history:archive.history(id)});
        else {
          const b=await readSubmission(req);
          const record={subject:id,label:item.label,kind:item.kind,action:b.action,reviewer:b.reviewer,note:b.note,evidence:b.evidence};
          json(req,res,200,{review:archive.save(id,{expectedVersion:b.expectedVersion,submissionId:b.submissionId,record})});
        }
      }
    } else throw new ReviewError(404,'地图接口不存在。');
  } catch(error) {
    if(!(error instanceof ReviewError)) console.error('Desktop atlas unavailable:',error.message);
    json(req,res,error instanceof ReviewError?error.status:503,{message:error instanceof ReviewError?error.message:'地图或治理存储暂不可用，请核对已登记的快照和本地目录。'});
  }
  return true;
}
