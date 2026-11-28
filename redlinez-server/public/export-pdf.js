// Redlinez dashboard: export feedback (to-dos and their status) as one PDF, built in the browser with
// jsPDF, which this server serves itself (no third-party CDN). Loaded only when someone exports.
//
// PDF standard fonts only cover Latin text. Any line with other characters (Bengali, Arabic, CJK,
// emoji …) is drawn with the browser's own fonts onto a canvas and placed as an image, so every
// language comes out right.

const A4 = { w: 210, h: 297 };
const M = { x: 16, top: 18, bottom: 18 };
const W = A4.w - M.x * 2;
const ACCENT = [240, 69, 43];
const INK = [31, 33, 29];
const MUTED = [107, 110, 102];
const LINE = [211, 212, 203];
const SOFT = [246, 245, 240];
const STATUS_LABEL = { open: 'Open', in_progress: 'In progress', partial: 'Partially done', review: 'Waiting for confirmation', done: 'Done', wontfix: "Won't fix" };
const STATUS_COLOR = { open: ACCENT, in_progress: [47, 111, 196], partial: [47, 111, 196], review: [184, 121, 18], done: [46, 139, 87], wontfix: MUTED, pending: [184, 121, 18] };
const TYPE_LABEL = { element: 'Selected element', box: 'Drawn box', pen: 'Freehand drawing', arrow: 'Arrow', text: 'Text on the page' };
const ACTIVE = ['open', 'in_progress', 'partial'];
const PX_PER_MM = 96 / 25.4;

// Characters the built-in Helvetica can print (WinAnsi).
const WIN_ANSI = /^[\n\r\t\x20-\x7E -ÿŒœŠšŸŽžƒˆ˜–—‘-‚“-„†-•…‰‹›€™]*$/;

/** Which group a request is in: the same rules as the dashboard tabs. */
export function groupOf(r) {
  if (!r.approved) return 'approve';
  if (r.marks.some((m) => ACTIVE.includes(m.status))) return 'todo';
  if (r.marks.some((m) => m.status === 'review')) return 'confirm';
  return 'done';
}
const GROUP_LABEL = { todo: 'To do', confirm: 'Confirm', approve: 'Needs approval', done: 'Done' };

let loading = null;
function loadJsPdf(src) {
  if (window.jspdf?.jsPDF) return Promise.resolve(window.jspdf.jsPDF);
  loading ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => (window.jspdf?.jsPDF ? resolve(window.jspdf.jsPDF) : reject(new Error('The PDF library did not load')));
    s.onerror = () => { loading = null; reject(new Error('Could not load the PDF library')); };
    document.head.append(s);
  });
  return loading;
}

// Screenshot → JPEG data URL, at most 1600 px wide (keeps the PDF small).
async function imageData(url) {
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) return null;
    const bmp = await createImageBitmap(await res.blob());
    const scale = Math.min(1, 1600 / bmp.width);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * scale));
    c.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    return { data: c.toDataURL('image/jpeg', 0.82), w: c.width, h: c.height };
  } catch {
    return null;
  }
}

class Writer {
  constructor(JsPDF, { title, footer }) {
    this.doc = new JsPDF({ unit: 'mm', format: 'a4', compress: true });
    this.doc.setProperties({ title, creator: 'Redlinez', subject: 'Feedback report' });
    this.footer = footer;
    this.y = M.top;
    this.measure = document.createElement('canvas').getContext('2d');
  }

  get bottom() { return A4.h - M.bottom; }
  room(h) { if (this.y + h > this.bottom) this.page(); }
  page() { this.doc.addPage(); this.y = M.top; }
  gap(h) { this.y += h; }

  font(size, style = 'normal', color = INK) {
    this.doc.setFont('helvetica', style);
    this.doc.setFontSize(size);
    this.doc.setTextColor(...color);
  }

