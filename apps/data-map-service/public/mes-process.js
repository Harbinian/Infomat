const byId = id => document.getElementById(id);
const element = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const button = (title, action, pressed) => {
  const control = element('button',title);
  control.type = 'button';
  if (pressed !== undefined) control.setAttribute('aria-pressed',String(pressed));
  control.addEventListener('click',action);
  return control;
};
const link = (title, href) => {
  const anchor = element('a',title);
  anchor.href = href;
  return anchor;
};
const list = (parent, records) => {
  const ul = element('ul');
  for (const entry of records) {
    const li = element('li');
    li.append(entry);
    ul.append(li);
  }
  parent.append(ul);
};
const reference = (name, text) => {
  const group = element('div');
  group.append(element('strong',name), element('small',text));
  return group;
};
const detail = byId('mes-detail');
const viewport = byId('mes-world');
const note = byId('mes-message');
const branches = byId('mes-branches');
const index = byId('mes-index');
const cameraIds = ['mes-zoom-out','mes-zoom-in','mes-reset','mes-focus'];
const path = '/mes-process';
const parameters = new URLSearchParams(location.search);
let model, scene, mainSteps;
let visible = !window.frameElement?.hidden;
let state = {behavior:null, object:null, edge:null, tracing:false, branches:parameters.get('branches') === '1'};

const behaviorAt = id => model.behaviors.find(row => row.id === id);
const objectAt = id => model.objects.find(row => row.id === id);
const edgeAt = id => model.flows.find(row => row.id === id);
const isAvailable = () => viewport.dataset.scene === 'three';

function message(value, nextUrl) {
  note.hidden = !value;
  note.textContent = value;
  if (nextUrl) note.append(' ',link('打开当前版本',nextUrl));
}

function fieldsFor(behavior, object) {
  return model.fields.filter(row => row.behaviors.includes(behavior) && (!object || row.object === object));
}

function urlFor(current = state) {
  const params = new URLSearchParams({version:model.version});
  if (current.behavior) params.set('behavior',current.behavior);
  if (current.object) params.set('object',current.object);
  if (current.tracing) params.set('trace','1');
  if (current.branches) params.set('branches','1');
  if (current.edge) params.set('edge',current.edge);
  return path + '?' + params;
}

function rows(parent, data) {
  const dl = element('dl');
  for (const [key,value] of data) {
    if (!value) continue;
    dl.append(element('dt',key),element('dd',value));
  }
  parent.append(dl);
}

function evidence(parent, ids, title = '证据索引') {
  const records = [...new Set(ids)].map(id => model.evidence.find(row => row.id === id)).filter(Boolean);
  if (!records.length) return;
  const panel = element('details');
  panel.append(element('summary',title));
  list(panel,records.map(row => reference(row.id + ' · ' + row.title, [row.category,row.note].filter(Boolean).join(' · '))));
  parent.append(panel);
}

const bindingState = {
  missing:'现有字段目录未找到可跳转字段', ambiguous:'存在多个物理字段匹配',
  directory_changed:'字段目录版本或身份变化，待复核'
};

function fieldLinks(panel, subset) {
  if (!subset.length) return;
  panel.append(element('h3','关键字段'));
  list(panel,subset.map(row => {
    const wrapper = element('div');
    const caption = row.table.slice(row.table.indexOf('.') + 1) + ' · ' + row.column;
    if (row.state === 'linked') {
      wrapper.append(link(row.column,'/trace?' + new URLSearchParams({field:row.fieldId,mesReturn:urlFor()})));
    } else {
      wrapper.append(element('strong',row.column),element('small',bindingState[row.state]));
    }
    wrapper.append(element('small',caption + ' · ' + row.evidence.join('、')));
    return wrapper;
  }));
}

function selectStep(id, kind = 'behavior') {
  if (kind === 'object') setState({object:id,edge:null,tracing:false});
  else if (kind === 'edge') setState({edge:id,behavior:edgeAt(id).from,object:null,tracing:false});
  else setState({behavior:id,object:null,edge:null,tracing:false});
}

