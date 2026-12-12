import * as T from '/architecture/three.module.js';

export const phases = [
  { title:'任务进入', center:-17.5, steps:['ACT-01','ACT-02'] },
  { title:'制造准备', center:-6.7, steps:['ACT-03','ACT-04','ACT-05','ACT-20'] },
  { title:'工序与检验', center:4.1, steps:['ACT-06','ACT-07','ACT-08','ACT-09','ACT-10'] },
  { title:'完工与交接', center:15.6, steps:['ACT-17','ACT-18','ACT-19'] }
];
export const mainSteps = new Set(phases.flatMap(phase => phase.steps));
const layout = new Map(Object.entries({
  'ACT-01':[-20,-1], 'ACT-02':[-15.4,1],
  'ACT-03':[-11.2,-2.1], 'ACT-04':[-8.7,1.3], 'ACT-05':[-6.1,-2.1], 'ACT-20':[-3.9,1.6],
  'ACT-06':[-.1,-2.5], 'ACT-07':[2.4,1.25], 'ACT-08':[4.8,-2.6], 'ACT-09':[7.4,1.25], 'ACT-10':[7.1,4.3],
  'ACT-17':[13.1,-2.8], 'ACT-18':[14.1,.8], 'ACT-19':[18.6,2],
  'ACT-11':[10.3,5.5], 'ACT-12':[13.4,7.5], 'ACT-13':[16.9,6.5], 'ACT-14':[-1.8,4.8],
  'ACT-15':[.3,7.2], 'ACT-16':[5.2,7.2], 'ACT-21':[-8.2,5.5]
}));
const shortened = {
  'ACT-01':'接收订单明细','ACT-02':'建立或下发任务','ACT-03':'形成工艺清单','ACT-04':'生成流转卡',
  'ACT-05':'审核','ACT-20':'批准','ACT-06':'生成工序','ACT-07':'分配与启用','ACT-08':'实际加工',
  'ACT-09':'普通工序检验','ACT-10':'激活后道或并行组','ACT-17':'判定内部完工',
  'ACT-18':'完工信号回写','ACT-19':'核对接收证据','ACT-11':'不合格审理',
  'ACT-12':'返工返修复检','ACT-13':'登记报废','ACT-14':'取消工序','ACT-15':'增补工序',
  'ACT-16':'外协或放行','ACT-21':'整卡作废'
};
const v = (x=0,y=0,z=0) => new T.Vector3(x,y,z);
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const up = v(0,1,0);
const pending = value => /待|缺证/.test(value);

function dispose(group) {
  group.traverse(item => {
    item.geometry?.dispose();
    item.material?.dispose();
  });
}

function pathPoints(from, to, outside) {
  const direction = to.clone().sub(from).normalize();
  const radius = Math.min(.955 / Math.abs(direction.x), .43 / Math.abs(direction.z));
  const start = from.clone().addScaledVector(direction,radius + .09);
  const end = to.clone().addScaledVector(direction,-radius - .10);
  if (!outside) return [start,end];
  const middle = start.clone().lerp(end,.5);
  middle.z += outside;
  middle.y += .2;
  return new T.CatmullRomCurve3([start,middle,end]).getPoints(16);
}

function makeLine(points, color, alpha, dashed) {
  const geometry = new T.BufferGeometry().setFromPoints(points);
  const material = dashed ? new T.LineDashedMaterial({color,transparent:true,opacity:alpha,dashSize:.19,gapSize:.13})
    : new T.LineBasicMaterial({color,transparent:true,opacity:alpha});
  const line = new T.Line(geometry, material);
  if (dashed) line.computeLineDistances();
  return line;
}

export class MesScene {
  constructor(viewport, labels, select, unavailable) {
    this.viewport = viewport;
    this.surface = viewport.querySelector('#mes-renderer');
    this.labels = labels;
    this.select = select;
    this.unavailable = unavailable;
    this.scene = new T.Scene();
    this.content = new T.Group();
    this.scene.add(this.content, new T.HemisphereLight(0xd4f2e1,0x2e3f3d,2.1));
    const light = new T.DirectionalLight(0xf1f8e8,1.9);
    light.position.set(-9,17,10);
    this.scene.add(light);
    this.camera = new T.OrthographicCamera(-24,24,14,-14,.1,220);
    this.observer = new ResizeObserver(() => this.draw());
    this.raycaster = new T.Raycaster();
    this.raycaster.params.Line.threshold = .21;
    this.fit();
    this.controls();
  }

