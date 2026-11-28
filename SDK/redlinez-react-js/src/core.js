// The Redlinez overlay: framework-free, lives in a Shadow DOM so the page's CSS cannot touch it.
// People click an element or drag a box, write what should change, and send. Each mark is posted
// to a Redlinez server together with the element's selector, React component and a screenshot.

import { describeElement, isMasked } from './describe.js';
import { installDiagnostics, readDiagnostics } from './diagnostics.js';

export const SDK_VERSION = '0.1.1';
export const LOCAL_SERVER = 'http://localhost:4480';
export const CLOUD_SERVER = 'https://api.redlinez.dev';
const HOST_TAG = 'redlinez-root';
const DRAG_PX = 6;

const CSS_TEXT = `
:host { all: initial; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.rz { font: 14px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; color: #1f211d; }
button { font: inherit; cursor: pointer; }
button:focus-visible, textarea:focus-visible, input:focus-visible { outline: 2px solid #f0452b; outline-offset: 2px; }
.launch { position: fixed; left: 0; top: 0; z-index: 2147483646; touch-action: none; user-select: none; -webkit-user-select: none; cursor: grab; display: flex; align-items: center; gap: 7px; padding: 9px 14px 9px 11px;
  border: 0; border-radius: 999px; background: #1f211d; color: #fff; font-weight: 600; box-shadow: 0 4px 18px rgb(0 0 0 / .28); }
.launch.dragging { cursor: grabbing; box-shadow: 0 8px 28px rgb(0 0 0 / .38); }
.launch:hover { background: #000; }
.dot { width: 10px; height: 10px; border-radius: 50%; background: #f0452b; }
.layer { position: fixed; inset: 0; z-index: 2147483645; cursor: crosshair; touch-action: none; }
.hover { position: fixed; pointer-events: none; border: 2px solid #f0452b; background: rgb(240 69 43 / .10); border-radius: 3px; }
.tag { position: fixed; pointer-events: none; background: #1f211d; color: #fff; font-size: 11.5px; padding: 2px 7px; border-radius: 5px; white-space: nowrap; max-width: 60vw; overflow: hidden; text-overflow: ellipsis; }
.drag { position: fixed; pointer-events: none; border: 2px dashed #f0452b; background: rgb(240 69 43 / .10); }
.mark { position: fixed; pointer-events: none; border: 2.5px solid #f0452b; border-radius: 3px; z-index: 2147483646; }
.badge { position: absolute; top: -13px; left: -13px; width: 26px; height: 26px; border-radius: 50%; border: 2px solid #fff; background: #f0452b; color: #fff;
  font-weight: 700; font-size: 13px; display: grid; place-items: center; pointer-events: auto; padding: 0; box-shadow: 0 1px 4px rgb(0 0 0 / .3); }
.bar { position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); z-index: 2147483647; display: flex; align-items: center; gap: 10px; max-width: calc(100vw - 24px);
  padding: 8px 8px 8px 14px; background: #1f211d; color: #fff; border-radius: 14px; box-shadow: 0 6px 24px rgb(0 0 0 / .35); cursor: default; }
.hint { white-space: nowrap; font-size: 13px; }
.count { color: #ffb4a6; font-weight: 600; white-space: nowrap; font-size: 13px; }
.note { width: 210px; min-width: 60px; flex: 1 1 auto; border: 1px solid #55584f; background: #2b2d28; color: #fff; border-radius: 9px; padding: 6px 9px; font: inherit; }
.note::placeholder { color: #a9ac9f; }
.btn { border: 1px solid #55584f; background: transparent; color: #fff; border-radius: 9px; padding: 6px 12px; white-space: nowrap; }
.btn.send { background: #f0452b; border-color: #f0452b; font-weight: 600; }
.btn:disabled { opacity: .45; cursor: default; }
.pop { position: fixed; z-index: 2147483647; width: 300px; max-width: calc(100vw - 16px); background: #fff; border: 1px solid #d3d4cb; border-radius: 12px; padding: 10px;
  box-shadow: 0 8px 30px rgb(0 0 0 / .28); cursor: default; }
.pop .what { font-size: 12px; color: #6b6e66; margin-bottom: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pop textarea { width: 100%; min-height: 72px; resize: vertical; border: 1px solid #d3d4cb; border-radius: 8px; padding: 7px 9px; font: inherit; color: #1f211d; background: #fff; }
.pop .row { display: flex; justify-content: space-between; gap: 8px; margin-top: 8px; }
.pop .btn { color: #1f211d; border-color: #d3d4cb; }
.pop .btn.send { color: #fff; }
.toast { position: fixed; bottom: 76px; left: 50%; transform: translateX(-50%); z-index: 2147483647; background: #1f211d; color: #fff; padding: 10px 16px; border-radius: 10px;
  box-shadow: 0 6px 24px rgb(0 0 0 / .35); max-width: calc(100vw - 24px); }
.toast.err { background: #a3261a; }
@media (max-width: 640px) { .hint { display: none; } .note { width: 110px; } }
@media (prefers-reduced-motion: no-preference) { .launch { transition: background .15s; } }
`;