  /** Wrapped text at x, width w. Moves y down. Non-Latin lines are drawn as images. */
  text(str, { size = 10, style = 'normal', color = INK, x = M.x, w = W, lineGap = 1.35 } = {}) {
    const s = String(str ?? '').replace(/\r\n?/g, '\n').trim();
    if (!s) return;
    const lh = (size * 0.3528) * lineGap; // pt → mm
    if (WIN_ANSI.test(s)) {
      this.font(size, style, color);
      for (const line of this.doc.splitTextToSize(s, w)) {
        this.room(lh);
        this.doc.text(line, x, this.y + lh * 0.78);
        this.y += lh;
      }
      return;
    }
    // Draw with the browser's fonts: wrap by measured width, one image per line.
    const px = size * 0.3528 * PX_PER_MM;
    const ctxFont = `${style === 'bold' ? 700 : 400} ${px}px system-ui, -apple-system, "Segoe UI", "Noto Sans", "Noto Sans Bengali", "Noto Color Emoji", sans-serif`;
    this.measure.font = ctxFont;
    const maxPx = w * PX_PER_MM;
    const lines = [];
    for (const para of s.split('\n')) {
      let cur = '';
      for (const word of para.split(/(\s+)/)) {
        const next = cur + word;
        if (cur && this.measure.measureText(next).width > maxPx) { lines.push(cur.trimEnd()); cur = word.trimStart(); } else cur = next;
        while (this.measure.measureText(cur).width > maxPx && cur.length > 1) { // a single very long word
          let cut = cur.length - 1;
          while (cut > 1 && this.measure.measureText(cur.slice(0, cut)).width > maxPx) cut--;
          lines.push(cur.slice(0, cut)); cur = cur.slice(cut);
        }
      }
      lines.push(cur);
    }
    const k = 2.5; // sharp in print, still small
    for (const line of lines) {
      this.room(lh);
      if (line.trim()) {
        const c = document.createElement('canvas');
        const ctx = c.getContext('2d');
        ctx.font = ctxFont;
        const tw = Math.min(maxPx, Math.ceil(ctx.measureText(line).width) + 2);
        c.width = Math.max(1, Math.ceil(tw * k));
        c.height = Math.ceil(lh * PX_PER_MM * k);
        ctx.fillStyle = '#fff'; // opaque: no transparency mask, half the size
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.scale(k, k);
        ctx.font = ctxFont;
        ctx.fillStyle = `rgb(${color.join(',')})`;
        ctx.textBaseline = 'middle';
        ctx.fillText(line, 0, (lh * PX_PER_MM) / 2);
        this.doc.addImage(c, 'PNG', x, this.y, tw / PX_PER_MM, lh, undefined, 'SLOW');
      }
      this.y += lh;
    }
  }

  /** A small coloured label; returns its width. Does not move y. */
  pill(label, x, y, color) {
    this.font(7.5, 'bold', color);
    const w = this.doc.getTextWidth(label) + 4;
    this.doc.setDrawColor(...color);
    this.doc.setLineWidth(0.3);
    this.doc.roundedRect(x, y, w, 4.6, 1.2, 1.2, 'S');
    this.doc.text(label, x + 2, y + 3.25);
    return w;
  }

  rule(color = LINE) {
    this.doc.setDrawColor(...color);
    this.doc.setLineWidth(0.25);
    this.doc.line(M.x, this.y, A4.w - M.x, this.y);
  }

  finish() {
    const n = this.doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
      this.doc.setPage(i);
      this.font(7.5, 'normal', MUTED);
      this.doc.text(this.footer, M.x, A4.h - 9);
      this.doc.text(`Page ${i} of ${n}`, A4.w - M.x, A4.h - 9, { align: 'right' });
    }
  }
}

/**
 * Build the PDF and start the download.
 *   requests      the requests to include (already filtered), newest first
 *   siteName      id → website name
 *   options       { scope label, website label, screenshots, serverName, jspdfSrc, onProgress }
 */