function renderDetail() {
  detail.replaceChildren();
  if (!state.behavior) {
    detail.append(element('h2','选择一个业务行为'),
      element('p','在图中点选行为，查看它使用的数据、适用条件和证据。'));
    const guide = element('section');
    guide.append(element('h3','从业务行为查数据'));
    list(guide,[
      button('普通工序检验',() => selectStep('ACT-09')),
      button('内部完工',() => selectStep('ACT-17')),
      button('对端接收与交接',() => selectStep('ACT-19'))
    ]);
    detail.append(guide);
    return;
  }

  const selected = behaviorAt(state.behavior);
  detail.append(element('h2',selected.title),element('p',selected.status,'mes-status'));
  rows(detail,[['行为编号',selected.id],['操作角色',selected.role || '待补录'],
    ['触发方式',selected.trigger],['完成信号',selected.outcome]]);

  const uses = model.uses.filter(row => row.behavior === state.behavior);
  const objectPanel = element('section');
  objectPanel.append(element('h3','涉及的数据对象'));
  list(objectPanel,uses.map(use => {
    const row = element('div',null,'mes-object-row');
    row.append(button(objectAt(use.object).title,() => selectStep(use.object,'object'),state.object === use.object),
      element('span',use.kind));
    return row;
  }));
  detail.append(objectPanel);
  renderObjects(uses);
  renderRoutes(selected);
  const conditions = element('details');
  conditions.append(element('summary','前置条件与实际变化'));
  rows(conditions,[['前置条件',selected.prerequisite],['输入',selected.input],['动作',selected.action],
    ['后续走向',selected.next],['适用范围',selected.scope]]);
  detail.append(conditions);

  if (['ACT-17','ACT-18','ACT-19'].includes(selected.id)) {
    const handoff = element('details');
    handoff.open = selected.id === 'ACT-19';
    handoff.append(element('summary','交接取证'));
    list(handoff,model.handoff.map(row => {
      const entry = reference(row.title + ' · ' + row.status,row.note);
      evidence(entry,row.evidence,'本条依据');
      return entry;
    }));
    detail.append(handoff);
  }
  evidence(detail,[...selected.evidence,...uses.flatMap(row => row.evidence),...fieldsFor(selected.id,state.object).flatMap(row => row.evidence)]);
}

function renderObjects(uses) {
  if (!state.object) {
    fieldLinks(detail, fieldsFor(state.behavior));
    return;
  }
  const object = objectAt(state.object);
  const panel = element('section',null,'mes-data-box');
  panel.append(element('h3',object.title));
  const relevant = uses.filter(row => row.object === object.id);
  for (const row of relevant) {
    panel.append(element('p',row.kind + ' · ' + row.note));
  }
  panel.append(element('p',object.table + ' · ' + object.grain));
  panel.append(button(state.tracing ? '退出对象追踪' : '沿流程追踪',() => setState({tracing:!state.tracing}),state.tracing));
  fieldLinks(panel,fieldsFor(state.behavior,object.id));
  if (state.tracing) {
    const otherUses = model.uses.filter(row => row.object === object.id);
    panel.append(element('h3','关联行为（' + new Set(otherUses.map(row => row.behavior)).size + '）'));
    list(panel,otherUses.map(row => {
      const block = element('div');
      block.append(button(behaviorAt(row.behavior).title,() => setState({behavior:row.behavior,edge:null})),
        element('small',row.kind + ' · ' + row.status));
      return block;
    }));
  }
  evidence(panel,object.evidence,'对象依据');
  detail.append(panel);
}

function renderRoutes(selected) {
  const outgoing = model.flows.filter(row => row.from === selected.id);
  const incoming = model.flows.filter(row => row.to === selected.id);
  if (state.edge) {
    const edge = edgeAt(state.edge);
    const panel = element('section');
    panel.append(element('h3',edge.kind + '关系'),element('p',edge.status,'mes-status'),element('p',edge.condition),
      button('定位后续行为',() => selectStep(edge.to)));
    evidence(panel,edge.evidence,'关系依据');
    detail.append(panel);
  }
  const nav = element('details');
  nav.append(element('summary','前序与下一步'));
  list(nav,[...outgoing,...incoming].map(row => {
    const target = row.from === selected.id ? row.to : row.from;
    const block = element('div');
    block.append(button((row.from === selected.id ? '后续 · ' : '前序 · ') + behaviorAt(target).title,() => selectStep(target)),
      element('small',row.kind + ' · ' + row.status + ' · ' + row.condition));
    return block;
  }));
  detail.append(nav);
}