function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...kids.filter(Boolean));
  return node;
}

function parseHotkey(spec) {
  if (!spec) return null;
  const parts = String(spec).toLowerCase().split('+').map((s) => s.trim());
  const key = parts.pop();
  return { key, alt: parts.includes('alt') || parts.includes('option'), shift: parts.includes('shift'), ctrl: parts.includes('ctrl') || parts.includes('control'), meta: parts.includes('meta') || parts.includes('cmd') };
}
const hotkeyHit = (h, e) => h && e.altKey === h.alt && e.shiftKey === h.shift && e.ctrlKey === h.ctrl && e.metaKey === h.meta &&
  (e.code === `Key${h.key.toUpperCase()}` || e.key.toLowerCase() === h.key);

const storage = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

function anonId() {
  let id = storage.get('redlinez_anon_id');
  if (!id) {
    id = `anon-${(crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`).slice(0, 18)}`;
    storage.set('redlinez_anon_id', id);
  }
  return id;
}

// A team invite arrives once as ?redlinez=<token> and is remembered for later visits.
function inviteToken() {
  try {
    const fromUrl = new URLSearchParams(location.search).get('redlinez');
    if (fromUrl) storage.set('redlinez_invite', fromUrl);
  } catch { /* no location */ }
  return storage.get('redlinez_invite') || '';
}

/** Ask the server whether feedback is on for this project. Returns null when it cannot be reached. */
export async function fetchRemoteConfig({ serverUrl, projectKey, invite }) {
  const q = new URLSearchParams();
  if (projectKey) q.set('key', projectKey);
  if (invite) q.set('invite', invite);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  try {
    const res = await fetch(`${serverUrl}/api/config?${q}`, { signal: ctl.signal });
    return res.ok ? await res.json() : { enabled: false, error: res.status };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Mount the overlay. Returns { open, close, setUser, destroy }.
 * options: serverUrl, projectKey, mode ('dev' | 'team' | 'public'), user, userSignature, invite,
 *          hotkey ('alt+shift+f'), position ('right' | 'left'), label, build, maskInputs, screenshot
 */
export function mountRedlinez(options = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  window.__redlinez?.destroy();
  installDiagnostics();

  const opt = {
    mode: 'dev', hotkey: 'alt+shift+f', position: 'right', label: 'Feedback', maskInputs: true, screenshot: true,
    ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)),
  };
  opt.serverUrl = String(opt.serverUrl || (opt.mode === 'dev' ? LOCAL_SERVER : CLOUD_SERVER)).replace(/\/+$/, '');
  const hotkey = parseHotkey(opt.hotkey);
  let user = opt.user || null;
  let userSignature = opt.userSignature;

  const host = document.createElement(HOST_TAG);
  host.setAttribute('data-redlinez', '');
  const root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = CSS_TEXT;
  const ui = el('div', { class: 'rz' });
  root.append(style, ui);
  // Keys typed into our fields must not trigger the app's own shortcuts.
  for (const type of ['keydown', 'keyup', 'keypress']) ui.addEventListener(type, (e) => e.stopPropagation());

  const state = { active: false, sending: false, marks: [], editing: null, down: null, hoverEl: null, raf: 0, toastTimer: 0 };

  // ---------- pieces ----------
  const launch = el('button', {
    class: 'launch', type: 'button', 'aria-label': `${opt.label}: mark what should change`,
    title: `Click to mark what should change${opt.hotkey ? ` (${opt.hotkey})` : ''}. Drag to move.`,
  }, el('span', { class: 'dot' }), el('span', { text: opt.label }));
  const hoverBox = el('div', { class: 'hover', hidden: true });
  const hoverTag = el('div', { class: 'tag', hidden: true });
  const dragBox = el('div', { class: 'drag', hidden: true });
  const marksBox = el('div');
  const layer = el('div', { class: 'layer', hidden: true });
  const count = el('span', { class: 'count' });
  const noteInput = el('input', { class: 'note', type: 'text', placeholder: 'Overall note (optional)', 'aria-label': 'Overall note', maxlength: '2000' });
  const sendBtn = el('button', { class: 'btn send', type: 'button', text: 'Send', onclick: () => send() });
  const cancelBtn = el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => close() });
  const bar = el('div', { class: 'bar', hidden: true, role: 'toolbar', 'aria-label': 'Redlinez feedback' },
    el('span', { class: 'hint', text: 'Click an element or drag a box' }), count, noteInput, sendBtn, cancelBtn);
  const pop = el('div', { class: 'pop', hidden: true, role: 'dialog', 'aria-label': 'Comment for this mark' });
  const toast = el('div', { class: 'toast', hidden: true, role: 'status' });
  ui.append(launch, layer, hoverBox, hoverTag, dragBox, marksBox, bar, pop, toast);
  noteInput.addEventListener('input', refresh);
  for (const node of [bar, pop]) node.addEventListener('pointerdown', (e) => e.stopPropagation());

  const show = (node, on) => { node.hidden = !on; };
  const place = (node, r) => Object.assign(node.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
  const rectOf = (node) => { const b = node.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; };

  // ---------- the floating button: click to start marking, drag to move ----------
  // Its place is kept per site as a share of the window, so it lands in the same spot after a resize.
  const BUTTON_KEY = 'redlinez_button_pos';
  const EDGE = 12;
  const btn = { x: 0, y: 0, press: null, moved: false };
  function placeButton(x, y) {
    const w = launch.offsetWidth || 120, h = launch.offsetHeight || 40;
    btn.x = Math.min(Math.max(EDGE, x), Math.max(EDGE, window.innerWidth - w - EDGE));
    btn.y = Math.min(Math.max(EDGE, y), Math.max(EDGE, window.innerHeight - h - EDGE));
    launch.style.transform = `translate(${Math.round(btn.x)}px, ${Math.round(btn.y)}px)`;
  }
  function homeButton() {
    const w = launch.offsetWidth || 120, h = launch.offsetHeight || 40;
    let saved = null;
    try { saved = JSON.parse(storage.get(BUTTON_KEY) || 'null'); } catch { /* ignore */ }
    if (saved && Number.isFinite(saved.fx) && Number.isFinite(saved.fy)) {
      placeButton(saved.fx * (window.innerWidth - w), saved.fy * (window.innerHeight - h));
    } else {
      placeButton(opt.position === 'left' ? 18 : window.innerWidth - w - 18, window.innerHeight - h - 18);
    }
  }
  launch.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    btn.press = { id: e.pointerId, dx: e.clientX - btn.x, dy: e.clientY - btn.y, sx: e.clientX, sy: e.clientY };
    btn.moved = false;
    launch.setPointerCapture?.(e.pointerId);
  });
  launch.addEventListener('pointermove', (e) => {
    const p = btn.press;
    if (!p || p.id !== e.pointerId) return;
    if (!btn.moved && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) < 5) return;
    btn.moved = true;
    launch.classList.add('dragging');
    placeButton(e.clientX - p.dx, e.clientY - p.dy);
  });
  const endPress = (e) => {
    if (!btn.press || btn.press.id !== e.pointerId) return;
    btn.press = null;
    launch.classList.remove('dragging');
    if (btn.moved) {
      const w = launch.offsetWidth, h = launch.offsetHeight;
      storage.set(BUTTON_KEY, JSON.stringify({
        fx: btn.x / Math.max(1, window.innerWidth - w), fy: btn.y / Math.max(1, window.innerHeight - h),
      }));
    }
  };
  launch.addEventListener('pointerup', endPress);
  launch.addEventListener('pointercancel', endPress);
  // A click after a drag is the end of the drag, not a request to start marking.
  launch.addEventListener('click', () => {
    if (btn.moved) { btn.moved = false; return; }
    open();
  });

  function say(text, isError) {
    toast.textContent = text;
    toast.className = `toast${isError ? ' err' : ''}`;
    show(toast, true);
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => show(toast, false), isError ? 7000 : 3500);
  }

  // The page element under the pointer, ignoring our own overlay.
  function pageElementAt(x, y) {
    for (const node of document.elementsFromPoint(x, y)) {
      if (node !== host && !host.contains(node) && node !== document.documentElement) return node;
    }
    return document.body;
  }

  // Where a mark is right now, in viewport pixels. Element marks follow their element.
  function viewRect(m) {
    if (m.el?.isConnected) return rectOf(m.el);
    return { x: m.pageRect.x - window.scrollX, y: m.pageRect.y - window.scrollY, w: m.pageRect.w, h: m.pageRect.h };
  }

  function refresh() {
    marksBox.replaceChildren(...state.marks.map((m) => {
      const box = el('div', { class: 'mark' },
        el('button', { class: 'badge', type: 'button', text: String(m.n), 'aria-label': `Edit mark ${m.n}`, onclick: (e) => { e.stopPropagation(); edit(m); } }));
      place(box, viewRect(m));
      m.box = box;
      return box;
    }));
    count.textContent = state.marks.length ? `${state.marks.length} mark${state.marks.length === 1 ? '' : 's'}` : '';
    sendBtn.disabled = state.sending || (!state.marks.length && !noteInput.value.trim());
    sendBtn.textContent = state.sending ? 'Sending…' : 'Send';
  }

  function reposition() {
    cancelAnimationFrame(state.raf);
    state.raf = requestAnimationFrame(() => {
      if (!launch.hidden && !btn.press) homeButton();
      for (const m of state.marks) if (m.box) place(m.box, viewRect(m));
      if (state.editing) placePop(state.editing);
    });
  }

  // ---------- comment popover ----------
  function placePop(m) {
    const r = viewRect(m);
    const w = Math.min(300, window.innerWidth - 16);
    const h = pop.offsetHeight || 170;
    let top = r.y + r.h + 10;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.y - h - 10);
    if (top < 8 || (r.y < 8 && r.y + r.h > window.innerHeight - 8)) top = Math.max(8, window.innerHeight - h - 70);
    const left = Math.min(Math.max(8, r.x), window.innerWidth - w - 8);
    Object.assign(pop.style, { left: `${left}px`, top: `${top}px` });
  }

  function edit(m) {
    state.editing = m;
    const area = el('textarea', { placeholder: 'What should change here?', 'aria-label': `Comment for mark ${m.n}`, maxlength: '4000' });
    area.value = m.comment;
    const done = () => { m.comment = area.value.trim(); closePop(); };
    area.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); done(); }
      if (e.key === 'Escape') { e.preventDefault(); done(); }
    });
    const what = m.type === 'box' ? 'Drawn box' : [m.target.component && `<${m.target.component}>`, m.target.tag, m.target.text && `“${m.target.text.slice(0, 40)}”`].filter(Boolean).join(' · ');
    pop.replaceChildren(
      el('div', { class: 'what', text: `#${m.n} · ${what}` }), area,
      el('div', { class: 'row' },
        el('button', { class: 'btn', type: 'button', text: 'Remove', onclick: () => { removeMark(m); closePop(); } }),
        el('button', { class: 'btn send', type: 'button', text: 'Done', onclick: done })));
    show(pop, true);
    placePop(m);
    area.focus();
  }
  function closePop() { state.editing = null; show(pop, false); refresh(); }
  function removeMark(m) {
    state.marks = state.marks.filter((x) => x !== m);
    state.marks.forEach((x, i) => { x.n = i + 1; });
  }

  function addMark(type, rect, target) {
    const m = {
      n: state.marks.length + 1, type, comment: '', el: type === 'element' ? target : null,
      pageRect: { x: rect.x + window.scrollX, y: rect.y + window.scrollY, w: rect.w, h: rect.h },
      target: describeElement(target),
    };
    if (isMasked(target)) m.masked = true;
    state.marks.push(m);
    refresh();
    edit(m);
  }

  // ---------- pointer handling on the marking layer ----------
  function onMove(e) {
    if (state.editing || state.sending) return;
    if (state.down) {
      const dx = e.clientX - state.down.x, dy = e.clientY - state.down.y;
      if (state.down.drag || Math.hypot(dx, dy) > DRAG_PX) {
        state.down.drag = true;
        show(hoverBox, false); show(hoverTag, false);
        place(dragBox, { x: Math.min(e.clientX, state.down.x), y: Math.min(e.clientY, state.down.y), w: Math.abs(dx), h: Math.abs(dy) });
        show(dragBox, true);
      }
      return;
    }
    const target = pageElementAt(e.clientX, e.clientY);
    state.hoverEl = target;
    const r = rectOf(target);
    place(hoverBox, r);
    show(hoverBox, true);
    const info = describeElement(target);
    hoverTag.textContent = [info.component && `<${info.component}>`, info.tag + (info.id ? `#${info.id}` : '')].filter(Boolean).join(' · ');
    Object.assign(hoverTag.style, { left: `${Math.max(4, r.x)}px`, top: `${r.y > 26 ? r.y - 24 : Math.min(window.innerHeight - 24, r.y + r.h + 4)}px` });
    show(hoverTag, true);
  }
  function onDown(e) {
    if (e.button !== 0 || state.sending) return;
    if (state.editing) { state.editing.comment = pop.querySelector('textarea')?.value.trim() ?? state.editing.comment; closePop(); return; }
    state.down = { x: e.clientX, y: e.clientY, drag: false };
    layer.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  }
  function onUp(e) {
    const d = state.down;
    state.down = null;
    show(dragBox, false);
    if (!d) return;
    if (d.drag) {
      const r = { x: Math.min(e.clientX, d.x), y: Math.min(e.clientY, d.y), w: Math.abs(e.clientX - d.x), h: Math.abs(e.clientY - d.y) };
      if (r.w < 8 || r.h < 8) return;
      // Describe the smallest element that holds the whole box, not just whatever is under its centre.
      let target = pageElementAt(r.x + r.w / 2, r.y + r.h / 2);
      while (target.parentElement && target !== document.body) {
        const b = rectOf(target);
        if (b.x <= r.x + 2 && b.y <= r.y + 2 && b.x + b.w >= r.x + r.w - 2 && b.y + b.h >= r.y + r.h - 2) break;
        target = target.parentElement;
      }
      addMark('box', r, target);
    } else {
      const target = pageElementAt(e.clientX, e.clientY);
      show(hoverBox, false); show(hoverTag, false);
      addMark('element', rectOf(target), target);
    }
  }
  layer.addEventListener('pointermove', onMove);
  layer.addEventListener('pointerdown', onDown);
  layer.addEventListener('pointerup', onUp);
  layer.addEventListener('pointercancel', () => { state.down = null; show(dragBox, false); });
  layer.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });
  layer.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---------- open / close ----------
  function open() {
    if (state.active) return;
    state.active = true;
    show(launch, false); show(layer, true); show(bar, true);
    refresh();
  }
  function close(force) {
    if (!state.active) return;
    if (!force && state.marks.length && !window.confirm(`Discard ${state.marks.length} mark${state.marks.length === 1 ? '' : 's'}?`)) return;
    state.active = false;
    state.marks = [];
    state.editing = null;
    noteInput.value = '';
    for (const node of [layer, bar, pop, hoverBox, hoverTag, dragBox]) show(node, false);
    show(launch, true);
    homeButton();
    refresh();
  }

  // ---------- send ----------
  async function send() {
    if (state.sending) return;
    if (state.editing) { state.editing.comment = pop.querySelector('textarea')?.value.trim() ?? ''; closePop(); }
    const note = noteInput.value.trim();
    if (!state.marks.length && !note) return;
    state.sending = true;
    show(hoverBox, false); show(hoverTag, false);
    refresh();
    try {
      // Element marks may have moved since they were made: use where they are now.
      for (const m of state.marks) {
        if (m.el?.isConnected) { const r = rectOf(m.el); m.pageRect = { x: r.x + window.scrollX, y: r.y + window.scrollY, w: r.w, h: r.h }; }
      }
      let shot = null;
      if (opt.screenshot) {
        try {
          const { capturePage } = await import('./capture.js');
          shot = await capturePage({ marks: state.marks, host, maskInputs: opt.maskInputs });
        } catch (e) {
          console.warn('[redlinez] Could not capture a screenshot, sending without one:', e?.message || e);
        }
      }
      const payload = {
        sdk: `redlinez-react-js@${SDK_VERSION}`,
        mode: opt.mode,
        invite: opt.invite || inviteToken() || undefined,
        note,
        page: {
          url: location.href, title: document.title, route: location.pathname, referrer: document.referrer || undefined,
          viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1 },
          scroll: { x: window.scrollX, y: window.scrollY }, language: navigator.language,
        },
        reporter: { ...(user ? { id: user.id != null ? String(user.id) : undefined, name: user.name, email: user.email } : {}), signature: userSignature, anonId: anonId() },
        build: opt.build || {},
        diagnostics: readDiagnostics(),
        marks: state.marks.map((m) => ({
          n: m.n, type: m.type, comment: m.comment,
          rect: shot?.rects[m.n] || { x: Math.round(m.pageRect.x - window.scrollX), y: Math.round(m.pageRect.y - window.scrollY), w: Math.round(m.pageRect.w), h: Math.round(m.pageRect.h) },
          target: { ...m.target, pageRect: m.pageRect },
        })),
        images: shot ? { size: shot.size, screenshot: shot.screenshot, annotated: shot.annotated, crops: shot.crops } : undefined,
      };
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 30000);
      let res;
      try {
        res = await fetch(`${opt.serverUrl}/api/requests`, {
          method: 'POST', signal: ctl.signal,
          headers: { 'Content-Type': 'application/json', ...(opt.projectKey ? { 'X-Redlinez-Key': opt.projectKey } : {}) },
          body: JSON.stringify(payload),
        });
      } catch {
        throw new Error(`Could not reach the Redlinez server at ${opt.serverUrl}. Is it running?`);
      } finally {
        clearTimeout(timer);
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `The server refused the feedback (${res.status})`);
      const n = state.marks.length;
      state.sending = false;
      close(true);
      say(data.approved === false ? 'Thanks! Your feedback was sent for review.' : `Sent ${n ? `${n} mark${n === 1 ? '' : 's'}` : 'your note'}. Thank you!`);
      opt.onSent?.(data);
    } catch (e) {
      state.sending = false;
      refresh();
      say(e.message || 'Sending failed', true);
      opt.onError?.(e);
    }
  }

  // ---------- global listeners ----------
  function onKey(e) {
    if (hotkeyHit(hotkey, e)) { e.preventDefault(); state.active ? close() : open(); return; }
    if (state.active && e.key === 'Escape' && !state.editing) { e.preventDefault(); close(); }
  }
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);
  document.body.append(host);
  homeButton();
  // Fonts can change the button's size after the first layout.
  requestAnimationFrame(homeButton);

  const api = {
    open, close: () => close(true),
    setUser(next, signature) { user = next || null; userSignature = signature; },
    get active() { return state.active; },
    destroy() {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
      cancelAnimationFrame(state.raf);
      clearTimeout(state.toastTimer);
      host.remove();
      if (window.__redlinez === api) delete window.__redlinez;
    },
  };
  window.__redlinez = api;
  return api;
}

