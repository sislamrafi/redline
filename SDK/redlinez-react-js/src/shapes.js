// Geometry and drawing for marks. Pure functions: no DOM access, so they run in tests and are
// shared by the live overlay (SVG) and the screenshot (canvas).
//
// A mark is one of:
//   element  a selected element            rect
//   box      a dragged rectangle           rect
//   pen      a freehand line               points[]
//   arrow    an arrow; the head is points[1]   points[2]
//   text     a text label placed on the page   points[1] + text

export const ACCENT = '#f0452b';
export const TYPES = ['element', 'box', 'pen', 'arrow', 'text'];
export const TEXT_FONT_PX = 15;

export function bboxOf(points) {
  if (!points?.length) return { x: 0, y: 0, w: 0, h: 0 };
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of points) {
    if (p.x < x1) x1 = p.x;
    if (p.y < y1) y1 = p.y;
    if (p.x > x2) x2 = p.x;
    if (p.y > y2) y2 = p.y;
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export const pathLength = (points) => points.reduce((sum, p, i) => (i ? sum + Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) : 0), 0);

/** Drop points closer than `min` px to the previous kept point (the last point is always kept). */
export function simplify(points, min = 2) {
  if (points.length <= 2) return points.slice();
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const last = out[out.length - 1];
    if (Math.hypot(points[i].x - last.x, points[i].y - last.y) >= min) out.push(points[i]);
  }
  out.push(points[points.length - 1]);
  return out;
}

/** The two side points of an arrow head ending at `to`. */
export function arrowHead(from, to, size = 14) {
  const a = Math.atan2(to.y - from.y, to.x - from.x);
  const spread = Math.PI / 7;
  return [
    { x: to.x - size * Math.cos(a - spread), y: to.y - size * Math.sin(a - spread) },
    { x: to.x - size * Math.cos(a + spread), y: to.y - size * Math.sin(a + spread) },
  ];
}

/** Approximate box of a text label anchored at its top-left point (used before it is measured). */
export function textBox(point, text, scale = 1) {
  const lines = String(text || ' ').split('\n').slice(0, 8);
  const longest = Math.max(...lines.map((l) => l.length), 1);
  const pad = 6 * scale;
  return { x: point.x, y: point.y, w: Math.min(longest, 60) * TEXT_FONT_PX * 0.56 * scale + pad * 2, h: lines.length * TEXT_FONT_PX * 1.3 * scale + pad * 2 };
}

/** Where a mark's number badge sits. */
export function badgePoint(mark, gap = 18) {
  // An arrow's badge sits just behind its tail, on the line, so it never covers the element the arrow starts from.
  if (mark.type === 'arrow' && mark.points?.length >= 2) {
    const a = mark.points[0], b = mark.points[1];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: a.x - ((b.x - a.x) / len) * gap, y: a.y - ((b.y - a.y) / len) * gap };
  }
  if ((mark.type === 'pen' || mark.type === 'text') && mark.points?.length) return mark.points[0];
  const r = mark.rect;
  return r ? { x: r.x, y: r.y } : { x: 0, y: 0 };
}

/** Bounding rectangle of any mark, in the same space as its rect/points. */
export function markBounds(mark) {
  if (mark.type === 'text' && mark.points?.length) return textBox(mark.points[0], mark.text);
  if ((mark.type === 'pen' || mark.type === 'arrow') && mark.points?.length) {
    const b = bboxOf(mark.points);
    const pad = mark.type === 'arrow' ? 14 : 4;
    return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
  }
  return mark.rect || { x: 0, y: 0, w: 0, h: 0 };
}

/** Move a mark by (dx, dy) and scale it by s: page coordinates → screenshot pixels, etc. */
export function transformMark(mark, { dx = 0, dy = 0, s = 1 } = {}) {
  const pt = (p) => ({ x: Math.round((p.x + dx) * s * 10) / 10, y: Math.round((p.y + dy) * s * 10) / 10 });
  const out = { ...mark };
  if (mark.rect) out.rect = { x: Math.round((mark.rect.x + dx) * s), y: Math.round((mark.rect.y + dy) * s), w: Math.round(mark.rect.w * s), h: Math.round(mark.rect.h * s) };
  if (mark.points) out.points = mark.points.map(pt);
  return out;
}

/** SVG path data for a pen or arrow mark (arrow includes its head). */
export function svgPath(mark) {
  const P = mark.points || [];
  if (!P.length) return '';
  const line = `M${P.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L')}`;
  if (mark.type !== 'arrow' || P.length < 2) return line;
  const from = P[P.length - 2], to = P[P.length - 1];
  const [a, b] = arrowHead(from, to);
  return `${line} M${a.x.toFixed(1)} ${a.y.toFixed(1)} L${to.x.toFixed(1)} ${to.y.toFixed(1)} L${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
}

function badge(ctx, p, n, scale) {
  const rad = 11 * scale;
  const cx = Math.min(Math.max(p.x, rad + 1), ctx.canvas.width - rad - 1);
  const cy = Math.min(Math.max(p.y, rad + 1), ctx.canvas.height - rad - 1);
  ctx.beginPath();
  ctx.arc(cx, cy, rad, 0, Math.PI * 2);
  ctx.fillStyle = ACCENT;
  ctx.fill();
  ctx.lineWidth = 1.5 * scale;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.font = `700 ${12 * scale}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(n), cx, cy + 0.5 * scale);
}

/** Draw one mark onto a 2D canvas context. Coordinates must already be in canvas pixels. */
export function drawMark(ctx, mark, scale = 1) {
  ctx.save();
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = Math.max(2, 2.5 * scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash?.([]);
  const P = mark.points || [];
  if (mark.type === 'pen' || mark.type === 'arrow') {
    ctx.beginPath();
    P.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
    if (mark.type === 'arrow' && P.length >= 2) {
      const to = P[P.length - 1];
      const [a, b] = arrowHead(P[P.length - 2], to, 14 * scale);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(to.x, to.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  } else if (mark.type === 'text' && P.length) {
    const lines = String(mark.text || '').split('\n').slice(0, 8);
    const fs = TEXT_FONT_PX * scale;
    const pad = 6 * scale;
    ctx.font = `600 ${fs}px system-ui, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width), 10) + pad * 2;
    const h = lines.length * fs * 1.3 + pad * 2;
    ctx.fillStyle = 'rgba(255,255,255,0.94)';
    ctx.fillRect(P[0].x, P[0].y, w, h);
    ctx.lineWidth = 1.5 * scale;
    ctx.strokeRect(P[0].x, P[0].y, w, h);
    ctx.fillStyle = ACCENT;
    lines.forEach((l, i) => ctx.fillText(l, P[0].x + pad, P[0].y + pad + i * fs * 1.3));
  } else if (mark.rect) {
    ctx.strokeRect(mark.rect.x, mark.rect.y, mark.rect.w, mark.rect.h);
  }
  badge(ctx, mark.type === 'text' && P.length ? { x: P[0].x, y: P[0].y } : badgePoint(mark, 18 * scale), mark.n, scale);
  ctx.restore();
}
