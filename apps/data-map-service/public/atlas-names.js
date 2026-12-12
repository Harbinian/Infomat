// The atlas renderer supplies projected positions in SVG pixels on every camera update.
function drawObjectNames({dots, wanted, all, selected, relatedIds, edge, occupied, width, height, labels, textCtx, make}) {
  const visible = dots.filter(({p}) => p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height);
  const active = id => id === selected || id === edge?.s || id === edge?.t;
  const wantedIds = new Set(wanted);
  const objects = visible.filter(({n}) => all || wantedIds.has(n.id))
    .sort((a, b) => Number(active(b.n.id)) - Number(active(a.n.id)) || a.n.id.localeCompare(b.n.id));
  const obstacles = [...occupied, ...visible.map(({p, r}) => ({
    x:p.x-r-2, y:p.y-r-2, w:2*r+4, h:2*r+4
  }))];
  const leaders = make('g', {'aria-hidden':'true', class:'object-name-leaders'});
  labels.prepend(leaders);
  const gap = 3, lineHeight = 19;
  function fits(box) {
    return !obstacles.some(other => box.x < other.x+other.w && other.x < box.x+box.w &&
      box.y < other.y+other.h && other.y < box.y+box.h);
  }
  function place(p, radius, w) {
    // Search outwards from the sphere. The centered candidate also fits labels near a viewport edge.
    const maxX = width-w-gap, maxY = height-lineHeight-24;
    if (maxX < gap || maxY < gap) return null;
    const clamp = (v, hi) => Math.max(gap, Math.min(v, hi));
    const right = p.x+radius+gap, left = p.x-radius-gap-w, outward = p.x >= width/2;
    for (let ring = 0; ring <= Math.ceil(Math.max(width/28, height/lineHeight)); ring++) {
      for (let col = ring; col >= 0; col--) {
        const dy = (ring-col)*lineHeight;
        for (const offsetY of dy ? [-dy, dy] : [0]) {
          const y = clamp(p.y-lineHeight/2+offsetY, maxY);
          const positions = outward ? [right+col*28, left-col*28] : [left-col*28, right+col*28];
          if (!col) positions.push(p.x-w/2);
          for (const x of positions) {
            const box = {x:clamp(x, maxX), y, w, h:lineHeight};
            if (fits(box)) return box;
          }
        }
      }
    }
    return null;
  }
  for (const {n, p, r} of objects) {
    const emphasized = active(n.id);
    const muted = Boolean(selected) && !relatedIds.has(n.id);
    const prefix = n.id === edge?.s ? '起点 · ' : n.id === edge?.t ? '终点 · ' : '';
    const name = prefix + n.t;
    textCtx.font = (emphasized ? '600 13px' : '400 12px') + ' "Microsoft YaHei",sans-serif';
    const box = place(p, r, Math.ceil(textCtx.measureText(name).width)+6);
    if (!box) continue;
    obstacles.push(box);
    const x = Math.max(box.x+2, Math.min(p.x, box.x+box.w-2));
    const y = Math.max(box.y+3, Math.min(p.y, box.y+box.h-3));
    const dx = x-p.x, dy = y-p.y, length = Math.hypot(dx, dy);
    if (length > r+8) leaders.append(make('line', {
      x1:p.x+dx*r/length, y1:p.y+dy*r/length, x2:x, y2:y, class:muted ? 'muted' : ''
    }));
    let nameClass = 'object-name';
    if (emphasized) nameClass += ' emphasized';
    else if (selected) nameClass += muted ? ' muted' : ' related';
    labels.append(make('text', {x:box.x+3, y:box.y+14, 'data-object-name':n.id, class:nameClass}, name));
  }
}