/**
 * Decide whether feedback is on, then mount. Resolves to the overlay API, or null when it is off.
 *   off    → never shown
 *   dev    → shown; if the server cannot be reached the overlay still appears and sending reports the problem
 *   team   → shown to people with an invite (?redlinez=<token>), or when `enabled` is passed as true
 *   public → shown to everyone
 * The server can override the mode or switch feedback off (project settings).
 */
export async function initRedlinez(options = {}) {
  if (typeof window === 'undefined') return null;
  const mode = options.mode || 'off';
  if (mode === 'off' || options.enabled === false) return null;
  const serverUrl = String(options.serverUrl || (mode === 'dev' ? LOCAL_SERVER : CLOUD_SERVER)).replace(/\/+$/, '');
  const invite = options.invite || inviteToken();
  if (mode === 'team' && !invite && options.enabled !== true) return null;
  const remote = await fetchRemoteConfig({ serverUrl, projectKey: options.projectKey, invite });
  if (remote === null && mode !== 'dev') {
    console.info(`[redlinez] Server ${serverUrl} is not reachable; feedback stays hidden.`);
    return null;
  }
  if (remote && remote.enabled === false) return null;
  return mountRedlinez({ ...options, mode: remote?.mode && remote.mode !== 'off' ? remote.mode : mode, serverUrl, invite });
}