export async function exportPdf(requests, siteName, options) {
  const JsPDF = await loadJsPdf(options.jspdfSrc);
  const now = new Date();
  const stamp = now.toISOString().slice(0, 10);
  const serverName = options.serverName || 'Redlinez';
  const w = new Writer(JsPDF, { title: `Redlinez feedback ${stamp}`, footer: `${serverName} · feedback report · ${now.toLocaleString()}` });
  const doc = w.doc;

  // ---------- summary ----------
  doc.setFillColor(...ACCENT);
  doc.rect(0, 0, A4.w, 4, 'F');
  w.y = 20;
  w.text('Feedback report', { size: 22, style: 'bold' });
  w.gap(1);
  w.text(serverName, { size: 11, color: MUTED });
  w.gap(5);
  const facts = [
    ['Created', now.toLocaleString()],
    ['Showing', options.scope],
    ['Website', options.website],
    ['Requests', String(requests.length)],
    ['Marks', String(requests.reduce((n, r) => n + r.marks.length, 0))],
  ];
  for (const [k, v] of facts) {
    const y0 = w.y;
    w.text(k, { size: 9.5, color: MUTED, w: 30 });
    w.y = y0;
    w.text(v, { size: 9.5, x: M.x + 32, w: W - 32 });
  }
  w.gap(6);

  // counts per group and per mark status
  const groups = ['todo', 'confirm', 'approve', 'done'];
  const byGroup = Object.fromEntries(groups.map((g) => [g, requests.filter((r) => groupOf(r) === g).length]));
  const markCount = {};
  for (const r of requests) for (const m of r.marks) markCount[m.status] = (markCount[m.status] || 0) + 1;
  const boxW = (W - 3 * 4) / 4;
  groups.forEach((g, i) => {
    const x = M.x + i * (boxW + 4);
    doc.setFillColor(...SOFT);
    doc.setDrawColor(...LINE);
    doc.roundedRect(x, w.y, boxW, 20, 2, 2, 'FD');
    w.font(18, 'bold', g === 'approve' ? STATUS_COLOR.pending : g === 'todo' ? ACCENT : g === 'confirm' ? STATUS_COLOR.review : STATUS_COLOR.done);
    doc.text(String(byGroup[g]), x + 4, w.y + 10);
    w.font(8.5, 'normal', MUTED);
    doc.text(GROUP_LABEL[g], x + 4, w.y + 16);
  });
  w.gap(26);
  const markLine = Object.keys(STATUS_LABEL).filter((s) => markCount[s]).map((s) => `${STATUS_LABEL[s]}: ${markCount[s]}`).join('   ·   ');
  if (markLine) { w.text(`Marks by status — ${markLine}`, { size: 9, color: MUTED }); w.gap(4); }

  // per website (when there is more than one)
  const sites = [...new Set(requests.map((r) => r.projectId))];
  if (sites.length > 1) {
    w.text('By website', { size: 12, style: 'bold' });
    w.gap(1.5);
    for (const id of sites) {
      const rs = requests.filter((r) => r.projectId === id);
      const c = Object.fromEntries(groups.map((g) => [g, rs.filter((r) => groupOf(r) === g).length]));
      w.text(`${siteName(id)} — ${rs.length} request${rs.length === 1 ? '' : 's'}: ${c.todo} to do, ${c.confirm} to confirm, ${c.approve} to approve, ${c.done} done`, { size: 9.5 });
    }
    w.gap(4);
  }

  // contents
  if (requests.length) {
    w.text('Contents', { size: 12, style: 'bold' });
    w.gap(1.5);
    requests.forEach((r, i) => {
      const done = r.marks.filter((m) => !ACTIVE.includes(m.status)).length;
      w.text(`${i + 1}.  ${r.title || '(no title)'}   —   ${GROUP_LABEL[groupOf(r)]} · ${done}/${r.marks.length} marks finished · ${siteName(r.projectId)}`, { size: 9 });
    });
  } else {
    w.text('Nothing matches this filter.', { size: 10, color: MUTED });
  }

  // ---------- one section per request ----------
  for (let i = 0; i < requests.length; i++) {
    const r = requests[i];
    options.onProgress?.(i + 1, requests.length);
    w.page();
    const group = groupOf(r);
    w.font(9, 'bold', MUTED);
    doc.text(`${i + 1} / ${requests.length}`, M.x, w.y + 3);
    let px = M.x + 16;
    px += w.pill(GROUP_LABEL[group], px, w.y, group === 'approve' ? STATUS_COLOR.pending : STATUS_COLOR[r.status] || INK) + 2;
    if (group !== 'approve' && STATUS_LABEL[r.status] !== GROUP_LABEL[group]) px += w.pill(STATUS_LABEL[r.status] || r.status, px, w.y, STATUS_COLOR[r.status] || INK) + 2;
    if (r.security && r.security.risk !== 'none') w.pill(`Security scan: ${r.security.risk} risk`, px, w.y, r.security.risk === 'high' ? ACCENT : STATUS_COLOR.pending);
    w.gap(8);
    w.text(r.title || '(no title)', { size: 15, style: 'bold' });
    w.gap(1.5);
    const rep = r.reporter || {};
    const meta = [
      ['Website', siteName(r.projectId)],
      ['Page', [r.page?.url, r.page?.title && `"${r.page.title}"`].filter(Boolean).join('  ') || '—'],
      ['Sent by', [rep.name || rep.id || 'Anonymous visitor', rep.email, rep.verified ? '(verified)' : ''].filter(Boolean).join(' · ')],
      ['Sent', new Date(r.createdAt).toLocaleString() + (r.updatedAt && r.updatedAt !== r.createdAt ? `   ·   last change ${new Date(r.updatedAt).toLocaleString()}` : '')],
      ['Progress', `${r.marks.filter((m) => !ACTIVE.includes(m.status)).length} of ${r.marks.length} marks finished`],
      ['Id', r.id],
    ];
    for (const [k, v] of meta) {
      const y0 = w.y;
      w.text(k, { size: 8.5, color: MUTED, w: 22 });
      const yk = w.y;
      w.y = y0;
      w.text(v, { size: 8.5, x: M.x + 24, w: W - 24 });
      w.y = Math.max(w.y, yk);
    }
    w.gap(3);

    if (r.security?.flags?.length) {
      w.text('Security scan (feedback from an unknown visitor):', { size: 9, style: 'bold', color: r.security.risk === 'high' ? ACCENT : STATUS_COLOR.pending });
      for (const f of r.security.flags) w.text(`•  [${f.level}] ${f.what} (${f.where.join(', ')})`, { size: 8.5, x: M.x + 3, w: W - 3 });
      w.gap(3);
    }

    if (r.note) {
      w.text('Overall note', { size: 10, style: 'bold' });
      w.gap(0.5);
      w.text(r.note, { size: 9.5 });
      w.gap(3);
    }

    if (options.screenshots && (r.image?.annotated || r.image?.screenshot)) {
      const rel = r.image.annotated || r.image.screenshot;
      const img = await imageData(`/files/${r.id}/${rel.split('/').slice(2).join('/')}`);
      if (img) {
        let iw = W, ih = (img.h / img.w) * W;
        const maxH = 95;
        if (ih > maxH) { ih = maxH; iw = (img.w / img.h) * maxH; }
        w.room(ih + 2);
        doc.setDrawColor(...LINE);
        doc.addImage(img.data, 'JPEG', M.x, w.y, iw, ih, undefined, 'FAST');
        doc.rect(M.x, w.y, iw, ih, 'S');
        w.gap(ih + 4);
      }
    }

    w.text(`Marks (${r.marks.length})`, { size: 11, style: 'bold' });
    w.gap(2);
    for (const m of r.marks) {
      w.room(16);
      w.rule();
      w.gap(2.5);
      const y0 = w.y;
      doc.setFillColor(...ACCENT);
      doc.circle(M.x + 3, y0 + 3, 3, 'F');
      w.font(8, 'bold', [255, 255, 255]);
      doc.text(String(m.n), M.x + 3, y0 + 4.1, { align: 'center' });
      const sx = M.x + 9;
      const sw = w.pill(STATUS_LABEL[m.status] || m.status, sx, y0 + 0.7, STATUS_COLOR[m.status] || INK);
      w.font(8.5, 'normal', MUTED);
      doc.text(TYPE_LABEL[m.type] || m.type, sx + sw + 3, y0 + 4);
      w.y = y0 + 7.5;
      const tx = M.x + 9, tw = W - 9;
      if (m.type === 'text' && m.label) w.text(`Text on the page: "${m.label}"`, { size: 9.5, x: tx, w: tw, style: 'bold' });
      w.text(m.comment || '(no comment)', { size: 10, x: tx, w: tw, color: m.comment ? INK : MUTED });
      const t = m.target || {};
      const where = [
        t.component && `Component: ${t.component}`,
        t.selector && `Selector: ${t.selector}`,
        t.text && `Text: "${String(t.text).slice(0, 160)}"`,
        m.type === 'arrow' && m.from && `From: ${m.from.component || m.from.selector || m.from.tag || 'element'}`,
      ].filter(Boolean);
      if (where.length) { w.gap(0.8); for (const line of where) w.text(line, { size: 8, x: tx, w: tw, color: MUTED }); }
      if (m.agentNote) { w.gap(1); w.text(`Agent: ${m.agentNote}`, { size: 9, x: tx, w: tw, color: [47, 111, 196] }); }
      if (m.userFeedback) { w.gap(1); w.text(`Reviewer feedback: ${m.userFeedback}`, { size: 9, x: tx, w: tw, color: STATUS_COLOR.review }); }
      w.gap(2.5);
    }
    if (r.resolutionNote) {
      w.room(12);
      w.rule();
      w.gap(2.5);
      w.text('Latest note', { size: 9.5, style: 'bold' });
      w.text(r.resolutionNote, { size: 9 });
    }
  }

  w.finish();
  const name = `redlinez-feedback-${stamp}.pdf`;
  doc.save(name);
  return { name, pages: doc.getNumberOfPages() };
}
