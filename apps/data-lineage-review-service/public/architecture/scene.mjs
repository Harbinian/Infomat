import * as T from './three.module.js';
import { isContainer } from './model.mjs';
import { relationLabel } from './rollup.mjs';

const v = (x, y, z) => new T.Vector3(x, y, z);
const clamp = T.MathUtils.clamp;
const initialYaw = .46, initialPitch = .60;
const unknownColor = '#8392a5';

function line(parent, points, color, opacity = 1, dashed = false) {
  const geometry = new T.BufferGeometry().setFromPoints(points);
  const options = { color, transparent: opacity < 1, opacity };
  const material = dashed ? new T.LineDashedMaterial({ ...options, dashSize: .11, gapSize: .075 }) : new T.LineBasicMaterial(options);
  const item = new T.Line(geometry, material);
  if (dashed) item.computeLineDistances();
  parent.add(item);
  return item;
}
function wire(parent, geometry, color, opacity = .8) {
  const edges = new T.LineSegments(new T.EdgesGeometry(geometry), new T.LineBasicMaterial({ color, transparent: true, opacity }));
  parent.add(edges);
}
function solid(parent, geometry, material, x, y, z) {
  const mesh = new T.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}
function circle(radius, y, segments = 56) {
  return Array.from({ length: segments + 1 }, (_, i) => v(radius * Math.cos(i * 2 * Math.PI / segments), y, radius * Math.sin(i * 2 * Math.PI / segments)));
}
function makeElement(record, color) {
  const group = new T.Group();
  const material = new T.MeshStandardMaterial({ color, metalness: .2, roughness: .4, emissive: color, emissiveIntensity: .11 });
  if (record.type === 'table') {
    for (let level = 0; level < 3; level++) {
      const block = solid(group, new T.BoxGeometry(1.22, .32, 1.22), material, 0, level * .365 - .36, 0);
      wire(block, block.geometry, color, .7);
    }
    for (let i = 0; i < 3; i++) {
      line(group, [v(-.37, .54, i * .19 - .20), v(.36, .54, i * .19 - .20)], '#ddfff4', .64);
    }
  } else if (record.type === 'document' || record.kind === 'offline') {
    const sheet = solid(group,new T.BoxGeometry(.92,1.24,.18),material,0,0,0);
    wire(sheet,sheet.geometry,'#b5d3dd');
    for (const y of [.25,.04,-.17]) line(group,[v(-.29,y,.1),v(.25,y,.1)],'#e1edf2');
  } else if (record.type === 'system') {
    for (const [y,radius,height] of [[-.31,.96,.19],[.06,.8,.55],[.43,.69,.14]]) {
      const tier = solid(group,new T.CylinderGeometry(radius,radius,height,6),material,0,y,0);
      wire(tier,tier.geometry,'#b5d3dd');
    }
  } else if (record.type === 'field') {
    solid(group, new T.SphereGeometry(.31, 24, 16), material, 0, 0, 0);
    line(group, circle(.318, -.018), color);
  } else {
    material.flatShading = true;
    const gem = solid(group, new T.OctahedronGeometry(.55), material, 0, 0, 0);
    gem.scale.y = 1.18;
    wire(gem, gem.geometry, color);
  }
  group.userData.elementId = record.id;
  return group;
}
function platform(parent, width, depth) {
  const a = width / 2, b = depth / 2, c = .34;
  const border = [[-a+c,-b],[a-c,-b],[a,-b+c],[a,b-c],[a-c,b],[-a+c,b],[-a,b-c],[-a,-b+c]];
  const outline = new T.Shape();
  border.forEach(([x,z],i) => i ? outline.lineTo(x,-z) : outline.moveTo(x,-z));
  outline.closePath();
  const geometry = new T.ExtrudeGeometry(outline, { depth: .18, bevelEnabled: false });
  geometry.rotateX(-Math.PI / 2);
  const plate = solid(parent, geometry, new T.MeshStandardMaterial({ color: '#283d4c', metalness: .12, roughness: .85 }), 0, -.18, 0);
  wire(plate, geometry, '#658794', .85);
  for (let i = Math.ceil(-a+.5); i < a-.4; i++) line(parent, [v(i,.009,-b+.27),v(i,.009,b-.27)], '#57717c', .18);
  for (let j = Math.ceil(-b+.5); j < b-.4; j++) line(parent, [v(-a+.27,.009,j),v(a-.27,.009,j)], '#57717c', .18);
  for (const x of [-1,1]) for (const z of [-1,1]) {
    line(parent, [v(x*(a-.66),.022,z*(b-.19)),v(x*(a-.28),.022,z*(b-.19)),v(x*(a-.19),.022,z*(b-.29)),v(x*(a-.19),.022,z*(b-.64))], '#9eb7c0', .75);
  }
}
function arrangement(model, system) {
  const elements = [...model.elements.values()].filter(e => e.systemId === system.id);
  const tables = elements.filter(isContainer), owners = elements.filter(e => e.type === 'owner');
  const positions = new Map();
  if (model.level==='table' && model.tablePositions && elements.length) {
    const xs=elements.map(e=>model.tablePositions[e.id][0]);
    const zs=Object.values(model.tablePositions).map(p=>p[1]);
    const left=Math.min(...xs), right=Math.max(...xs), back=Math.min(...zs), front=Math.max(...zs);
    for (const e of elements) {
      const [x,z]=model.tablePositions[e.id];
      positions.set(e.id,v((x-(left+right)/2)*5.5, .95, (z-(back+front)/2)*6.2));
    }
    return {system,width:(right-left)*5.5+4.4,depth:(front-back)*6.2+4.2,positions};
  }
  if (model.level && model.level !== 'field') {
    const cols = Math.max(1, Math.ceil(Math.sqrt(elements.length)));
    const rows = Math.max(1, Math.ceil(elements.length / cols));
    const dx=model.level==='table'?5.3:3.2, dz=model.level==='table'?4.9:3.2;
    elements.forEach((e,i) => positions.set(e.id,v((i%cols-(cols-1)/2)*dx, .95, (Math.floor(i/cols)-(rows-1)/2)*dz)));
    return {system, width:cols*dx+1.2, depth:rows*dz+.9, positions};
  }
  const tableColumns = Math.max(1, Math.ceil(Math.sqrt(tables.length)));
  const groups = tables.map(t => elements.filter(e => e.type === 'field' && e.tableId === t.id));
  const fieldRows = Math.max(1, ...groups.map(g => Math.ceil(g.length / 3)));
  const width = Math.max(6.5 * tableColumns, owners.length * 2.3 + .7);
  const cellDepth = 4 + (fieldRows-1) * 3.55;
  const tableRows = Math.max(1, Math.ceil(tables.length / tableColumns));
  const depth = cellDepth * tableRows + 1.8;
  tables.forEach((t,i) => {
    const x = (i % tableColumns - (tableColumns-1)/2)*6.5;
    const z = -depth/2 + 1.85 + Math.floor(i/tableColumns)*cellDepth;
    positions.set(t.id, v(x-.95,1.05,z+.52));
    groups[i].forEach((f,j) => {
      const k = j % 3;
      positions.set(f.id, v(x+[1.45,2.0,-.35][k], .62, z+[.24,2.13,2.87][k]+Math.floor(j/3)*3.55));
    });
  });
  owners.forEach((e,i) => positions.set(e.id, v((i-(owners.length-1)/2)*2.3+.32, 1.05, -depth/2+.70)));
  return { system, width, depth, positions };
}