  fit() {
    this.target = v(-.5,-.7,.5);
    this.yaw = -.038;
    this.pitch = .89;
    this.extent = 13.6;
    this.draw();
  }

  focus(id) {
    const node = this.nodes?.get(id);
    if (!node) return;
    this.target.copy(node);
    this.target.y -= .8;
    this.extent = Math.min(this.extent, 8.3);
    this.draw();
  }

  zoom(factor) {
    this.extent = clamp(this.extent * factor, 4.7, 29);
    this.draw();
  }

  resume() {
    if (this.renderer) return;
    try {
      const renderer = new T.WebGLRenderer({alpha:true,antialias:true,powerPreference:'low-power'});
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.domElement.setAttribute('aria-hidden','true');
      renderer.domElement.addEventListener('webglcontextlost', event => {
        event.preventDefault();
        if (this.renderer === renderer) {
          this.pause();
          this.unavailable(true);
        }
      });
      this.renderer = renderer;
      this.surface.append(renderer.domElement);
      this.observer.observe(this.viewport);
      this.viewport.dataset.scene = 'three';
      this.unavailable(false);
      this.draw();
    } catch {
      this.pause();
      this.unavailable(true);
    }
  }

  pause() {
    if (!this.renderer) return;
    this.observer.disconnect();
    this.drag = null;
    const renderer = this.renderer;
    this.renderer = null;
    dispose(this.content);
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
    this.viewport.dataset.scene = 'paused';
  }

  label(position, title, options = {}) {
    const node = document.createElement(options.id ? 'button' : 'span');
    node.className = options.id ? 'mes-map-label' : 'mes-stage-label';
    node.textContent = title;
    if (options.object) node.classList.add('object');
    if (options.edge) node.classList.add('mes-map-edge');
    if (options.pending) node.classList.add('pending');
    if (options.dimmed) node.classList.add('dimmed');
    if (options.id) {
      node.type = 'button';
      node.dataset.mesId = options.id;
      node.setAttribute('aria-label', options.fullTitle ?? title);
      node.setAttribute('aria-pressed', String(!!options.selected));
      node.addEventListener('click', () => this.select(options.id, options.edge ? 'edge' : options.object ? 'object' : 'behavior'));
    }
    this.labels.append(node);
    this.tags.push({ node, position, order:options.selected ? 0 : options.id ? options.edge ? 3 : 2 : 1,
      upright:!!options.stage, object:!!options.object });
  }

  mesh(position, id, kind, selected, dimmed) {
    const object = kind === 'object';
    const color = object ? (selected ? 0x92cfee : 0x5a91a6) : (selected ? 0xcdebc0 : dimmed ? 0x45665a : 0x7bb394);
    const mesh = new T.Mesh(new T.BoxGeometry(object ? 2.45 : 1.91, object ? .32 : .37, object ? 1.02 : .86),
      new T.MeshStandardMaterial({color,roughness:.64,metalness:.12}));
    mesh.position.copy(position);
    mesh.userData = {id,kind};
    this.hits.push(mesh);
    this.content.add(mesh);
    this.nodes.set(id,position);
  }

  arrow(points, color, alpha, dashed, id, kind) {
    const line = makeLine(points,color,alpha,dashed);
    if (id) {line.userData = {id,kind}; this.hits.push(line);}
    this.content.add(line);
    const last = points.at(-1);
    const direction = last.clone().sub(points.at(-2)).normalize();
    const tip = new T.Mesh(new T.ConeGeometry(.136,.35,10),new T.MeshBasicMaterial({color,transparent:true,opacity:alpha}));
    tip.quaternion.setFromUnitVectors(up,direction);
    tip.position.copy(last).addScaledVector(direction,-.13);
    this.content.add(tip);
  }

