// Screenshot of the page region that holds the marks, an annotated copy with numbered outlines,
// and a zoomed crop per mark. Everything is best effort: if the page cannot be rendered to an
// image (cross-origin fonts or images, very large pages) the feedback is still sent without one.

const ACCENT = '#f0452b';
const MAX_HEIGHT = 4000;          // CSS px of page captured at most
const TEXT_INPUT = /^(text|search|email|tel|url|number|password|date|datetime-local|month|time|week|)$/i;

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('Screenshot timed out')), ms))]);

function encode(canvas, quality = 0.82) {
  let url = canvas.toDataURL('image/webp', quality);
  if (!url.startsWith('data:image/webp')) url = canvas.toDataURL('image/jpeg', quality); // Safari has no WebP encoder
  return url;
}

// The page clone is what gets drawn, so private content is replaced there, never on the live page.
function maskClone(maskInputs) {
  return (cloned) => {
    if (!cloned || cloned.nodeType !== 1) return;
    const tag = cloned.localName;
    if (cloned.hasAttribute?.('data-redlinez-mask')) {
      cloned.style.filter = 'blur(10px)';
      return;
    }
    const type = cloned.getAttribute?.('type') || '';
    const secret = tag === 'input' && /^password$/i.test(type);
    if (!secret && !maskInputs) return;
    if (tag === 'input' && TEXT_INPUT.test(type)) {
      const v = cloned.value || cloned.getAttribute('value') || '';
      const dots = '•'.repeat(Math.min(v.length, 24));
      cloned.value = dots;
      cloned.setAttribute('value', dots);
    } else if (tag === 'textarea') {
      const dots = '•'.repeat(Math.min((cloned.value || cloned.textContent || '').length, 60));
      cloned.value = dots;
      cloned.textContent = dots;
    }
  };
}

function outline(ctx, r, n, scale) {
  ctx.save();
  ctx.lineWidth = Math.max(2, 2.5 * scale);
  ctx.strokeStyle = ACCENT;
  ctx.setLineDash([]);
  ctx.strokeRect(r.x, r.y, r.w, r.h);
  const rad = 11 * scale;
  const cx = Math.min(Math.max(r.x, rad + 1), ctx.canvas.width - rad - 1);
  const cy = Math.min(Math.max(r.y, rad + 1), ctx.canvas.height - rad - 1);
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
  ctx.restore();
}

/**
 * marks: [{ n, pageRect: {x, y, w, h} }] in page (document) CSS pixels.
 * Returns { size, region, scale, screenshot, annotated, crops: { n: dataUrl }, rects: { n: rect in image px } }.
 */
export async function capturePage({ marks, host, maskInputs = true, timeout = 12000 }) {
  const { domToCanvas } = await import('modern-screenshot');
  const doc = document.documentElement;
  const vw = doc.clientWidth || window.innerWidth;
  const vh = window.innerHeight;
  let top = window.scrollY;
  let bottom = top + vh;
  for (const m of marks) {
    top = Math.min(top, m.pageRect.y - 24);
    bottom = Math.max(bottom, m.pageRect.y + m.pageRect.h + 24);
  }
  top = Math.max(0, Math.floor(top));
  bottom = Math.min(Math.max(doc.scrollHeight, top + vh), Math.ceil(bottom));
  if (bottom - top > MAX_HEIGHT) { top = window.scrollY; bottom = top + vh; } // marks are too far apart: keep the viewport
  const region = { x: window.scrollX, y: top, w: vw, h: bottom - top };
  const scale = region.h > vh * 1.5 ? 1 : Math.min(window.devicePixelRatio || 1, 2);

  const bg = getComputedStyle(document.body).backgroundColor;
  const rootBg = getComputedStyle(doc).backgroundColor;
  const clear = (c) => !c || c === 'transparent' || /rgba\(.*,\s*0\)$/.test(c);
  const clean = await withTimeout(domToCanvas(doc, {
    width: region.w,
    height: region.h,
    scale,
    backgroundColor: clear(rootBg) ? (clear(bg) ? '#ffffff' : bg) : rootBg,
    filter: (node) => node !== host,
    style: { transform: `translate(${-region.x}px, ${-region.y}px)`, transformOrigin: '0 0', width: `${doc.scrollWidth}px`, height: `${doc.scrollHeight}px` },
    onCloneEachNode: maskClone(maskInputs),
    timeout: 6000,
  }), timeout);

  const toImage = (r) => ({ x: (r.x - region.x) * scale, y: (r.y - region.y) * scale, w: r.w * scale, h: r.h * scale });
  const inside = (r) => r.x < clean.width && r.y < clean.height && r.x + r.w > 0 && r.y + r.h > 0;

  const annotated = document.createElement('canvas');
  annotated.width = clean.width;
  annotated.height = clean.height;
  const actx = annotated.getContext('2d');
  actx.drawImage(clean, 0, 0);

  const crops = {};
  const rects = {};
  for (const m of marks) {
    const r = toImage(m.pageRect);
    rects[m.n] = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
    if (!inside(r)) continue;
    outline(actx, r, m.n, scale);
    // Zoomed crop: the mark with some surroundings so the agent can recognise the place.
    const pad = 70 * scale;
    const cx = Math.max(0, Math.floor(r.x - pad));
    const cy = Math.max(0, Math.floor(r.y - pad));
    const cw = Math.min(clean.width - cx, Math.ceil(r.w + pad * 2));
    const ch = Math.min(clean.height - cy, Math.ceil(r.h + pad * 2));
    if (cw < 4 || ch < 4) continue;
    const crop = document.createElement('canvas');
    crop.width = cw;
    crop.height = ch;
    const cctx = crop.getContext('2d');
    cctx.drawImage(clean, cx, cy, cw, ch, 0, 0, cw, ch);
    outline(cctx, { x: r.x - cx, y: r.y - cy, w: r.w, h: r.h }, m.n, scale);
    crops[m.n] = encode(crop, 0.85);
  }
  return {
    size: { w: clean.width, h: clean.height }, region, scale,
    screenshot: encode(clean), annotated: encode(annotated), crops, rects,
  };
}