function renderIndex() {
  const list = byId('mes-step-list');
  list.replaceChildren(...model.behaviors
    .filter(row => !mainSteps || !isAvailable() || mainSteps.has(row.id) || state.branches || state.behavior === row.id ||
      state.tracing && model.uses.some(use => use.object === state.object && use.behavior === row.id))
    .map(row => button(row.title,() => {
      selectStep(row.id);
      if (isAvailable()) index.open = false;
      else detail.querySelector('h2').scrollIntoView({block:'nearest'});
    },state.behavior===row.id)));
}

function cameraControls() {
  for (const id of cameraIds) byId(id).disabled = !isAvailable() || id === 'mes-focus' && !state.behavior;
}

function setState(changes) {
  const oldObject = state.object;
  state = {...state,...changes};
  branches.checked = state.branches;
  const href = urlFor();
  if (location.pathname + location.search !== href) history.replaceState(null,'',href);
  renderDetail();
  scene?.show(model,state);
  cameraControls();
  renderIndex();
  if (changes.behavior && detail.scrollTop > 0) detail.scrollTop = 0;
  if (oldObject !== state.object && document.activeElement?.closest('#mes-detail')) {
    detail.querySelector('.mes-object-row button[aria-pressed=true]')?.focus({preventScroll:true});
  }
}

function unavailable(failed) {
  viewport.dataset.scene = failed ? 'unavailable' : 'three';
  byId('mes-webgl').hidden = !failed;
  byId('mes-labels').hidden = failed;
  if (failed) index.open = true;
  cameraControls();
  renderIndex();
}

window.addEventListener('map-workspace:hide',() => {
  visible = false;
  scene?.pause();
});
window.addEventListener('map-workspace:show',() => {
  visible = true;
  scene?.resume();
});
branches.addEventListener('change',() => setState({branches:branches.checked}));
byId('mes-handoff').addEventListener('click',() => selectStep('ACT-19'));
byId('mes-zoom-out').addEventListener('click',() => scene?.zoom(1.19));
byId('mes-zoom-in').addEventListener('click',() => scene?.zoom(.84));
byId('mes-reset').addEventListener('click',() => scene?.fit());
byId('mes-focus').addEventListener('click',() => scene?.focus(state.object || state.behavior));

async function initialize() {
  const version = parameters.get('version');
  const query = version !== null ? '?' + new URLSearchParams({version}) : '';
  const response = await fetch('/api/mes-process' + query);
  const result = await response.json();
  if (!response.ok) {
    byId('mes-version').textContent = '候选版本暂不可用';
    message(result.message,result.version ? path + '?' + new URLSearchParams({version:result.version}) : null);
    return;
  }
  model = result;
  byId('mes-version').textContent = '复核候选 · ' + model.version + ' · ' + model.behaviors.length + ' 项业务行为';
  byId('mes-handoff').disabled = !behaviorAt('ACT-19');
  branches.disabled = false;
  const wantedBehavior = parameters.get('behavior'), wantedObject = parameters.get('object'), wantedEdge = parameters.get('edge');
  const behavior = behaviorAt(wantedBehavior);
  const validObject = model.uses.some(row => row.behavior === behavior?.id && row.object === wantedObject);
  const validEdge = wantedEdge && edgeAt(wantedEdge)?.from === behavior?.id;
  state.behavior = behavior?.id ?? null;
  state.object = validObject ? wantedObject : null;
  state.edge = validEdge ? wantedEdge : null;
  state.tracing = validObject && parameters.get('trace') === '1';
  if (wantedBehavior && !behavior || wantedObject && !validObject || wantedEdge && !validEdge) {
    message('原链接的行为、对象或关系在此版本不可定位，已打开可用的流程视图。');
  }
  branches.checked = state.branches;
  renderDetail();
  renderIndex();
  try {
    const module = await import('/mes-process-scene.mjs');
    mainSteps = module.mainSteps;
    scene = new module.MesScene(viewport,byId('mes-labels'),selectStep,unavailable);
    scene.show(model,state);
    if (visible && !window.frameElement?.hidden) scene.resume();
  } catch {
    unavailable(true);
  }
}

initialize().catch(() => {
  byId('mes-version').textContent = '候选快照暂不可用';
  message('MES 业务流读取失败，请刷新后重试。');
});