  show({behaviors, flows, objects, uses}, state) {
    const oldFocus = document.activeElement?.dataset?.mesId;
    dispose(this.content);
    this.content.clear();
    this.labels.replaceChildren();
    this.tags = [];
    this.hits = [];
    this.nodes = new Map();
    const traced = new Set(state.tracing ? uses.filter(row => row.object === state.object).map(row => row.behavior) : []);
    const selectedUses = uses.filter(row => row.behavior === state.behavior);
    const visible = behaviors.filter(row => mainSteps.has(row.id) || state.branches || traced.has(row.id) || state.behavior === row.id);
    const floor = new T.GridHelper(48,48,0x4f7065,0x3f544d);
    floor.position.set(-.2,-5.3,0);
    floor.material.transparent = true;
    floor.material.opacity = .48;
    this.content.add(floor);
    for (const phase of phases) {
      const plate = new T.Mesh(new T.BoxGeometry(9.6,.12,9.8),
        new T.MeshStandardMaterial({color:0x55786b,transparent:true,opacity:.25,depthWrite:false}));
      plate.position.set(phase.center,-.43,.6);
      this.content.add(plate);
      this.label(v(phase.center,.3,-6.65),phase.title,{stage:true});
    }
    for (const [i,row] of visible.entries()) {
      const [x,z] = layout.get(row.id) ?? [-19 + i * 1.8,9.4];
      const position = v(x,.08,z);
      const selected = state.behavior === row.id;
      const dimmed = traced.size > 0 && !traced.has(row.id) && !selected;
      this.mesh(position,row.id,'behavior',selected,dimmed);
      this.label(position,shortened[row.id] ?? row.title,{id:row.id,fullTitle:row.title,selected,dimmed,pending:!mainSteps.has(row.id) && pending(row.status)});
    }
    let visibleEdges = 0;
    for (const route of flows) {
      const a = this.nodes.get(route.from), b = this.nodes.get(route.to);
      if (!a || !b) continue;
      const selected = state.edge === route.id;
      const near = state.behavior === route.from || state.behavior === route.to;
      const around = ['循环','复入'].includes(route.kind) ? (route.kind === '循环' ? 3.0 : 1.75) : 0;
      const points = pathPoints(a,b,around);
      const dashed = pending(route.status) || route.kind === '候选顺序';
      const color = selected ? 0xffe39a : dashed ? 0xdbaf6a : near ? 0xc9e5ae : 0xa1c8b6;
      const alpha = selected || near || !traced.size ? 1 : .31;
      this.arrow(points,color,alpha,dashed,route.id,'edge');
      visibleEdges += 1;
      if (route.kind === '循环' || selected || near && (route.kind === '交接' || dashed)) {
        this.label(points[Math.floor(points.length / 2)].clone().lerp(points[0],.26),
          route.kind === '循环' ? '返回加工' : dashed ? '待核对' : route.kind,
          {id:route.id,edge:true,fullTitle:route.kind + '关系 · ' + route.status,selected,pending:dashed});
      }
    }
    const origin = this.nodes.get(state.behavior);
    if (origin && selectedUses.length) {
      const halfSpan = (selectedUses.length - 1) * 2.6;
      const dataCenter = clamp(origin.x, -20 + halfSpan, 20 - halfSpan);
      for (const [i,use] of selectedUses.entries()) {
        const object = objects.find(row => row.id === use.object);
        const offset = (i - (selectedUses.length - 1) / 2) * 5.2;
        const position = v(dataCenter + offset,-4.64,origin.z + 4.15);
        const selected = state.object === object.id;
        this.mesh(position,object.id,'object',selected,false);
        this.label(position,object.title,{id:object.id,object:true,selected});
        const read = ['读取','核对','引用','回查','读取冻结证据'].includes(use.kind);
        const clearDirection = read || ['创建','更新'].includes(use.kind);
        const start = v(origin.x,origin.y-.27,origin.z+.28);
        const end = position.clone().add(v(0,.22,-.28));
        const bend = [start,v(start.x,-1.55,origin.z + .75),v(position.x,-2.7,position.z - .65),end];
        const color = selected ? 0xaadbea : 0x689cae;
        if (clearDirection) this.arrow(read ? bend.reverse() : bend,color,.94,pending(use.status));
        else this.content.add(makeLine(bend,color,.95,true));
      }
    }
    this.viewport.dataset.visibleBehaviors = String(visible.length);
    this.viewport.dataset.visibleRelations = String(visibleEdges);
    this.viewport.dataset.visibleObjects = String(origin ? selectedUses.length : 0);
    this.viewport.dataset.tracedBehaviors = String(traced.size);
    this.draw();
    if (oldFocus) this.tags.find(tag => tag.node.dataset.mesId === oldFocus && !tag.node.hidden)?.node.focus({preventScroll:true});
  }

