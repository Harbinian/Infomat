// Work in model coordinates so the breaks pan and zoom with the routed edges.
const gapRadius = 8;

function trackAt(tracks, position) {
  if (!tracks.has(position)) tracks.set(position, []);
  return tracks.get(position);
}

function spansBothSides(segments, position) {
  return segments.some(segment => segment.low < position) && segments.some(segment => segment.high > position);
}

export function findCrossings(routes) {
  const horizontal = new Map(), vertical = new Map();
  for (const { id, points } of routes) {
    let offset = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const alongX = a.y === b.y;
      const start = alongX ? a.x : a.y, end = alongX ? b.x : b.y;
      if (start === end) continue;
      trackAt(alongX ? horizontal : vertical, alongX ? a.y : a.x).push({
        id, start, offset, low: Math.min(start, end), high: Math.max(start, end)
      });
      offset += Math.abs(end - start);
    }
  }
  const crossings = [];
  for (const [x, column] of vertical) {
    for (const [y, row] of horizontal) {
      const across = row.filter(segment => segment.low <= x && x <= segment.high);
      if (!spansBothSides(across, x)) continue;
      const down = column.filter(segment => segment.low <= y && y <= segment.high);
      if (!spansBothSides(down, y)) continue;
      // Prefer breaking a straight leg. Include coincident legs and opposing elbows
      // so another edge cannot repaint a four-way junction at the same point.
      const cutVertical = down.some(segment => segment.low < y && y < segment.high)
        || !across.some(segment => segment.low < x && x < segment.high);
      crossings.push({x, y, cutVertical, segments: cutVertical ? down : across, through: cutVertical ? across : down});
    }
  }
  return crossings;
}

function dashPattern(length, gaps) {
  gaps.sort((a, b) => a[0] - b[0]);
  const pattern = [];
  let end = 0;
  for (const [left, right] of gaps) {
    if (right <= end) continue;
    if (pattern.length && left <= end) pattern[pattern.length - 1] += right - end;
    else pattern.push(left - end, right - left);
    end = right;
  }
  pattern.push(Math.max(0, length - end), 0);
  return pattern;
}

export function crossingDashPatterns(routes, crossings = findCrossings(routes)) {
  const gaps = new Map();
  for (const {x, y, cutVertical, segments} of crossings) {
    const position = cutVertical ? y : x;
    for (const {id, start, offset, low, high} of segments) {
      const center = offset + Math.abs(start - position);
      trackAt(gaps, id).push([Math.max(offset, center - gapRadius), Math.min(offset + high - low, center + gapRadius)]);
    }
  }
  const patterns = new Map();
  for (const {id, points, pending} of routes) {
    if (!gaps.has(id)) continue;
    const length = points.slice(1).reduce((sum, b, i) => sum + Math.hypot(b.x - points[i].x, b.y - points[i].y), 0);
    const intervals = gaps.get(id);
    if (pending) {
      for (let start = 7; start < length; start += 12) intervals.push([start, Math.min(start + 5, length)]);
    }
    patterns.set(id, dashPattern(length, intervals));
  }
  return patterns;
}

// Cytoscape hit-tests the whole polyline, including dashes. At a break the
// visible track owns the click, even if the renderer hit the interrupted edge.
export function edgeAtCrossing(crossings, hitId, point, tolerance) {
  if (!point) return hitId;
  let best = hitId, nearest = Infinity;
  for (const {x, y, cutVertical, segments, through} of crossings) {
    const along = cutVertical ? point.x : point.y;
    const dx = Math.abs(point.x - x), dy = Math.abs(point.y - y);
    if (Math.max(dx, dy) > gapRadius || (cutVertical ? dy : dx) > tolerance) continue;
    if (!segments.some(segment => segment.id === hitId)) continue;
    const candidates = through.filter(segment => segment.low <= along && along <= segment.high);
    if (!candidates.length || dx + dy >= nearest) continue;
    nearest = dx + dy;
    best = candidates.some(segment => segment.id === hitId) ? hitId : candidates[0].id;
  }
  return best;
}