export class ArchitectureScene {
  constructor(viewport, labelLayer, onSelect) {
    this.viewport = viewport;
    this.labelLayer = labelLayer;
    this.renderer = null;
    this.scene = new T.Scene();
    this.camera = new T.OrthographicCamera(-10,10,8,-8,.05,2000);
    this.scene.add(new T.HemisphereLight(0xe1f4ff, 0x718491, 2));
    const light = new T.DirectionalLight(0xffffff, 2.4);
    light.position.set(-8,16,7);
    this.scene.add(light);
    const grid = new T.GridHelper(340, 340, '#405967', '#354c59');
    grid.material.transparent = true; grid.material.opacity = .42; grid.position.y = -.23;
    this.scene.add(grid);
    this.scene.fog = new T.FogExp2('#132330', .009);
    this.content = new T.Group(); this.scene.add(this.content);
    this.objects = new Map(); this.labels = []; this.hits = []; this.arrowPositions = [];
    this.target = v(0,0,0); this.yaw = initialYaw; this.pitch = initialPitch; this.extent = 15;
    this.raycaster = new T.Raycaster();
    this.onSelect=onSelect;
    this.observer = new ResizeObserver(() => this.draw());
    this.bindControls(onSelect);
  }
  pause() {
    if (!this.renderer) return;
    this.observer.disconnect();
    this.endDrag?.();
    // Disposing the GPU copies leaves geometry, camera and selections available for the next renderer.
    this.disposeResources(this.scene);
    const renderer = this.renderer;
    this.renderer = null;
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
  }
  resume() {
    if (this.renderer) return;
    const renderer = new T.WebGLRenderer({ antialias:true, alpha:true, powerPreference:'low-power' });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    this.renderer = renderer;
    this.viewport.append(renderer.domElement);
    this.observer.observe(this.viewport);
    if (this.fitWhenVisible) this.reset();
    else this.draw();
  }
  disposeResources(group) {
    const geometries = new Set(), materials = new Set();
    group.traverse(item => {
      if (item.geometry) geometries.add(item.geometry);
      if (Array.isArray(item.material)) item.material.forEach(material => materials.add(material));
      else if (item.material) materials.add(item.material);
    });
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
  }
  clear() {
    this.disposeResources(this.content);
    this.content.clear(); this.labelLayer.replaceChildren(); this.objects.clear();
    this.connectionPaths=new Map();
    this.labels = []; this.hits = []; this.arrowPositions = []; this.selection = null; this.relationSelection = null;
  }
  addLabel(text, kind, position, id, alternatePositions = []) {
    const gap=this.model.gapsByTable?.has(id) && kind==='table';
    const isEdge=kind==='group-count';
    const el = document.createElement(isEdge || gap ? 'button' : 'span');
    el.className = 'map-label ' + kind; el.textContent = text;
    if (kind==='field' && this.model.pickedFields?.has(id)) el.classList.add('picked-field');
    if (isEdge || gap) {
      el.type='button';
      if (isEdge) {
        const r=this.model.relations.get(id);
        el.title=this.model.elements.get(r.source).name+' / '+this.model.elements.get(r.target).name+' · '+relationLabel(r)+' · '+(text==='追溯'?'单据追溯依据':text+'字段关系');
      } else {
        const marker=document.createElement('small');
        const gaps=this.model.gapsByTable.get(id);
        el.title=gaps.map(g=>g.title).join('、');
        const reviewed=gaps.filter(g=>g.evidence?.length);
        if (reviewed.length) el.classList.add('with-evidence');
        marker.textContent=reviewed.length ? reviewed.map(g=>g.title).join('、') : '待核';
        el.append(marker);
      }
      el.setAttribute('aria-label',isEdge?'查看字段依据：'+el.title:'查看依据缺口：'+text);
      el.onclick=()=>this.onSelect(id,isEdge);
    }
    this.labelLayer.append(el);
    this.labels.push({ el, kind, position, id, alternatePositions });
  }
  setModel(model) {
    this.clear();
    this.model = model;
    const lanes = model.level==='table' && model.tablePositions;
    const systems = lanes ? model.systemOrder.map(id=>model.systems.get(id)).filter(Boolean) : [...model.systems.values()];
    const areas = systems.map(s => arrangement(model,s));
    const columns = Math.max(1, Math.ceil(Math.sqrt(areas.length)));
    const cellW = Math.max(6.5,...areas.map(a => a.width)) + 2.6;
    const cellD = Math.max(5.8,...areas.map(a => a.depth)) + 1.75;
    const stacked=model.level==='table' && areas.length===3 && areas[0].positions.size>=Math.max(areas[1].positions.size,areas[2].positions.size);
    const rotation=lanes?initialYaw:model.level==='table'?initialYaw-.08:0;
    let laneX=0;
    for (const [i,area] of areas.entries()) {
      const row = Math.floor(i / columns);
      const rowCount = Math.min(columns,areas.length - row*columns);
      const offset = v((i%columns - (rowCount-1)/2)*cellW, 0, row*cellD);
      if (lanes) {
        offset.set(laneX+area.width/2,0,0);
        laneX+=area.width+1.5;
      } else if (stacked) {
        const right=(areas[0].width+Math.max(areas[1].width,areas[2].width))/2+2.8;
        offset.set(i===0?0:right,0,[0,-(areas[2].depth+3)/2,(areas[1].depth+3)/2][i]);
      }
      // Align region rows with the opening camera while retaining a visible side to each solid.
      offset.applyAxisAngle(v(0,1,0),initialYaw);
      const group = new T.Group(); group.position.copy(offset); group.rotation.y=rotation; this.content.add(group);
      platform(group,area.width,area.depth);
      if (model.level !== 'system') this.addLabel([area.system.code,area.system.name].filter(Boolean).join('  ·  '),'system',v(area.width*.2,.12,area.depth/2+.13).applyAxisAngle(v(0,1,0),rotation).add(offset));
      for (const [id,local] of area.positions) {
        const record = model.elements.get(id);
        const color = model.departments.get(record.departmentId)?.color || unknownColor;
        const object = makeElement(record,color);
        object.position.copy(local).applyAxisAngle(v(0,1,0),rotation).add(offset); this.content.add(object);
        this.objects.set(id,object); this.hits.push(object);
        line(group, [v(local.x,.02,local.z),v(local.x,local.y-.25,local.z)],color,.38);
        const shadow = solid(group,new T.CircleGeometry(record.type === 'table' ? .85 : .41,32),
          new T.MeshBasicMaterial({ color:'#0c1721',transparent:true,opacity:.52,depthWrite:false }),local.x,.025,local.z);
        shadow.rotation.x = -Math.PI/2;
        this.addLabel(record.name,record.type==='system'?'system-node':record.type,object.position.clone().add(v(0,record.type==='field'?.40:.74,0)),id);
      }
    }
    if (model.level === 'field') for (const e of model.elements.values()) {
      const p = this.objects.get(e.id).position;
      for (const id of [e.tableId,...(e.ownerIds || [])].filter(Boolean)) {
        const target = this.objects.get(id).position;
        line(this.content, [p,target], '#abc5cf', .48, true);
      }
    }
    const paths = new Map();
    for (const r of model.relations.values()) {
      const key = JSON.stringify([r.source,r.target].sort());
      const lane = paths.get(key) || 0; paths.set(key,lane+1);
      this.addRelation(r,lane);
    }
    this.ring = line(this.content,circle(.92,0),'#b4ffe7');
    this.ring.visible = false;
    this.endpointRings = [0,1].map(() => {
      const ring = line(this.content,circle(.46,0),'#fff1a5'); ring.visible = false; return ring;
    });
    this.reset();
  }
  addRelation(record, lane) {
    const a = this.objects.get(record.source).position, b = this.objects.get(record.target).position;
    const mid = a.clone().lerp(b,.5);
    mid.y += Math.min(2.7, .45 + a.distanceTo(b)*.14) + .55*lane;
    let curve = new T.QuadraticBezierCurve3(a,mid,b);
    if (record.source === record.target) {
      const reach = 2.4 + .65*lane;
      curve = new T.CubicBezierCurve3(a,a.clone().add(v(-reach,reach,-1)),b.clone().add(v(reach,reach,-1)),b);
    }
    if (this.model.level !== 'field' || this.model.pickedFields) {
      this.connectionPaths.set(record.id,curve.getPoints(32));
    }
    if (this.model.level !== 'field') {
      const fractions=[.5,.29,.73,.18,.83,.4,.62];
      const first=lane%fractions.length;
      const stops=[...fractions.slice(first),...fractions.slice(0,first)].map(t=>curve.getPoint(t).add(v(0,.20,0)));
      const count=record.counts.candidate+record.counts.confirmed;
      this.addLabel(count ? count+' 条' : '追溯','group-count',stops[0],record.id,stops.slice(1));
    }
    const material = new T.MeshBasicMaterial({ color: '#8ce8d8' });
    const tube = solid(this.content,new T.TubeGeometry(curve,32,.023,6,false),material,0,0,0);
    tube.userData.relationId = record.id; this.hits.push(tube);
    if (['forward','reverse'].includes(record.direction) && record.nature !== 'correspondence') {
      const sign = record.direction === 'reverse' ? -1 : 1;
      const location = curve.getPoint(.57), dir = curve.getTangent(.57).multiplyScalar(sign).normalize();
      const head = solid(this.content,new T.ConeGeometry(.12,.37,9),material,location.x,location.y,location.z);
      this.arrowPositions.push(location);
      head.quaternion.setFromUnitVectors(v(0,1,0),dir);
      head.userData.relationId = record.id; this.hits.push(head);
    }
  }
  select(id, isRelation = false) {
    this.selection = isRelation ? null : id;
    this.relationSelection = isRelation ? this.model.relations.get(id) : null;
    const obj = this.objects.get(this.selection);
    this.ring.visible = !!obj;
    if (obj) {
      this.ring.position.set(obj.position.x,.06,obj.position.z);
      this.ring.scale.setScalar(this.model.elements.get(id).type==='table' ? 1 : .64);
    }
    const ends = isRelation ? [this.relationSelection.source,this.relationSelection.target] : [];
    this.endpointRings.forEach((ring,i) => {
      ring.visible = isRelation && (i===0 || ends[0]!==ends[1]);
      if (ring.visible) {
        ring.position.copy(this.objects.get(ends[i]).position);
        ring.scale.setScalar(this.model.level==='field' ? 1 : 2.2);
      }
    });
    const focusField = this.model.elements.get(this.selection)?.type === 'field' && !this.model.pickedFields?.has(this.selection);
    for (const hit of this.hits) {
      const edge = this.model.relations.get(hit.userData.relationId);
      if (!edge) continue;
      const muted = isRelation ? edge.id !== id : focusField && edge.source !== id && edge.target !== id;
      hit.material.color.set(muted ? '#587984' : isRelation ? '#fff1a5' : '#8ce8d8');
    }
    for (const l of this.labels) l.el.classList.toggle('chosen', l.id !== undefined && (l.id === id || ends.includes(l.id)));
    this.draw();
  }
  aim() {
    const distance = Math.max(32,this.extent*1.6);
    this.camera.position.set(Math.sin(this.yaw)*Math.cos(this.pitch),Math.sin(this.pitch),Math.cos(this.yaw)*Math.cos(this.pitch))
      .multiplyScalar(distance).add(this.target);
    this.camera.far = distance+Math.max(500,this.extent*3);
    this.camera.lookAt(this.target); this.camera.updateMatrixWorld();
  }
  reset() {
    this.yaw = initialYaw; this.pitch = initialPitch;
    this.fitWhenVisible = !this.renderer || !this.viewport.clientHeight || !this.viewport.clientWidth;
    const bounds = new T.Box3().setFromObject(this.content);
    if (bounds.isEmpty()) { this.extent = 12; this.target.set(0,0,0); this.draw(); return; }
    bounds.getCenter(this.target); this.aim();
    // Fit projected geometry rather than all eight corners of a sparse world bounding box.
    this.content.updateMatrixWorld(true);
    const projected = new T.Box3();
    this.content.traverse(o => {
      if (!o.geometry || !o.visible) return;
      o.geometry.computeBoundingBox();
      const local = o.geometry.boundingBox;
      for (const x of [local.min.x,local.max.x]) for (const y of [local.min.y,local.max.y]) for (const z of [local.min.z,local.max.z])
        projected.expandByPoint(v(x,y,z).applyMatrix4(o.matrixWorld).applyMatrix4(this.camera.matrixWorldInverse));
    });
    if (!projected.isEmpty()) {
      const width = this.viewport.clientWidth || 1024, height = this.viewport.clientHeight || 600;
      const size = projected.getSize(v(0,0,0)), center = projected.getCenter(v(0,0,0));
      this.target.addScaledVector(v(1,0,0).applyQuaternion(this.camera.quaternion),center.x);
      this.target.addScaledVector(v(0,1,0).applyQuaternion(this.camera.quaternion),center.y);
      this.extent = Math.max(4,size.x/(width/height)*1.16,size.y*(this.model.level==='table' && this.model.tablePositions ? 1.20 : 1.35));
    }
    this.draw();
  }
  zoom(factor) { this.extent = clamp(this.extent*factor,.9,3000); this.draw(); }
  focus() {
    const item = this.objects.get(this.selection);
    if (item) { this.target.copy(item.position); this.extent = 5.5; this.draw(); }
    if (this.relationSelection) {
      const {source,target}=this.relationSelection, a=this.objects.get(source).position, b=this.objects.get(target).position;
      this.target.copy(a).lerp(b,.5); this.extent=Math.max(4,a.distanceTo(b)*1.28); this.draw();
    }
  }
  draw() {
    if (!this.renderer) return;
    const width = this.viewport.clientWidth, height = this.viewport.clientHeight;
    if (!width || !height) return;
    if (this.fitWhenVisible) { this.reset(); return; }
    this.renderer.setSize(width,height,false);
    this.aim();
    const h = this.extent/2, w = h*width/height;
    Object.assign(this.camera,{left:-w,right:w,top:h,bottom:-h});
    this.camera.updateProjectionMatrix();
    this.renderer.render(this.scene,this.camera);
    this.layoutLabels(width,height);
  }
  layoutLabels(width,height) {
    const used = this.arrowPositions.map(position => {
      const p = position.clone().project(this.camera);
      return {x:(1+p.x)*width/2-8, y:(1-p.y)*height/2-7, w:16, h:14};
    });
    const rank = l => {
      if (l.id && this.selection===l.id) return -1;
      if (l.kind==='field' && this.model.pickedFields?.has(l.id)) return .75;
      if (l.kind==='table' && this.model.gapsByTable?.has(l.id)) return .5;
      return ({system:0,'system-node':0,table:1,document:1,owner:2,field:3,'group-count':4})[l.kind];
    };
    for (const l of [...this.labels].sort((a,b) => rank(a)-rank(b))) {
      const w = l.el.offsetWidth, h = l.el.offsetHeight;
      const offset = l.kind==='system' ? h+2 : -h-2;
      const candidates=[l.position,...l.alternatePositions].flatMap(position=>{
        const p=position.clone().project(this.camera);
        if (p.z < -1 || p.z > 1) return [];
        const x=(p.x+1)*width/2-w/2, y=(1-p.y)*height/2-(l.kind==='system' ? -3 : h+2);
        const boxes=[{x,y,w,h}];
        if (l.el.classList.contains('with-evidence')) {
          // A multi-line note should stay next to its own table even when an arrow occupies the space above it.
          const table=this.objects.get(l.id).position.clone().project(this.camera);
          boxes.push({x,y:(1-table.y)*height/2+25,w,h},
            {x:x+w/2+22,y:y+h/2,w,h},{x:x-w/2-22,y:y+h/2,w,h});
        }
        boxes.push({x,y:y+offset,w,h});
        if (l.kind==='table' && this.model.level==='table') {
          const raised=y-2*(h+2);
          boxes.push({x,y:raised,w,h},{x:x-w*.18,y:raised,w,h},{x:x+w*.18,y:raised,w,h});
          boxes.push({x,y:y+2*(h+2),w,h});
        }
        if (l.kind==='group-count') boxes.push({x,y:y+h+3,w,h});
        return boxes;
      });
      const rect = candidates.find(box => {
        if (box.x<0 || box.y<0 || box.x+w>width || box.y+h>height) return false;
        return !used.some(r => r.x < box.x+w+3 && r.x+r.w+3 > box.x && r.y < box.y+h+1 && r.y+r.h+1 > box.y);
      });
      l.el.style.visibility = rect ? 'visible' : 'hidden';
      if (!rect) continue;
      used.push(rect); l.el.style.transform = 'translate('+Math.round(rect.x)+'px,'+Math.round(rect.y)+'px)';
    }
  }
  bindControls(onSelect) {
    const el = this.viewport;
    let drag;
    this.endDrag = () => {
      if (drag && el.hasPointerCapture(drag.id)) el.releasePointerCapture(drag.id);
      drag = null;
    };
    el.addEventListener('contextmenu',event => event.preventDefault());
    el.addEventListener('pointerdown',event => {
      if (drag) return;
      drag = { id:event.pointerId, x:event.clientX,y:event.clientY,moved:0,pan:event.button===2 || event.shiftKey };
      el.setPointerCapture(event.pointerId);
    });
    el.addEventListener('pointermove',event => {
      if (!drag || event.pointerId!==drag.id) return;
      const dx=event.clientX-drag.x, dy=event.clientY-drag.y;
      drag.moved += Math.abs(dx)+Math.abs(dy);
      drag.x=event.clientX; drag.y=event.clientY;
      if (drag.moved<3) return;
      if (drag.pan) {
        const step=this.extent/el.clientHeight;
        this.target.addScaledVector(v(1,0,0).applyQuaternion(this.camera.quaternion),-dx*step);
        this.target.addScaledVector(v(0,1,0).applyQuaternion(this.camera.quaternion),dy*step);
      } else {
        this.yaw-=dx*.007; this.pitch=clamp(this.pitch+dy*.006,.10,1.48);
      }
      this.draw();
    });
    el.addEventListener('pointerup',event => {
      if (!drag || event.pointerId!==drag.id) return;
      if (drag.moved<5 && !drag.pan && event.button===0) {
        const r=el.getBoundingClientRect();
        this.raycaster.setFromCamera(new T.Vector2((event.clientX-r.left)/r.width*2-1,1-(event.clientY-r.top)/r.height*2),this.camera);
        let o=this.raycaster.intersectObjects(this.hits,true).find(hit => hit.object.isMesh)?.object;
        while (o && !o.userData.elementId && !o.userData.relationId) o=o.parent;
        if (o) onSelect(o.userData.elementId || o.userData.relationId,!!o.userData.relationId);
        else {
          // A thin curve stays selectable within five screen pixels at any zoom.
          let best=(5*this.extent/r.height)**2, closest;
          for (const [id,points] of this.connectionPaths || []) {
            for (let i=1;i<points.length;i++) {
              const distance=this.raycaster.ray.distanceSqToSegment(points[i-1],points[i]);
              if (distance<best) { best=distance; closest=id; }
            }
          }
          if (closest) onSelect(closest,true);
        }
      }
      drag=null;
    });
    el.addEventListener('lostpointercapture',() => { drag=null; });
    el.addEventListener('wheel',event => { event.preventDefault(); this.zoom(Math.exp(clamp(event.deltaY,-250,250)*.0015)); },{passive:false});
    el.addEventListener('keydown',event => {
      switch(event.key) {
        case 'ArrowLeft': this.yaw-=.13; break;
        case 'ArrowRight': this.yaw+=.13; break;
        case 'ArrowUp': this.pitch=clamp(this.pitch+.1,.10,1.48); break;
        case 'ArrowDown': this.pitch=clamp(this.pitch-.1,.10,1.48); break;
        case '+': case '=': this.zoom(.8); break;
        case '-': this.zoom(1.25); break;
        case 'Home': this.reset(); break;
        default: return;
      }
      event.preventDefault(); this.draw();
    });
  }
}