  draw() {
    const width = this.surface.clientWidth, height = this.surface.clientHeight;
    if (!this.renderer || !width || !height) return;
    const aspect = width / height;
    this.camera.left = -this.extent * aspect;
    this.camera.right = this.extent * aspect;
    this.camera.top = this.extent;
    this.camera.bottom = -this.extent;
    this.camera.position.copy(this.target).add(v(
      Math.sin(this.yaw)*Math.cos(this.pitch)*69,Math.sin(this.pitch)*69,Math.cos(this.yaw)*Math.cos(this.pitch)*69
    ));
    this.camera.lookAt(this.target);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width,height,false);
    this.renderer.render(this.scene,this.camera);
    const claimed = [];
    for (const tag of [...(this.tags ?? [])].sort((a,b) => a.order-b.order)) {
      const p = tag.position.clone().project(this.camera);
      const x = (p.x + 1) * width / 2, y = (1 - p.y) * height / 2;
      tag.node.hidden = false;
      const w = tag.node.offsetWidth, h = tag.node.offsetHeight;
      const offsets = tag.upright ? [[0,-h/2]] : tag.object ? [[0,9],[0,-h-10],[-w/4,18],[w/4,18]]
        : [[0,-h-10],[0,10],[-w/3,-h-25],[w/3,19],[0,-h-38]];
      const slot = offsets.map(([dx,dy]) => ({l:x-w/2+dx,t:y+dy,r:x+w/2+dx,b:y+dy+h})).find(rect =>
        rect.l>=4 && rect.t>=4 && rect.r<=width-4 && rect.b<=height-4 &&
        claimed.every(other => rect.r+4 < other.l || other.r+4 < rect.l || rect.b+4 < other.t || other.b+4 < rect.t));
      tag.node.hidden = !slot;
      if (!slot) continue;
      claimed.push(slot);
      tag.node.style.transform = 'translate(' + Math.round(slot.l) + 'px,' + Math.round(slot.t) + 'px)';
    }
  }

  controls() {
    const panel = this.viewport;
    panel.addEventListener('pointerdown', event => {
      if (!this.renderer || event.button !== 0 || event.target.closest('button')) return;
      panel.setPointerCapture(event.pointerId);
      this.drag = { x:event.clientX, y:event.clientY, moved:0, pan:event.shiftKey };
    });
    panel.addEventListener('pointermove', event => {
      const drag = this.drag;
      if (!drag) return;
      const dx = event.clientX-drag.x, dy = event.clientY-drag.y;
      Object.assign(drag,{x:event.clientX,y:event.clientY,moved:drag.moved+Math.hypot(dx,dy)});
      if (drag.pan) {
        const scale = 2 * this.extent / panel.clientHeight;
        this.target.addScaledVector(v(1,0,0).applyQuaternion(this.camera.quaternion),-dx*scale);
        this.target.addScaledVector(v(0,1,0).applyQuaternion(this.camera.quaternion),dy*scale);
      } else {
        this.yaw -= dx*.007;
        this.pitch = clamp(this.pitch+dy*.006,.31,1.43);
      }
      this.draw();
    });
    panel.addEventListener('pointerup', event => {
      if (this.drag?.moved < 4 && !this.drag.pan) {
        const bounds = panel.getBoundingClientRect();
        this.raycaster.setFromCamera(new T.Vector2((event.clientX-bounds.left)/bounds.width*2-1,
          1-(event.clientY-bounds.top)/bounds.height*2),this.camera);
        const hits = this.raycaster.intersectObjects(this.hits);
        const hit = (hits.find(item => item.object.isMesh) ?? hits[0])?.object.userData;
        if (hit) this.select(hit.id,hit.kind);
      }
      this.drag = null;
    });
    panel.addEventListener('lostpointercapture', () => { this.drag = null; });
    panel.addEventListener('wheel', event => {
      if (!this.renderer) return;
      event.preventDefault();
      this.zoom(Math.exp(clamp(event.deltaY,-190,190)*.0015));
    }, {passive:false});
    panel.addEventListener('keydown', event => {
      if (!this.renderer || event.target !== panel) return;
      if (event.key === 'ArrowLeft') this.yaw -= .12;
      else if (event.key === 'ArrowRight') this.yaw += .12;
      else if (event.key === 'ArrowUp') this.pitch = clamp(this.pitch+.08,.31,1.43);
      else if (event.key === 'ArrowDown') this.pitch = clamp(this.pitch-.08,.31,1.43);
      else if (event.key === '+' || event.key === '=') this.zoom(.84);
      else if (event.key === '-') this.zoom(1.19);
      else if (event.key === 'Home') this.fit();
      else return;
      event.preventDefault();
      this.draw();
    });
  }
}
