// Full-label placement is display geometry only; source conditions and routing remain unchanged.
const overlap=(a,b,gap=0)=>a.x1<b.x2+gap&&a.x2>b.x1-gap&&a.y1<b.y2+gap&&a.y2>b.y1-gap;
const boxAt=(p,width,height)=>({x1:p.x-width/2,x2:p.x+width/2,y1:p.y-height/2,y2:p.y+height/2});
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
function intersects(a,b,box){
  if(Math.abs(a.x-b.x)<.01)return a.x>box.x1-3&&a.x<box.x2+3&&Math.max(a.y,b.y)>box.y1-3&&Math.min(a.y,b.y)<box.y2+3;
  if(Math.abs(a.y-b.y)<.01)return a.y>box.y1-3&&a.y<box.y2+3&&Math.max(a.x,b.x)>box.x1-3&&Math.min(a.x,b.x)<box.x2+3;
  return false;
}

function distanceToSegment(point, a, b) {
  const x = Math.max(Math.min(a.x, b.x), Math.min(point.x, Math.max(a.x, b.x)));
  const y = Math.max(Math.min(a.y, b.y), Math.min(point.y, Math.max(a.y, b.y)));
  return Math.hypot(point.x - x, point.y - y);
}

function placeAtArrow(label, points, segments, obstacles, occupied) {
  if (points.length < 2) return;
  const tip = points.at(-1), bend = points.at(-2);
  const horizontal = Math.abs(tip.y - bend.y) < .01;
  const direction = Math.sign(horizontal ? tip.x - bend.x : tip.y - bend.y);
  const length = distance(bend, tip);
  if (!direction) return;
  const along = horizontal ? label.width : label.height;
  const across = horizontal ? label.height : label.width;
  // Align the near end of the text with the arrow, even when the final leg is shorter than the text.
  for (const gap of [4, 10, 18, 30]) {
    if (gap >= length) break;
    for (const side of [-1, 1]) {
      const back = direction * (along / 2 + gap);
      const offset = side * (across / 2 + 5);
      const p = {x:tip.x + (horizontal ? -back : offset), y:tip.y + (horizontal ? offset : -back)};
      const box = boxAt(p, label.width, label.height);
      if (obstacles.some(node => overlap(box, node, 4)) || occupied.some(other => overlap(box, other, 10))) continue;
      const ownDistance = distanceToSegment(p, bend, tip);
      if (segments.some(s => intersects(s.a, s.b, box) ||
        (s.id !== label.id && distanceToSegment(p, s.a, s.b) <= ownDistance + 1))) continue;
      return {p, box, anchor:tip};
    }
  }
}

export function placeEdgeLabels(nodes,labels,routes){
  const obstacles=nodes.map(n=>({x1:n.x-n.width/2,x2:n.x+n.width/2,y1:n.y-n.height/2,y2:n.y+n.height/2}));
  const pointsById = new Map(routes.map(route => [route.id, route.points]));
  const segments=routes.flatMap(route=>route.points.slice(1).map((b,i)=>({id:route.id,a:route.points[i],b})));
  const occupied=[],result=new Map();
  const ordered=[...labels].sort((a,b)=>b.width*b.height-a.width*a.height||a.id.localeCompare(b.id));
  for (const label of ordered) {
    if (!label.nearTarget) continue;
    const placement = placeAtArrow(label, pointsById.get(label.id) || [], segments, obstacles, occupied);
    if (placement) {
      occupied.push(placement.box);
      result.set(label.id, placement);
    }
  }
  for(const label of ordered){
    if (result.has(label.id)) continue;
    const points=pointsById.get(label.id)||[];
    const candidates=[];
    for(let i=1;i<points.length;i++){
      const a=points[i-1],b=points[i],horizontal=Math.abs(a.y-b.y)<.01,length=Math.abs(a.x-b.x)+Math.abs(a.y-b.y);
      for(const fraction of [.5,.3,.7,.15,.85]){
        const anchor={x:a.x+(b.x-a.x)*fraction,y:a.y+(b.y-a.y)*fraction};
        for(const offset of [-1,1,-2,2,-3,3,-4,4,-5,5,-6,6]){
          const p={x:anchor.x+(horizontal?0:offset*(label.width/2+12)),y:anchor.y+(horizontal?offset*(label.height/2+12):0)},box=boxAt(p,label.width,label.height);
          if(obstacles.some(n=>overlap(box,n,12))||occupied.some(n=>overlap(box,n,10)))continue;
          const crossings=segments.filter(s=>intersects(s.a,s.b,box)).length;
          const targetDistance = label.nearTarget ? distance(p, points.at(-1)) : 0;
          candidates.push({p,box,anchor,score:crossings*100000+targetDistance+distance(p,anchor)+(horizontal?0:80)+Math.max(0,(horizontal?label.width:label.height)+24-length)*2});
        }
      }
    }
    candidates.sort((a,b)=>a.score-b.score);
    let chosen=candidates[0];
    // A growing search preserves the full label even in a dense graph, without covering another label or node.
    if(!chosen){
      const anchor=points[Math.floor(points.length/2)]||{x:0,y:0};
      search:for(let radius=1;radius<10000;radius++)for(const side of [-1,1]){
        const p={x:anchor.x,y:anchor.y+side*radius*(label.height+16)},box=boxAt(p,label.width,label.height);
        if(obstacles.some(n=>overlap(box,n,12))||occupied.some(n=>overlap(box,n,10)))continue;
        chosen={p,box,anchor,score:0};break search;
      }
    }
    if(chosen){occupied.push(chosen.box);result.set(label.id,chosen);}
  }
  return result;
}
