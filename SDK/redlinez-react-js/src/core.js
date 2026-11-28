// The Redlinez overlay: framework-free, lives in a Shadow DOM so the page's CSS cannot touch it.
// A floating "Redline" button starts marking mode. People select elements, drag boxes, draw
// freehand, draw arrows and place text labels, comment on each mark and send. Every submission
// goes through an offline outbox first and is removed only once the Redlinez server confirms it.

import { describeElement } from './describe.js';
import { installDiagnostics, readDiagnostics } from './diagnostics.js';
import { ACCENT, bboxOf, simplify, pathLength, svgPath, markBounds, badgePoint } from './shapes.js';
import { createOutbox, openBackend, classifyResponse, newClientId } from './outbox.js';

export const SDK_VERSION = '0.4.2';
export const LOCAL_SERVER = 'http://localhost:4480';
export const CLOUD_SERVER = 'https://api.redlinez.dev';
const HOST_TAG = 'redlinez-root';
const DRAG_PX = 6;
const SVG_NS = 'http://www.w3.org/2000/svg';

const ICONS = {
  select: '<path d="M4 3l7 17 2.2-7.3L20 10.5z"/>',
  pen: '<path d="M4 20c3-1 4-3 6-6s4-7 7-9 3 2 1 4-6 6-8 9-3 3-6 2z"/>',
  arrow: '<path d="M5 19L19 5M9 5h10v10"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  grip: '<g fill="currentColor" stroke="none"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></g>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
  history: '<path d="M3 12a9 9 0 109-9 9.7 9.7 0 00-6.7 2.8L3 8M3 3v5h5M12 7v5l3 2"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  refresh: '<path d="M20 11a8 8 0 10-2.3 5.7M20 4v7h-7"/>',
  undo: '<path d="M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3"/>',
  hide: '<path d="M3 3l18 18M10.6 5.1A9.9 9.9 0 0122 12a15 15 0 01-3 3.8M6.6 6.6A15 15 0 002 12s4 7 10 7a9.6 9.6 0 004.2-1M9.9 9.9a3 3 0 004.2 4.2"/>',
};
const TOOLS = [
  { id: 'select', label: 'Select', key: 'v', hint: 'Click an element, or drag a box. ↑/↓ picks the parent/child.' },
  { id: 'pen', label: 'Draw', key: 'p', hint: 'Draw freehand around what you mean.' },
  { id: 'arrow', label: 'Arrow', key: 'a', hint: 'Drag from where to where. The head points at the target.' },
  { id: 'text', label: 'Text', key: 't', hint: 'Click where the text should go, then type.' },
  { id: 'hide', label: 'Hide', key: 'h', hint: 'Drag over anything private. It is blacked out in the screenshot.' },
];

const CSS_TEXT = `
:host { all: initial; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.rz { font: 14px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; color: #1f211d; }
button { font: inherit; cursor: pointer; }
button:focus-visible, textarea:focus-visible, input:focus-visible { outline: 2px solid ${ACCENT}; outline-offset: 2px; }
svg.i { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; flex: none; }
.launch { position: fixed; left: 0; top: 0; z-index: 2147483646; touch-action: none; user-select: none; -webkit-user-select: none; cursor: grab;
  display: flex; align-items: center; gap: 7px; padding: 9px 14px 9px 11px;
  border: 0; border-radius: 999px; background: #1f211d; color: #fff; font-weight: 600; box-shadow: 0 4px 18px rgb(0 0 0 / .28); }
.launch:hover { background: #000; }
.launch.dragging { cursor: grabbing; box-shadow: 0 8px 28px rgb(0 0 0 / .38); }
.dot { width: 10px; height: 10px; border-radius: 50%; background: ${ACCENT}; }
.pending { min-width: 20px; height: 20px; padding: 0 6px; border-radius: 999px; background: #fff; color: #1f211d; font-size: 11.5px; font-weight: 700; display: grid; place-items: center; }
.layer { position: fixed; inset: 0; z-index: 2147483645; cursor: crosshair; touch-action: none; }
.layer.text { cursor: text; }
.ink { position: fixed; inset: 0; width: 100vw; height: 100vh; pointer-events: none; z-index: 2147483646; overflow: visible; }
.ink path { fill: none; stroke: ${ACCENT}; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
.ink path.preview { opacity: .85; }
.hover { position: fixed; pointer-events: none; border: 2px solid ${ACCENT}; background: rgb(240 69 43 / .10); border-radius: 3px; z-index: 2147483646; }
.tag { position: fixed; pointer-events: none; background: #1f211d; color: #fff; font-size: 11.5px; padding: 2px 7px; border-radius: 5px; white-space: nowrap; max-width: 70vw; overflow: hidden; text-overflow: ellipsis; z-index: 2147483646; }
.redact { position: fixed; z-index: 2147483646; background: #111; border-radius: 2px; pointer-events: none; }
.redact button { position: absolute; top: -10px; right: -10px; width: 20px; height: 20px; border-radius: 50%; border: 2px solid #fff; background: #111; color: #fff; font-size: 12px; line-height: 1; padding: 0; pointer-events: auto; }
.drag { position: fixed; pointer-events: none; border: 2px dashed ${ACCENT}; background: rgb(240 69 43 / .10); z-index: 2147483646; }
.mark { position: fixed; pointer-events: none; z-index: 2147483646; }
.mark.outline { border: 2.5px solid ${ACCENT}; border-radius: 3px; }
.label { position: fixed; pointer-events: none; z-index: 2147483646; background: rgb(255 255 255 / .95); border: 1.5px solid ${ACCENT}; color: ${ACCENT};
  font: 600 15px/1.3 system-ui, sans-serif; padding: 6px; white-space: pre; border-radius: 2px; }
.badge { position: absolute; top: -13px; left: -13px; width: 26px; height: 26px; border-radius: 50%; border: 2px solid #fff; background: ${ACCENT}; color: #fff;
  font-weight: 700; font-size: 13px; display: grid; place-items: center; pointer-events: auto; padding: 0; box-shadow: 0 1px 4px rgb(0 0 0 / .3); }
.bar { position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); z-index: 2147483647; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; width: max-content; max-width: calc(100vw - 24px);
  padding: 8px; background: #1f211d; color: #fff; border-radius: 14px; box-shadow: 0 6px 24px rgb(0 0 0 / .35); cursor: default; }
.bar.moved { transform: none; bottom: auto; }
.grip { display: grid; place-items: center; align-self: stretch; width: 24px; border: 0; padding: 0; background: transparent; color: #8f9288; cursor: grab; touch-action: none; border-radius: 7px; }
.grip:hover { color: #fff; background: #2b2d28; }
.grip.dragging { cursor: grabbing; color: #fff; }
.tools { display: flex; gap: 2px; background: #2b2d28; border-radius: 10px; padding: 2px; }
.tool { display: flex; align-items: center; gap: 6px; border: 0; background: transparent; color: #d9dbd2; border-radius: 8px; padding: 6px 9px; font-size: 13px; }
.tool[aria-pressed="true"] { background: #fff; color: #1f211d; }
.tool:hover:not([aria-pressed="true"]) { background: #3a3c36; }
.count { color: #ffb4a6; font-weight: 600; white-space: nowrap; font-size: 13px; padding: 0 2px; }
.note { width: 190px; min-width: 60px; flex: 1 1 140px; border: 1px solid #55584f; background: #2b2d28; color: #fff; border-radius: 9px; padding: 6px 9px; font: inherit; }
.note::placeholder { color: #a9ac9f; }
.btn { display: flex; align-items: center; gap: 6px; border: 1px solid #55584f; background: transparent; color: #fff; border-radius: 9px; padding: 6px 12px; white-space: nowrap; }
.btn.icon { padding: 6px 8px; }
.btn.send { background: ${ACCENT}; border-color: ${ACCENT}; font-weight: 600; }
.btn:disabled { opacity: .45; cursor: default; }
.hint { position: fixed; left: 50%; transform: translateX(-50%); z-index: 2147483647; background: rgb(31 33 29 / .9); color: #fff; font-size: 12.5px;
  padding: 5px 11px; border-radius: 8px; pointer-events: none; white-space: nowrap; max-width: calc(100vw - 24px); overflow: hidden; text-overflow: ellipsis; }
.pop { position: fixed; z-index: 2147483647; width: 300px; max-width: calc(100vw - 16px); background: #fff; border: 1px solid #d3d4cb; border-radius: 12px; padding: 10px;
  box-shadow: 0 8px 30px rgb(0 0 0 / .28); cursor: default; }
.pop .what { font-size: 12px; color: #6b6e66; margin-bottom: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pop textarea { width: 100%; min-height: 72px; resize: vertical; border: 1px solid #d3d4cb; border-radius: 8px; padding: 7px 9px; font: inherit; color: #1f211d; background: #fff; }
.pop .row { display: flex; justify-content: space-between; gap: 8px; margin-top: 8px; }
.pop .btn { color: #1f211d; border-color: #d3d4cb; }
.pop .btn.send { color: #fff; }
.pop .keys { font-size: 11.5px; color: #8a8d84; margin-top: 6px; }
.panel { position: fixed; top: 12px; right: 12px; bottom: 12px; width: 380px; max-width: calc(100vw - 24px); z-index: 2147483647; background: #fff; color: #1f211d;
  border: 1px solid #d3d4cb; border-radius: 14px; box-shadow: 0 10px 40px rgb(0 0 0 / .3); display: flex; flex-direction: column; overflow: hidden; cursor: default; }
.panel header { display: flex; align-items: center; gap: 8px; padding: 12px 12px 10px 16px; border-bottom: 1px solid #ecebe4; }
.panel header b { flex: 1; font-size: 15px; }
.panel .ibtn { border: 0; background: transparent; color: #55584f; padding: 6px; border-radius: 8px; display: grid; place-items: center; }
.panel .ibtn:hover { background: #f1f0ea; }
.panel .state { font-size: 12px; color: #6b6e66; padding: 8px 16px; border-bottom: 1px solid #ecebe4; background: #fafaf7; }
.panel .state.off { color: #7a5410; background: #fdf6e7; }
.panel .list { overflow-y: auto; padding: 8px; flex: 1; }
.htabs { display: flex; gap: 4px; padding: 8px 10px; border-bottom: 1px solid #ecebe4; }
.htab { flex: 1; display: flex; align-items: center; justify-content: center; gap: 6px; border: 0; background: transparent; color: #55584f; border-radius: 8px; padding: 6px 4px; font-size: 13px; font-weight: 600; }
.htab:hover { background: #f1f0ea; }
.htab[aria-selected="true"] { background: #1f211d; color: #fff; }
.htab i { font-style: normal; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; background: #ecebe4; color: #55584f; font-size: 11px; display: inline-grid; place-items: center; }
.htab[aria-selected="true"] i { background: rgb(255 255 255 / .2); color: #fff; }
.htab i.hot { background: #a06a12; color: #fff; }
.bulk { display: flex; justify-content: flex-end; padding: 0 2px 8px; }
.panel .empty { color: #6b6e66; padding: 24px 12px; text-align: center; }
.panel h4 { margin: 10px 8px 6px; font-size: 11.5px; letter-spacing: .05em; text-transform: uppercase; color: #8a8d84; }
.item { border: 1px solid #ecebe4; border-radius: 10px; margin-bottom: 8px; }
.item > .head { display: block; width: 100%; text-align: left; border: 0; background: transparent; color: inherit; padding: 10px 12px; }
.item .t { font-weight: 600; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.item .m { color: #6b6e66; font-size: 12px; margin-top: 4px; display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: center; }
.item .body { padding: 0 12px 12px; }
.chip { display: inline-block; font-size: 11px; font-weight: 700; padding: 1px 7px; border-radius: 999px; border: 1px solid currentColor; white-space: nowrap; }
.chip.open { color: #c8331c; } .chip.in_progress, .chip.partial { color: #2f6fb3; } .chip.review { color: #a06a12; } .chip.done { color: #2e7d4f; }
.chip.wontfix, .chip.waiting, .chip.pending { color: #6b6e66; }
.hmark { border-top: 1px solid #f1f0ea; padding: 8px 0; font-size: 13px; }
.hmark .n { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: ${ACCENT}; color: #fff; font-size: 11px; font-weight: 700; margin-right: 6px; }
.hmark .anote { margin: 6px 0 0 26px; padding: 5px 9px; border-left: 3px solid #2f6fb3; background: #f4f8fc; border-radius: 0 6px 6px 0; white-space: pre-wrap; }
.hmark .anote.you { border-left-color: #a06a12; background: #fdf8ee; }
.hmark .acts { margin: 8px 0 0 26px; display: flex; gap: 6px; flex-wrap: wrap; }
.sbtn { border: 1px solid #d3d4cb; background: #fff; color: #1f211d; border-radius: 8px; padding: 4px 10px; font-size: 12.5px; }
.sbtn.ok { background: #2e7d4f; border-color: #2e7d4f; color: #fff; }
.item img { width: 100%; border: 1px solid #ecebe4; border-radius: 8px; margin-top: 8px; }
.timeline { margin: 8px 0 0; padding: 0; list-style: none; font-size: 12px; color: #6b6e66; }
.timeline li { padding: 2px 0; }
.ghost { position: fixed; pointer-events: none; z-index: 2147483645; border: 2px dashed #5b7fa6; border-radius: 4px; background: rgb(91 127 166 / .06); }
.ghost.review { border-color: #a06a12; background: rgb(160 106 18 / .06); }
.gpin { position: absolute; top: -11px; right: -11px; min-width: 22px; height: 22px; padding: 0 5px; border-radius: 999px; border: 2px solid #fff; background: #5b7fa6; color: #fff;
  font-size: 11px; font-weight: 700; display: grid; place-items: center; pointer-events: auto; box-shadow: 0 1px 4px rgb(0 0 0 / .3); }
.ghost.review .gpin { background: #a06a12; }
.ghost.pinonly { border: 0; background: none; width: 0 !important; height: 0 !important; }
.ghost.shape { border-style: solid; border-color: rgb(240 69 43 / .55); background: none; }
.ghostink { position: fixed; inset: 0; width: 100vw; height: 100vh; pointer-events: none; z-index: 2147483645; overflow: visible; }
.ghostink path { fill: none; stroke: ${ACCENT}; stroke-opacity: .55; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
.ghostink path.review { stroke: #a06a12; }
.glabel { position: fixed; pointer-events: none; z-index: 2147483645; background: rgb(255 255 255 / .85); border: 1.5px solid rgb(240 69 43 / .55); color: rgb(240 69 43 / .8);
  font: 600 15px/1.3 system-ui, sans-serif; padding: 6px; white-space: pre; border-radius: 2px; }
.gcard, .acct { position: fixed; z-index: 2147483647; width: 300px; max-width: calc(100vw - 16px); background: #fff; color: #1f211d; border: 1px solid #d3d4cb; border-radius: 12px;
  padding: 12px; box-shadow: 0 8px 30px rgb(0 0 0 / .28); cursor: default; font-size: 13px; }
.gcard .t { font-weight: 600; font-size: 14px; margin: 4px 0; white-space: pre-wrap; }
.gcard .m, .acct .m { color: #6b6e66; font-size: 12px; margin-top: 4px; }
.gcard .anote { margin-top: 8px; padding: 5px 9px; border-left: 3px solid #2f6fb3; background: #f4f8fc; border-radius: 0 6px 6px 0; }
.gcard .row, .acct .row { display: flex; gap: 6px; justify-content: flex-end; margin-top: 10px; flex-wrap: wrap; }
.acct b { font-size: 14px; }
.acct input { width: 100%; margin-top: 8px; border: 1px solid #d3d4cb; border-radius: 8px; padding: 7px 9px; font: inherit; color: #1f211d; background: #fff; }
.acct .err { color: #a3261a; font-size: 12px; min-height: 1em; margin-top: 6px; }
.btn .n { font-size: 11px; font-weight: 700; background: rgb(255 255 255 / .18); border-radius: 999px; padding: 0 6px; }
.btn.on { background: #3a3c36; }
.btn .initials { width: 20px; height: 20px; border-radius: 50%; background: #5b7fa6; color: #fff; display: grid; place-items: center; font-size: 10.5px; font-weight: 700; }
.toast { position: fixed; bottom: 76px; left: 50%; transform: translateX(-50%); z-index: 2147483647; background: #1f211d; color: #fff; padding: 10px 16px; border-radius: 10px;
  box-shadow: 0 6px 24px rgb(0 0 0 / .35); max-width: calc(100vw - 24px); }
.toast.err { background: #a3261a; }
.toast.warn { background: #7a5410; }
@media (max-width: 720px) { .tool span { display: none; } .note { flex-basis: 100%; order: 9; } .hint { display: none; } }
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
function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'i');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name]; // constant markup defined above, never user input
  return svg;
}

function parseHotkey(spec) {
  if (!spec) return null;
  const parts = String(spec).toLowerCase().split('+').map((s) => s.trim());
  const key = parts.pop();
  return { key, alt: parts.includes('alt') || parts.includes('option'), shift: parts.includes('shift'), ctrl: parts.includes('ctrl') || parts.includes('control'), meta: parts.includes('meta') || parts.includes('cmd') };
}
const hotkeyHit = (h, e) => h && e.altKey === h.alt && e.shiftKey === h.shift && e.ctrlKey === h.ctrl && e.metaKey === h.meta &&
  (e.code === `Key${h.key.toUpperCase()}` || e.key.toLowerCase() === h.key);
const isTyping = (e) => {
  const t = e.composedPath?.()[0] || e.target;
  return Boolean(t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.localName || '')));
};

const storage = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

function anonId() {
  let id = storage.get('redlinez_anon_id');
  if (!id) {
    id = `anon-${newClientId().slice(0, 18)}`;
    storage.set('redlinez_anon_id', id);
  }
  return id;
}

// A random secret for this browser. Submissions carry it, and only it can read them back in History.
function reporterToken() {
  let t = storage.get('redlinez_reporter');
  if (!t || !/^[\w-]{16,100}$/.test(t)) {
    t = `rp-${newClientId().replace(/-/g, '')}${Math.random().toString(36).slice(2, 10)}`;
    storage.set('redlinez_reporter', t);
  }
  return t;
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

/** POST one submission. Never throws: resolves to the outbox's { ok, result | retry, error }. */
export async function postSubmission({ serverUrl, projectKey }, item, timeoutMs = 30000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const { authToken, ...payload } = item;
  try {
    const res = await fetch(`${serverUrl}/api/requests`, {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', ...(payload.clientId ? { 'Idempotency-Key': payload.clientId } : {}), ...(payload.reporter?.token ? { 'X-Redlinez-Reporter': payload.reporter.token } : {}), ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}), ...(projectKey ? { 'X-Redlinez-Key': projectKey } : {}) },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    return classifyResponse(res.status, body);
  } catch (e) {
    return { ok: false, retry: 'soon', error: e?.name === 'AbortError' ? 'timed out' : `cannot reach ${serverUrl}` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Mount the overlay. Returns { open, close, setUser, flush, pending, destroy }.
 * options: serverUrl, projectKey, mode ('dev' | 'team' | 'public'), user, userSignature, invite,
 *          hotkey ('alt+shift+r'), position ('right' | 'left'), label ('Redline'), build, maskInputs, screenshot
 */
export function mountRedlinez(options = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  window.__redlinez?.destroy();
  installDiagnostics();

  const opt = {
    mode: 'dev', hotkey: 'alt+shift+r', position: 'right', label: 'Redline', maskInputs: true, screenshot: true,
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

  const state = {
    active: false, sending: false, tool: 'select', marks: [], redactions: [], order: [], editing: null, down: null,
    hoverEl: null, hoverStack: [], hoverLock: null, lastPointer: { x: 0, y: 0 }, raf: 0, toastTimer: 0, pending: 0, destroyed: false,
  };

  // ---------- pieces ----------
  const pendingBadge = el('span', { class: 'pending', hidden: true });
  const launch = el('button', {
    class: 'launch', type: 'button', 'aria-label': `${opt.label}: mark what should change`,
    title: `Click to mark what should change${opt.hotkey ? ` (${opt.hotkey})` : ''}. Drag to move.`,
  }, el('span', { class: 'dot' }), el('span', { text: opt.label }), pendingBadge);
  const hoverBox = el('div', { class: 'hover', hidden: true });
  const hoverTag = el('div', { class: 'tag', hidden: true });
  const dragBox = el('div', { class: 'drag', hidden: true });
  const ink = document.createElementNS(SVG_NS, 'svg');
  ink.setAttribute('class', 'ink');
  ink.setAttribute('aria-hidden', 'true');
  ink.style.display = 'none';
  const preview = document.createElementNS(SVG_NS, 'path');
  preview.setAttribute('class', 'preview');
  const marksBox = el('div');
  const layer = el('div', { class: 'layer', hidden: true });
  const toolButtons = {};
  const tools = el('div', { class: 'tools', role: 'group', 'aria-label': 'Tools' }, ...TOOLS.map((t) => {
    toolButtons[t.id] = el('button', { class: 'tool', type: 'button', 'aria-pressed': 'false', title: `${t.label} (${t.key.toUpperCase()})`, onclick: () => setTool(t.id) },
      icon(t.id), el('span', { text: t.label }));
    return toolButtons[t.id];
  }));
  const count = el('span', { class: 'count' });
  const noteInput = el('input', { class: 'note', type: 'text', placeholder: 'Overall note (optional)', 'aria-label': 'Overall note', maxlength: '2000' });
  const undoBtn = el('button', { class: 'btn icon', type: 'button', title: 'Undo last mark (Ctrl/⌘+Z)', 'aria-label': 'Undo last mark', onclick: () => undo() }, icon('undo'));
  const eyeCount = el('span', { class: 'n', hidden: true });
  const eyeBtn = el('button', { class: 'btn icon', type: 'button', 'aria-pressed': 'true', title: 'Show or hide the feedback still open on this page (E)', 'aria-label': 'Open feedback on this page', onclick: () => toggleExisting() }, icon('eye'), eyeCount);
  const userBtn = el('button', { class: 'btn icon', type: 'button', title: 'Sign in to Redlinez', 'aria-label': 'Redlinez account', onclick: () => toggleAccount() }, icon('user'));
  const historyBtn = el('button', { class: 'btn icon', type: 'button', title: 'Your feedback and what was done (Y)', 'aria-label': 'Your feedback history', onclick: () => toggleHistory() }, icon('history'));
  const sendBtn = el('button', { class: 'btn send', type: 'button', text: 'Send', onclick: () => send() });
  const cancelBtn = el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => close() });
  const grip = el('button', { class: 'grip', type: 'button', title: 'Drag to move the toolbar', 'aria-label': 'Move the toolbar' }, icon('grip'));
  const bar = el('div', { class: 'bar', hidden: true, role: 'toolbar', 'aria-label': 'Redline tools' }, grip, tools, count, noteInput, undoBtn, eyeBtn, historyBtn, userBtn, sendBtn, cancelBtn);
  const hint = el('div', { class: 'hint', hidden: true });
  const pop = el('div', { class: 'pop', hidden: true, role: 'dialog', 'aria-label': 'Comment for this mark' });
  const toast = el('div', { class: 'toast', hidden: true, role: 'status' });
  const panel = el('aside', { class: 'panel', hidden: true, 'aria-label': 'Your feedback' });
  const ghostBox = el('div');
  const gcard = el('div', { class: 'gcard', hidden: true, role: 'dialog', 'aria-label': 'Open feedback' });
  const acct = el('div', { class: 'acct', hidden: true, role: 'dialog', 'aria-label': 'Redlinez account' });
  ui.append(launch, layer, ghostBox, ink, hoverBox, hoverTag, dragBox, marksBox, hint, bar, pop, panel, gcard, acct, toast);
  noteInput.addEventListener('input', refresh);
  for (const node of [bar, pop, panel, gcard, acct, ghostBox]) node.addEventListener('pointerdown', (e) => e.stopPropagation());

  const show = (node, on) => { node.hidden = !on; };
  const place = (node, r) => Object.assign(node.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
  const rectOf = (node) => { const b = node.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; };
  const toPage = (p) => ({ x: p.x + window.scrollX, y: p.y + window.scrollY });
  const toView = (p) => ({ x: p.x - window.scrollX, y: p.y - window.scrollY });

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
    try { launch.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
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
      storage.set(BUTTON_KEY, JSON.stringify({ fx: btn.x / Math.max(1, window.innerWidth - w), fy: btn.y / Math.max(1, window.innerHeight - h) }));
    }
  };
  launch.addEventListener('pointerup', endPress);
  launch.addEventListener('pointercancel', endPress);
  // A click after a drag is the end of the drag, not a request to start marking.
  launch.addEventListener('click', () => {
    if (btn.moved) { btn.moved = false; return; }
    open();
  });

  // ---------- the toolbar: drag the grip to move it out of the way ----------
  const BAR_KEY = 'redlinez_bar_pos';
  const barDrag = { press: null };
  function placeBar(x, y) {
    const w = bar.offsetWidth, h = bar.offsetHeight;
    bar.classList.add('moved');
    bar.style.left = `${Math.round(Math.min(Math.max(EDGE, x), Math.max(EDGE, window.innerWidth - w - EDGE)))}px`;
    bar.style.top = `${Math.round(Math.min(Math.max(EDGE, y), Math.max(EDGE, window.innerHeight - h - EDGE)))}px`;
    placeHint();
  }
  function homeBar() {
    let saved = null;
    try { saved = JSON.parse(storage.get(BAR_KEY) || 'null'); } catch { /* ignore */ }
    if (saved && Number.isFinite(saved.fx) && Number.isFinite(saved.fy)) {
      placeBar(saved.fx * (window.innerWidth - bar.offsetWidth), saved.fy * (window.innerHeight - bar.offsetHeight));
    } else {
      bar.classList.remove('moved');
      bar.style.left = '';
      bar.style.top = '';
      placeHint();
    }
  }
  // The hint sits just above the toolbar, or below it when the toolbar is near the top.
  function placeHint() {
    const b = bar.getBoundingClientRect();
    if (!b.width) return;
    Object.assign(hint.style, { left: `${b.left + b.width / 2}px`, top: `${b.top > 48 ? b.top - 36 : b.bottom + 8}px` });
  }
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const b = bar.getBoundingClientRect();
    barDrag.press = { id: e.pointerId, dx: e.clientX - b.left, dy: e.clientY - b.top };
    grip.classList.add('dragging');
    try { grip.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    e.preventDefault();
  });
  grip.addEventListener('pointermove', (e) => {
    const p = barDrag.press;
    if (p && p.id === e.pointerId) placeBar(e.clientX - p.dx, e.clientY - p.dy);
  });
  const endBarDrag = (e) => {
    if (!barDrag.press || barDrag.press.id !== e.pointerId) return;
    barDrag.press = null;
    grip.classList.remove('dragging');
    const b = bar.getBoundingClientRect();
    storage.set(BAR_KEY, JSON.stringify({ fx: b.left / Math.max(1, window.innerWidth - b.width), fy: b.top / Math.max(1, window.innerHeight - b.height) }));
  };
  grip.addEventListener('pointerup', endBarDrag);
  grip.addEventListener('pointercancel', endBarDrag);
  // Keyboard: arrow keys on the focused grip move the toolbar too.
  grip.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 40 : 10;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    const b = bar.getBoundingClientRect();
    placeBar(b.left + d[0], b.top + d[1]);
    const nb = bar.getBoundingClientRect();
    storage.set(BAR_KEY, JSON.stringify({ fx: nb.left / Math.max(1, window.innerWidth - nb.width), fy: nb.top / Math.max(1, window.innerHeight - nb.height) }));
  });

  // ---------- offline outbox ----------
  let outbox = null;
  async function updatePending() {
    if (!outbox || state.destroyed) return;
    state.pending = await outbox.count();
    pendingBadge.textContent = String(state.pending);
    show(pendingBadge, state.pending > 0);
    if (!launch.hidden && !btn.press) homeButton(); // the badge makes the button wider: keep it on screen
    if (hist.open) renderHistory();
    launch.title = state.pending
      ? `${state.pending} waiting to be sent to the Redlinez server. Click to mark what should change. Drag to move.`
      : `Click to mark what should change${opt.hotkey ? ` (${opt.hotkey})` : ''}. Drag to move.`;
  }
  const outboxReady = openBackend().then((backend) => {
    outbox = createOutbox({ backend, send: (payload) => postSubmission(opt, payload), onChange: updatePending });
    renderUserBtn();
    updatePending();
    setTimeout(() => { if (!state.destroyed) flush({ force: true }); }, 1200); // anything left from earlier visits
    return outbox;
  });
  async function flush(o) {
    const box = outbox || (await outboxReady);
    const res = await box.flush(o);
    for (const s of res.sent) opt.onSent?.(s.result);
    return res;
  }
  const retryTimer = setInterval(() => { if (state.pending > 0) flush(); }, 20000);
  const onOnline = () => flush({ force: true });
  const onVisible = () => { if (document.visibilityState === 'visible' && state.pending > 0) flush(); };

  // ---------- signing in to Redlinez (optional) ----------
  // The server may be on another domain than the app. A sign-in returns a token that is kept in this
  // site's storage and sent as "Authorization: Bearer"; no cookies, so no third-party-cookie or CORS-credential trouble.
  const AUTH_KEY = `redlinez_auth:${opt.serverUrl}|${opt.projectKey || ''}`;
  let auth = null;
  try { auth = JSON.parse(storage.get(AUTH_KEY) || 'null'); } catch { auth = null; }
  const authHeader = () => (auth?.token ? { Authorization: `Bearer ${auth.token}` } : {});
  const keyHeader = () => (opt.projectKey ? { 'X-Redlinez-Key': opt.projectKey } : {});
  function setAuth(next) {
    auth = next;
    try { if (next) localStorage.setItem(AUTH_KEY, JSON.stringify(next)); else localStorage.removeItem(AUTH_KEY); } catch { /* private mode */ }
    renderUserBtn();
    if (state.active) loadExisting();
    if (hist.open) loadHistory();
  }
  function renderUserBtn() {
    const initials = auth?.user ? (auth.user.name || auth.user.email).split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join('') : '';
    userBtn.replaceChildren(initials ? el('span', { class: 'initials', text: initials }) : icon('user'));
    fitBar();
    userBtn.title = auth?.user ? `Signed in to Redlinez as ${auth.user.name} (${auth.user.email})` : 'Sign in to Redlinez (optional)';
  }
  async function widgetCall(path, init = {}) {
    const res = await fetch(`${opt.serverUrl}${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...keyHeader(), ...authHeader(), ...(init.headers || {}) } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(body.error || `HTTP ${res.status}`), { status: res.status });
    return body;
  }
  // A stored sign-in may have ended (signed out elsewhere, removed from the team): check it quietly.
  if (auth?.token) widgetCall('/api/widget/me').then((r) => setAuth({ ...auth, user: r.user })).catch((e) => { if (e.status === 401) setAuth(null); });
  function placeNearBar(node) {
    const b = bar.getBoundingClientRect();
    const w = Math.min(300, window.innerWidth - 16);
    const left = Math.min(Math.max(8, b.right - w), window.innerWidth - w - 8);
    const h = node.offsetHeight || 220;
    const top = b.top > h + 16 ? b.top - h - 10 : Math.min(window.innerHeight - h - 8, b.bottom + 10);
    Object.assign(node.style, { left: `${left}px`, top: `${Math.max(8, top)}px` });
  }
  function toggleAccount(force) {
    const on = force ?? acct.hidden;
    show(acct, on);
    if (!on) return;
    show(gcard, false);
    if (auth?.user) {
      acct.replaceChildren(
        el('b', { text: auth.user.name || auth.user.email }),
        el('div', { class: 'm', text: `${auth.user.email} · ${auth.user.access === 'member' ? 'team member' : auth.user.access || 'team'} of ${auth.website || 'this website'}` }),
        el('div', { class: 'm', text: 'Your feedback carries your name, and you see all open feedback on each page.' }),
        el('div', { class: 'row' },
          el('button', { class: 'sbtn', type: 'button', text: 'Close', onclick: () => toggleAccount(false) }),
          el('button', { class: 'sbtn', type: 'button', text: 'Sign out', onclick: async () => {
            try { await widgetCall('/api/widget/logout', { method: 'POST' }); } catch { /* signed out locally anyway */ }
            setAuth(null); toggleAccount(false); say('Signed out of Redlinez. Your feedback is anonymous again.');
          } })));
    } else {
      const email = el('input', { type: 'email', placeholder: 'Email', autocomplete: 'username', 'aria-label': 'Email' });
      const password = el('input', { type: 'password', placeholder: 'Password', autocomplete: 'current-password', 'aria-label': 'Password' });
      const err = el('div', { class: 'err', role: 'alert' });
      const submit = el('button', { class: 'sbtn ok', type: 'submit', text: 'Sign in' });
      const formEl = el('form', {}, email, password, err, el('div', { class: 'row' },
        el('button', { class: 'sbtn', type: 'button', text: 'Not now', onclick: () => toggleAccount(false) }), submit));
      formEl.addEventListener('submit', async (e) => {
        e.preventDefault();
        submit.disabled = true;
        err.textContent = '';
        try {
          const r = await widgetCall('/api/widget/login', { method: 'POST', body: JSON.stringify({ email: email.value, password: password.value }) });
          setAuth({ token: r.token, user: r.user, website: r.website });
          toggleAccount(false);
          say(`Signed in as ${r.user.name}.`);
        } catch (e2) {
          err.textContent = e2.status ? e2.message : `Cannot reach the Redlinez server at ${opt.serverUrl}.`;
        } finally { submit.disabled = false; }
      });
      acct.replaceChildren(el('b', { text: 'Sign in to Redlinez' }),
        el('div', { class: 'm', text: 'Optional, for the team of this website: your feedback carries your name, and you see all open feedback on each page. Anyone can send feedback without signing in.' }),
        formEl);
      setTimeout(() => email.focus(), 0);
    }
    placeNearBar(acct);
  }

  // ---------- feedback still open on this page ----------
  // Marks belong to the page they were made on. In a single-page app the address changes without a reload:
  // watch it while marking, park the drafts of the page you left, and load what is open on the new one.
  const pathNow = () => location.pathname.replace(/\/+$/, '') || '/';
  const parked = new Map(); // path → { marks, redactions, order }
  function onPathChange(next) {
    if (state.editing) commitEdit();
    if (state.marks.length || state.redactions.length) parked.set(state.path, { marks: state.marks, redactions: state.redactions, order: state.order });
    const back = parked.get(next);
    parked.delete(next);
    state.marks = back?.marks || [];
    state.redactions = back?.redactions || [];
    state.order = back?.order || [];
    state.path = next;
    ex.marks = [];
    show(gcard, false);
    refresh();
    loadExisting();
    const elsewhere = [...parked.values()].reduce((n, d) => n + d.marks.length, 0);
    if (back) say(`Back on ${next}: your ${back.marks.length} unsent mark${back.marks.length === 1 ? ' is' : 's are'} here again.`);
    else if (elsewhere) say(`New page. Your ${elsewhere} unsent mark${elsewhere === 1 ? ' stays' : 's stay'} on the page where you made ${elsewhere === 1 ? 'it' : 'them'}.`);
  }
  const pathTimer = setInterval(() => { if (state.active && pathNow() !== state.path) onPathChange(pathNow()); }, 300);
  const EYE_KEY = 'redlinez_show_open';
  const ex = { marks: [], show: storage.get(EYE_KEY) !== '0', team: false, path: null, timer: 0 };
  async function loadExisting() {
    const path = location.pathname.replace(/\/+$/, '') || '/';
    try {
      const res = await fetch(`${opt.serverUrl}/api/page-marks?path=${encodeURIComponent(path)}`, {
        headers: { ...keyHeader(), ...authHeader(), 'X-Redlinez-Reporter': reporterToken() },
      });
      if (!res.ok) throw new Error();
      const body = await res.json();
      ex.marks = body.marks || [];
      ex.team = body.team;
      ex.path = path;
    } catch {
      ex.marks = []; // offline: nothing to show
    }
    eyeCount.textContent = String(ex.marks.length);
    show(eyeCount, ex.marks.length > 0);
    fitBar();
    eyeBtn.title = ex.marks.length
      ? `${ex.marks.length} still open on this page${ex.team ? '' : ' (from you)'}. Show or hide them (E).`
      : `Nothing open on this page${ex.team ? '' : ' from you'}. (E)`;
    renderMarks();
  }
  function toggleExisting(force) {
    ex.show = force ?? !ex.show;
    storage.set(EYE_KEY, ex.show ? '1' : '0');
    eyeBtn.setAttribute('aria-pressed', String(ex.show));
    eyeBtn.classList.toggle('on', ex.show);
    if (!ex.show) show(gcard, false);
    renderMarks();
  }
  // Where an open mark is now: its element if it can still be found, else where it was.
  function ghostRect(m) {
    if (m.selector) {
      try {
        const node = document.querySelector(m.selector);
        if (node && !host.contains(node)) { const r = rectOf(node); if (r.w > 0 && r.h > 0) return r; }
      } catch { /* invalid selector */ }
    }
    const r = m.pageRect;
    return r ? { ...r, ...toView(r) } : null;
  }
  const GSTATUS = { open: 'Open', in_progress: 'Agent working', partial: 'Partly done', review: 'Fixed, please check' };
  function openGhost(m, i, anchor) {
    const ago2 = (t) => { const s2 = (Date.now() - Date.parse(t)) / 1000; return s2 < 3600 ? `${Math.max(1, Math.floor(s2 / 60))} min ago` : s2 < 86400 ? `${Math.floor(s2 / 3600)} h ago` : new Date(t).toLocaleDateString(); };
    gcard.replaceChildren(...[
      el('div', { class: 'm' }, el('span', { class: `chip ${m.status}`, text: GSTATUS[m.status] || m.status }), ` · open feedback ${i + 1} of ${ex.marks.length}`),
      el('div', { class: 't', text: m.type === 'text' ? `Text: “${m.label || ''}”` : m.comment || m.title || '(no comment)' }),
      el('div', { class: 'm', text: [m.a11y || (m.component && `<${m.component}>`), `by ${m.by}`, ago2(m.createdAt)].filter(Boolean).join(' · ') }),
      m.agentNote ? el('div', { class: 'anote', text: `What was done: ${m.agentNote}` }) : null,
      el('div', { class: 'row' },
        el('button', { class: 'sbtn', type: 'button', text: 'Close', onclick: () => show(gcard, false) }),
        el('button', { class: 'sbtn', type: 'button', text: 'See in history', onclick: () => { show(gcard, false); hist.expanded.add(m.requestId); toggleHistory(true); } })),
    ].filter(Boolean));
    show(gcard, true);
    const r = anchor.getBoundingClientRect();
    const w = Math.min(300, window.innerWidth - 16);
    Object.assign(gcard.style, { left: `${Math.min(Math.max(8, r.right - w), window.innerWidth - w - 8)}px`, top: `${r.bottom + 8 + 180 > window.innerHeight ? Math.max(8, r.top - (gcard.offsetHeight || 170) - 8) : r.bottom + 8}px` });
  }
  // Where a drawing goes now: relative to the element it was drawn on (so it follows layout changes),
  // else at its page position.
  function ghostMapper(m) {
    const a = m.shape?.anchor;
    let c = null;
    if (a && m.selector) {
      try { const node = document.querySelector(m.selector); if (node && !host.contains(node)) { const r = rectOf(node); if (r.w > 0 && r.h > 0) c = r; } } catch { /* invalid selector */ }
    }
    if (a && c && a.w > 0) {
      const k = c.w / a.w;
      return (p) => ({ x: c.x + (p.x - a.x) * k, y: c.y + (p.y - a.y) * k });
    }
    return (p) => toView(p);
  }
  function drawGhostShape(m, svg) {
    const sh = m.shape;
    if (!sh) return null;
    const map = ghostMapper(m);
    if ((m.type === 'pen' || m.type === 'arrow') && sh.points?.length >= 2) {
      const pts = sh.points.map(map);
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', svgPath({ type: m.type, points: pts }));
      if (m.status === 'review') path.setAttribute('class', 'review');
      svg.append(path);
      const b = badgePoint({ type: m.type, points: pts });
      return { pinAt: b, outline: null };
    }
    if (m.type === 'text' && sh.points?.length) {
      const p = map(sh.points[0]);
      const label = el('div', { class: 'glabel', text: m.label || ' ' });
      Object.assign(label.style, { left: `${p.x}px`, top: `${p.y}px` });
      return { pinAt: p, outline: null, extra: label };
    }
    if (m.type === 'box' && sh.rect) {
      const p1 = map(sh.rect), p2 = map({ x: sh.rect.x + sh.rect.w, y: sh.rect.y + sh.rect.h });
      return { pinAt: null, outline: { x: p1.x, y: p1.y, w: p2.x - p1.x, h: p2.y - p1.y }, shape: true };
    }
    return null;
  }
  function renderGhosts() {
    if (!state.active || !ex.show || !ex.marks.length) { ghostBox.replaceChildren(); return; }
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'ghostink');
    svg.setAttribute('aria-hidden', 'true');
    const extras = [];
    const boxes = ex.marks.map((m, i) => {
      const drawn = drawGhostShape(m, svg);
      if (drawn && !drawn.outline) {
        // A drawing (line, arrow, text): the shape is drawn above, the pin sits at its start.
        if (drawn.extra) extras.push(drawn.extra);
        const pin = el('button', { class: 'gpin', type: 'button', text: String(i + 1), 'aria-label': `Open feedback ${i + 1}: ${m.comment || m.label || ''}`, title: m.comment || m.label || '' });
        pin.addEventListener('click', (e) => { e.stopPropagation(); openGhost(m, i, pin); });
        const holder = el('div', { class: `ghost pinonly${m.status === 'review' ? ' review' : ''}` }, pin);
        place(holder, { x: drawn.pinAt.x + 11, y: drawn.pinAt.y + 11, w: 0, h: 0 });
        return holder;
      }
      const r = drawn?.outline || ghostRect(m);
      if (!r) return null;
      const pin = el('button', { class: 'gpin', type: 'button', text: String(i + 1), 'aria-label': `Open feedback ${i + 1}: ${m.comment || m.label || ''}`, title: m.comment || m.label || '' });
      pin.addEventListener('click', (e) => { e.stopPropagation(); openGhost(m, i, pin); });
      // A mark on the whole page (body, a full-page wrapper) is shown as a pin only: an outline around everything says nothing.
      const huge = /^(html|body)$/i.test(m.selector || '') || (r.w >= window.innerWidth * 0.9 && r.h >= window.innerHeight * 0.9);
      const box = el('div', { class: `ghost${m.status === 'review' ? ' review' : ''}${huge ? ' pinonly' : ''}${drawn?.shape ? ' shape' : ''}` }, pin);
      place(box, huge ? { x: Math.max(16, r.x + 24), y: Math.max(16, r.y + 24), w: 0, h: 0 } : r);
      return box;
    }).filter(Boolean);
    ghostBox.replaceChildren(svg, ...extras, ...boxes);
  }

  // ---------- history: what this person sent and what happened to it ----------
  const STATUS_TEXT = { open: 'Open', in_progress: 'Agent working', partial: 'Partly done', review: 'Fixed, please check', done: 'Done', wontfix: "Won't fix" };
  const CACHE_KEY = `redlinez_history:${opt.serverUrl}|${opt.projectKey || ''}`;
  const hist = { open: false, loading: false, data: null, savedAt: null, online: null, expanded: new Set(), images: new Map(), timer: 0, tab: null };
  // Tabs as in the desktop app's History: what still needs the agent, what needs you, what is finished.
  const ACTIVE_MARKS = ['open', 'in_progress', 'partial'];
  const HTABS = [
    { id: 'todo', label: 'To do', test: (r) => r.approved === false || r.marks.some((m) => ACTIVE_MARKS.includes(m.status)) || !r.marks.length && ['open', 'in_progress'].includes(r.status) },
    { id: 'confirm', label: 'Confirm', test: (r) => r.marks.some((m) => m.status === 'review') },
    { id: 'done', label: 'Done', test: (r) => r.approved !== false && (r.marks.length ? r.marks.every((m) => m.status === 'done' || m.status === 'wontfix') : ['done', 'wontfix'].includes(r.status)) },
    { id: 'all', label: 'All', test: () => true },
  ];
  const HTAB_KEY = 'redlinez_history_tab';
  function historyHeaders() {
    const h = { 'X-Redlinez-Reporter': reporterToken(), ...authHeader() };
    if (opt.projectKey) h['X-Redlinez-Key'] = opt.projectKey;
    if (user?.id != null && userSignature) { h['X-Redlinez-User'] = String(user.id); h['X-Redlinez-Signature'] = userSignature; }
    return h;
  }
  async function historyFetch(path, init = {}) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8000);
    try {
      return await fetch(`${opt.serverUrl}${path}`, { ...init, signal: ctl.signal, headers: { ...historyHeaders(), ...(init.headers || {}) } });
    } finally { clearTimeout(t); }
  }
  async function loadHistory() {
    hist.loading = true;
    renderHistory();
    try {
      const res = await historyFetch('/api/my-requests');
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      hist.data = body.requests;
      hist.savedAt = Date.now();
      hist.online = true;
      // Kept for when the server cannot be reached: text only, no screenshots.
      storage.set(CACHE_KEY, JSON.stringify({ savedAt: hist.savedAt, requests: body.requests.slice(0, 40) }));
    } catch {
      hist.online = false;
      if (!hist.data) {
        try { const c = JSON.parse(storage.get(CACHE_KEY) || 'null'); if (c) { hist.data = c.requests; hist.savedAt = c.savedAt; } } catch { /* ignore */ }
      }
    }
    hist.loading = false;
    if (!hist.tab) {
      // Open where attention is needed: what to confirm, else what is still being worked on.
      const rs = hist.data || [];
      const saved = storage.get(HTAB_KEY);
      hist.tab = rs.some(HTABS[1].test) ? 'confirm' : saved && HTABS.some((t) => t.id === saved) ? saved : 'todo';
    }
    renderHistory();
  }
  function setHistoryTab(id) {
    hist.tab = id;
    storage.set(HTAB_KEY, id);
    renderHistory();
  }
  // The history panel sits on the right: move the toolbar out from under it while it is open.
  function avoidPanel() {
    if (!state.active) return;
    if (!hist.open) { bar.style.maxWidth = ''; homeBar(); return; }
    const p = panel.getBoundingClientRect();
    if (p.width === 0) return;
    const room = p.left - 8 - EDGE;
    // Narrower space: let the toolbar wrap onto two rows instead of hiding under the panel.
    bar.style.maxWidth = `${Math.max(240, room)}px`;
    const b = bar.getBoundingClientRect();
    if (b.right > p.left - 8) placeBar(Math.max(EDGE, p.left - 8 - b.width), b.top);
  }
  function toggleHistory(force) {
    hist.open = force ?? !hist.open;
    show(panel, hist.open);
    requestAnimationFrame(avoidPanel);
    historyBtn.setAttribute('aria-pressed', String(hist.open));
    clearInterval(hist.timer);
    if (hist.open) {
      renderHistory();
      loadHistory();
      hist.timer = setInterval(loadHistory, 15000); // statuses change as the agent works
    }
  }
  const ago = (t) => {
    const s = (Date.now() - (typeof t === 'number' ? t : Date.parse(t))) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(t).toLocaleDateString();
  };
  const chip = (status, text) => el('span', { class: `chip ${status}`, text: text || STATUS_TEXT[status] || status });
  async function changeMarks(r, marks) {
    try {
      const res = await historyFetch(`/api/my-requests/${r.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ marks }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      say('Thanks, that was recorded.');
      await loadHistory();
    } catch (e) {
      say(`Could not save that: ${e.message}. Is the Redlinez server reachable?`, 'err');
    }
  }
  async function showImage(r, holder) {
    if (hist.images.has(r.id)) { holder.replaceChildren(el('img', { src: hist.images.get(r.id), alt: 'Screenshot with your marks' })); return; }
    holder.replaceChildren(el('span', { class: 'm', text: 'Loading the screenshot…' }));
    try {
      const res = await historyFetch(`/api/my-requests/${r.id}/annotated`);
      if (!res.ok) throw new Error();
      const url = URL.createObjectURL(await res.blob());
      hist.images.set(r.id, url);
      holder.replaceChildren(el('img', { src: url, alt: 'Screenshot with your marks' }));
    } catch {
      holder.replaceChildren(el('span', { class: 'm', text: 'The screenshot is not available right now.' }));
    }
  }
  function markLabel(m) {
    if (m.type === 'text') return `Text: “${m.label || ''}”`;
    const what = m.target?.text ? `“${m.target.text.slice(0, 40)}”` : m.target?.component ? `<${m.target.component}>` : m.target?.tag || m.type;
    return m.comment || what;
  }
  function requestCard(r) {
    const open = hist.expanded.has(r.id);
    const toggle = () => { open ? hist.expanded.delete(r.id) : hist.expanded.add(r.id); renderHistory(); };
    const waiting = r.marks.filter((m) => m.status === 'review').length;
    const head = el('button', { class: 'head', type: 'button', 'aria-expanded': String(open), onclick: toggle },
      el('div', { class: 't', text: r.title || r.note || 'Feedback' }),
      el('div', { class: 'm' }, r.approved === false ? chip('pending', 'Waiting for the team') : chip(r.status),
        el('span', { text: `${r.marks.length} mark${r.marks.length === 1 ? '' : 's'}` }),
        waiting ? el('span', { text: `${waiting} to check` }) : null,
        el('span', { text: ago(r.createdAt) })));
    const card = el('div', { class: 'item' }, head);
    if (!open) return card;
    const body = el('div', { class: 'body' });
    const toConfirm = r.marks.filter((m) => m.status === 'review');
    if (hist.online && toConfirm.length > 1) {
      body.append(el('div', { class: 'bulk' }, el('button', { class: 'sbtn ok', type: 'button', text: `Confirm all ${toConfirm.length} fixed`,
        onclick: () => changeMarks(r, toConfirm.map((m) => ({ n: m.n, status: 'done' }))) })));
    }
    if (r.note) body.append(el('div', { class: 'm', text: `Note: ${r.note}` }));
    for (const m of r.marks) {
      const row = el('div', { class: 'hmark' }, el('span', { class: 'n', text: String(m.n) }), el('span', { text: markLabel(m) }), ' ', chip(m.status));
      if (m.agentNote) row.append(el('div', { class: 'anote', text: `What was done: ${m.agentNote}` }));
      if (m.userFeedback) row.append(el('div', { class: 'anote you', text: `You said: ${m.userFeedback}` }));
      if (hist.online && (m.status === 'review' || m.status === 'partial')) {
        row.append(el('div', { class: 'acts' },
          el('button', { class: 'sbtn ok', type: 'button', text: 'Confirm fixed', onclick: () => changeMarks(r, [{ n: m.n, status: 'done' }]) }),
          el('button', { class: 'sbtn', type: 'button', text: 'Not fixed yet', onclick: () => {
            const feedback = window.prompt('What is still wrong?') ?? null;
            if (feedback !== null) changeMarks(r, [{ n: m.n, status: 'open', feedback: feedback || undefined }]);
          } })));
      } else if (hist.online && m.status === 'done') {
        row.append(el('div', { class: 'acts' }, el('button', { class: 'sbtn', type: 'button', text: 'Reopen', onclick: () => {
          const feedback = window.prompt('What is wrong now?') ?? null;
          if (feedback !== null) changeMarks(r, [{ n: m.n, status: 'open', feedback: feedback || undefined }]);
        } })));
      }
      body.append(row);
    }
    const steps = [{ at: r.createdAt, text: 'You sent it' }];
    if (r.agentSeenAt) steps.push({ at: r.agentSeenAt, text: 'An agent picked it up' });
    for (const h of r.history || []) {
      if (h.by === 'agent' && h.status) steps.push({ at: h.at, text: `Agent: ${STATUS_TEXT[h.status] || h.status}${h.note ? ` — ${h.note}` : ''}` });
      if ((h.by === 'user' || h.by === 'reporter') && h.status) steps.push({ at: h.at, text: `${h.by === 'user' ? 'Team' : 'You'}: ${STATUS_TEXT[h.status] || h.status}` });
    }
    body.append(el('ul', { class: 'timeline' }, ...steps.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map((x) => el('li', { text: `${ago(x.at)} · ${x.text}` }))));
    if (r.hasImage && hist.online) {
      const holder = el('div');
      holder.append(el('button', { class: 'sbtn', type: 'button', text: 'Show screenshot', onclick: () => showImage(r, holder) }));
      if (hist.images.has(r.id)) showImage(r, holder);
      body.append(holder);
    }
    if (r.page?.url) body.append(el('div', { class: 'm', text: r.page.url }));
    card.append(body);
    return card;
  }
  async function renderHistory() {
    if (!hist.open) return;
    const pendingItems = outbox ? await outbox.list() : [];
    const stateLine = hist.loading && !hist.data ? el('div', { class: 'state', text: 'Loading…' })
      : hist.online === false ? el('div', { class: 'state off', text: hist.savedAt ? `The Redlinez server is not reachable. Showing what was saved ${ago(hist.savedAt)}.` : 'The Redlinez server is not reachable, and nothing was saved in this browser yet.' })
      : el('div', { class: 'state', text: 'Updates every few seconds while this is open.' });
    const rs = hist.data || [];
    const tab = HTABS.find((t) => t.id === hist.tab) || HTABS[0];
    const tabs = el('div', { class: 'htabs', role: 'tablist', 'aria-label': 'Filter your feedback' }, ...HTABS.map((t) => {
      const n = rs.filter(t.test).length + (t.id === 'todo' || t.id === 'all' ? pendingItems.length : 0);
      return el('button', { class: 'htab', type: 'button', role: 'tab', 'aria-selected': String(t.id === tab.id), onclick: () => setHistoryTab(t.id) },
        t.label, el('i', { class: t.id === 'confirm' && n ? 'hot' : '', text: String(n) }));
    }));
    const list = el('div', { class: 'list', role: 'tabpanel' });
    if (pendingItems.length && (tab.id === 'todo' || tab.id === 'all')) {
      list.append(el('h4', { text: 'Waiting to send' }));
      for (const it of pendingItems) {
        const p = it.payload;
        list.append(el('div', { class: 'item' }, el('div', { class: 'head' },
          el('div', { class: 't', text: p.marks?.find((m) => m.comment)?.comment || p.note || p.marks?.find((m) => m.text)?.text || 'Feedback' }),
          el('div', { class: 'm' }, chip('waiting', 'Not sent yet'), el('span', { text: `${p.marks?.length || 0} mark${p.marks?.length === 1 ? '' : 's'}` }), el('span', { text: ago(it.createdAt) }),
            it.lastError ? el('span', { text: it.lastError }) : null))));
      }
    }
    const shown = rs.filter(tab.test);
    if (shown.length) {
      if (pendingItems.length && (tab.id === 'todo' || tab.id === 'all')) list.append(el('h4', { text: 'Sent' }));
      shown.forEach((r) => list.append(requestCard(r)));
    } else if (!(pendingItems.length && (tab.id === 'todo' || tab.id === 'all')) && !hist.loading) {
      const EMPTY = {
        todo: rs.length ? 'Nothing waiting for the agent.' : 'Nothing yet. Mark something on the page and press Send: you can follow it here.',
        confirm: 'Nothing to check. When the agent says something is fixed, it shows up here for you to confirm.',
        done: 'Nothing finished yet.',
        all: 'Nothing yet. Mark something on the page and press Send: you can follow it here.',
      };
      list.append(el('p', { class: 'empty', text: EMPTY[tab.id] }));
    }
    panel.replaceChildren(
      el('header', {}, el('b', { text: 'Your feedback' }),
        el('button', { class: 'ibtn', type: 'button', title: 'Refresh', 'aria-label': 'Refresh', onclick: () => { flush({ force: true }).then(loadHistory); } }, icon('refresh')),
        el('button', { class: 'ibtn', type: 'button', title: 'Close', 'aria-label': 'Close history', onclick: () => toggleHistory(false) }, icon('close'))),
      stateLine, tabs, list);
  }

  function say(text, kind) {
    toast.textContent = text;
    toast.className = `toast${kind ? ` ${kind}` : ''}`;
    show(toast, true);
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => show(toast, false), kind ? 7000 : 3500);
  }

  // The page element under the pointer, ignoring our own overlay.
  function pageElementAt(x, y) {
    for (const node of document.elementsFromPoint(x, y)) {
      if (node !== host && !host.contains(node) && node !== document.documentElement) return node;
    }
    return document.body;
  }
  // The smallest element that holds the whole rectangle (viewport coordinates).
  function elementAround(r) {
    let target = pageElementAt(r.x + r.w / 2, r.y + r.h / 2);
    while (target.parentElement && target !== document.body) {
      const b = rectOf(target);
      if (b.x <= r.x + 2 && b.y <= r.y + 2 && b.x + b.w >= r.x + r.w - 2 && b.y + b.h >= r.y + r.h - 2) break;
      target = target.parentElement;
    }
    return target;
  }

  // A mark in viewport coordinates, for drawing. Element marks follow their element.
  function viewMark(m) {
    if (m.el?.isConnected) return { ...m, rect: rectOf(m.el) };
    const out = { ...m };
    if (m.rect) out.rect = { ...m.rect, ...toView(m.rect) };
    if (m.points) out.points = m.points.map(toView);
    return out;
  }

  function renderMarks() {
    renderGhosts();
    while (ink.lastChild) ink.lastChild.remove();
    ink.append(preview);
    const boxes = [];
    for (const m of state.marks) {
      const v = viewMark(m);
      const badge = el('button', { class: 'badge', type: 'button', text: String(m.n), 'aria-label': `Edit mark ${m.n}`, onclick: (e) => { e.stopPropagation(); edit(m); } });
      if (m.type === 'pen' || m.type === 'arrow') {
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', svgPath(v));
        ink.append(path);
        const p = badgePoint(v);
        const holder = el('div', { class: 'mark' }, badge);
        place(holder, { x: p.x, y: p.y, w: 0, h: 0 });
        boxes.push(holder);
      } else if (m.type === 'text') {
        const p = v.points[0];
        const label = el('div', { class: 'label', text: m.comment || ' ' }, badge);
        Object.assign(label.style, { left: `${p.x}px`, top: `${p.y}px` });
        boxes.push(label);
      } else {
        const box = el('div', { class: 'mark outline' }, badge);
        place(box, v.rect);
        boxes.push(box);
      }
    }
    for (const r of state.redactions) {
      const box = el('div', { class: 'redact' }, el('button', { type: 'button', text: '×', 'aria-label': 'Remove hidden area', title: 'Remove hidden area',
        onclick: (e) => { e.stopPropagation(); state.redactions = state.redactions.filter((x) => x !== r); state.order = state.order.filter((x) => x !== r); refresh(); } }));
      place(box, { ...r, ...toView(r) });
      boxes.push(box);
    }
    marksBox.replaceChildren(...boxes);
  }

  function refresh() {
    renderMarks();
    const n = state.marks.length;
    const away = [...parked.entries()].filter(([, d]) => d.marks.length);
    const awayN = away.reduce((k, [, d]) => k + d.marks.length, 0);
    count.textContent = [n ? `${n} mark${n === 1 ? '' : 's'}` : '', awayN ? `${awayN} elsewhere` : ''].filter(Boolean).join(' · ');
    count.title = awayN ? `Unsent marks on ${away.map(([p, d]) => `${p} (${d.marks.length})`).join(', ')}. Go back to that page to send them.` : '';
    sendBtn.disabled = state.sending || (!n && !noteInput.value.trim());
    undoBtn.disabled = !state.order.length || state.sending;
    sendBtn.textContent = state.sending ? 'Sending…' : 'Send';
    for (const t of TOOLS) toolButtons[t.id].setAttribute('aria-pressed', String(state.tool === t.id));
    fitBar();
  }
  // The toolbar's width changes with its content (counts, sign-in): keep a moved toolbar fully on screen.
  function fitBar() {
    if (state.active && bar.classList.contains('moved') && !barDrag.press) placeBar(parseFloat(bar.style.left) || 0, parseFloat(bar.style.top) || 0);
  }

  function reposition() {
    cancelAnimationFrame(state.raf);
    state.raf = requestAnimationFrame(() => {
      if (!launch.hidden && !btn.press) homeButton();
      if (state.active) { renderMarks(); if (!barDrag.press) { homeBar(); if (hist.open) avoidPanel(); } }
      if (state.editing) placePop(state.editing);
    });
  }

  function setTool(id) {
    state.tool = id;
    layer.classList.toggle('text', id === 'text');
    show(hoverBox, false); show(hoverTag, false);
    state.hoverLock = null;
    hint.textContent = TOOLS.find((t) => t.id === id).hint;
    show(hint, state.active);
    placeHint();
    refresh();
  }

  // ---------- comment popover ----------
  function placePop(m) {
    const r = markBounds(viewMark(m));
    const w = Math.min(300, window.innerWidth - 16);
    const h = pop.offsetHeight || 170;
    let top = r.y + r.h + 10;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.y - h - 10);
    if (top < 8 || (r.y < 8 && r.y + r.h > window.innerHeight - 8)) top = Math.max(8, window.innerHeight - h - 80);
    const left = Math.min(Math.max(8, r.x), window.innerWidth - w - 8);
    Object.assign(pop.style, { left: `${left}px`, top: `${top}px` });
  }

  const nameOf = (t) => (t ? t.context?.a11y || (t.component ? `<${t.component}>` : '') || t.tag : '?');
  function describeMark(m) {
    if (m.type === 'text') return 'Text on the page';
    if (m.type === 'pen') return 'Drawing';
    if (m.type === 'arrow') return `Arrow: ${nameOf(m.from)} → ${nameOf(m.target)}`;
    if (m.type === 'box') return 'Drawn box';
    return [m.target.component && `<${m.target.component}>`, m.target.tag, m.target.text && `“${m.target.text.slice(0, 40)}”`].filter(Boolean).join(' · ');
  }

  function edit(m) {
    state.editing = m;
    const isText = m.type === 'text';
    const area = el('textarea', {
      placeholder: isText ? 'Text to show on the page' : 'What should change here?',
      'aria-label': isText ? `Text for mark ${m.n}` : `Comment for mark ${m.n}`, maxlength: isText ? '300' : '4000',
    });
    area.value = m.comment;
    if (isText) area.addEventListener('input', () => { m.comment = area.value; renderMarks(); });
    const done = () => {
      if (state.editing !== m) return;
      m.comment = isText ? area.value.replace(/\s+$/, '') : area.value.trim();
      closePop();
      if (isText && !m.comment.trim()) { removeMark(m); refresh(); }
    };
    area.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); done(); }
      if (e.key === 'Escape') { e.preventDefault(); done(); }
    });
    state.commitEdit = done;
    pop.replaceChildren(
      el('div', { class: 'what', text: `#${m.n} · ${describeMark(m)}` }), area,
      el('div', { class: 'keys', text: 'Enter to save · Shift+Enter for a new line' }),
      el('div', { class: 'row' },
        el('button', { class: 'btn', type: 'button', text: 'Remove', onclick: () => { state.editing = null; removeMark(m); closePop(); } }),
        el('button', { class: 'btn send', type: 'button', text: 'Done', onclick: done })));
    show(pop, true);
    placePop(m);
    area.focus();
  }
  function closePop() {
    state.editing = null;
    state.commitEdit = null;
    // Give the keyboard back to the page, so tool shortcuts work again right away.
    root.activeElement?.blur?.();
    pop.replaceChildren();
    show(pop, false);
    refresh();
  }
  function commitEdit() { state.commitEdit?.(); }
  function removeMark(m) {
    state.order = state.order.filter((x) => x !== m);
    state.marks = state.marks.filter((x) => x !== m);
    state.marks.forEach((x, i) => { x.n = i + 1; });
  }
  function undo() {
    if (state.editing) closePop();
    const last = state.order.pop();
    if (!last) return;
    if (state.redactions.includes(last)) state.redactions = state.redactions.filter((x) => x !== last);
    else removeMark(last);
    refresh();
  }

  /** type: element | box | pen | arrow | text. rect/points in viewport coordinates. */
  function addMark(type, { rect, points, target, from }) {
    const m = { n: state.marks.length + 1, type, comment: '', el: type === 'element' ? target : null, anchorEl: target, target: describeElement(target) };
    if (from) m.from = describeElement(from);
    if (rect) m.rect = { ...toPage(rect), w: rect.w, h: rect.h };
    if (points) m.points = points.map(toPage);
    state.marks.push(m);
    state.order.push(m);
    refresh();
    edit(m);
  }

  // ---------- hover highlight (select tool) ----------
  function showHover(target) {
    state.hoverEl = target;
    const r = rectOf(target);
    place(hoverBox, r);
    show(hoverBox, true);
    const info = describeElement(target);
    const up = target.parentElement && target !== document.body;
    hoverTag.textContent = [info.component && `<${info.component}>`, info.tag + (info.id ? `#${info.id}` : ''), `${Math.round(r.w)}×${Math.round(r.h)}`, up && '↑ parent'].filter(Boolean).join(' · ');
    Object.assign(hoverTag.style, { left: `${Math.max(4, r.x)}px`, top: `${r.y > 26 ? r.y - 24 : Math.min(window.innerHeight - 24, r.y + r.h + 4)}px` });
    show(hoverTag, true);
  }
  function stepHover(dir) {
    if (!state.hoverEl) return;
    if (dir === 'up') {
      const parent = state.hoverEl.parentElement;
      if (!parent || state.hoverEl === document.body) return;
      state.hoverStack.push(state.hoverEl);
      showHover(parent);
    } else {
      const child = state.hoverStack.pop() || state.hoverEl.firstElementChild;
      if (!child) return;
      showHover(child);
    }
    state.hoverLock = state.hoverLock || { ...state.lastPointer };
  }

  // ---------- pointer handling on the marking layer ----------
  function onMove(e) {
    state.lastPointer = { x: e.clientX, y: e.clientY };
    if (state.editing || state.sending) return;
    const d = state.down;
    if (d) {
      const pt = { x: e.clientX, y: e.clientY };
      if (state.tool === 'pen') {
        const last = d.points[d.points.length - 1];
        if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 2) d.points.push(pt);
        preview.setAttribute('d', svgPath({ type: 'pen', points: d.points }));
      } else if (state.tool === 'arrow') {
        preview.setAttribute('d', svgPath({ type: 'arrow', points: [d.points[0], pt] }));
      } else if (state.tool === 'select' || state.tool === 'hide') {
        const dx = pt.x - d.x, dy = pt.y - d.y;
        if (d.drag || Math.hypot(dx, dy) > DRAG_PX) {
          d.drag = true;
          show(hoverBox, false); show(hoverTag, false);
          place(dragBox, { x: Math.min(pt.x, d.x), y: Math.min(pt.y, d.y), w: Math.abs(dx), h: Math.abs(dy) });
          show(dragBox, true);
        }
      }
      return;
    }
    if (state.tool !== 'select') return;
    if (state.hoverLock && Math.hypot(e.clientX - state.hoverLock.x, e.clientY - state.hoverLock.y) < 12) return;
    state.hoverLock = null;
    state.hoverStack = [];
    showHover(pageElementAt(e.clientX, e.clientY));
  }
  function onDown(e) {
    if (e.button !== 0 || state.sending) return;
    if (state.editing) { commitEdit(); return; }
    state.down = { x: e.clientX, y: e.clientY, drag: false, points: [{ x: e.clientX, y: e.clientY }] };
    try { layer.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    e.preventDefault();
  }
  function onUp(e) {
    const d = state.down;
    state.down = null;
    show(dragBox, false);
    preview.setAttribute('d', '');
    if (!d) return;
    const end = { x: e.clientX, y: e.clientY };
    if (state.tool === 'pen') {
      d.points.push(end);
      if (pathLength(d.points) < 12) return;
      const points = simplify(d.points, 2);
      const b = bboxOf(points);
      addMark('pen', { points, target: elementAround({ x: b.x, y: b.y, w: Math.max(1, b.w), h: Math.max(1, b.h) }) });
    } else if (state.tool === 'arrow') {
      if (Math.hypot(end.x - d.x, end.y - d.y) < 16) return;
      // Both ends matter: an arrow usually means "this (tail) → there (head)".
      addMark('arrow', { points: [{ x: d.x, y: d.y }, end], target: pageElementAt(end.x, end.y), from: pageElementAt(d.x, d.y) });
    } else if (state.tool === 'text') {
      addMark('text', { points: [{ x: d.x, y: d.y }], target: pageElementAt(d.x, d.y) });
    } else if (state.tool === 'hide') {
      const r = { x: Math.min(end.x, d.x), y: Math.min(end.y, d.y), w: Math.abs(end.x - d.x), h: Math.abs(end.y - d.y) };
      if (r.w < 6 || r.h < 6) return;
      const hidden = { ...toPage(r), w: r.w, h: r.h };
      state.redactions.push(hidden);
      state.order.push(hidden);
      refresh();
    } else if (d.drag) {
      const r = { x: Math.min(end.x, d.x), y: Math.min(end.y, d.y), w: Math.abs(end.x - d.x), h: Math.abs(end.y - d.y) };
      if (r.w < 8 || r.h < 8) return;
      addMark('box', { rect: r, target: elementAround(r) });
    } else {
      const target = state.hoverLock && state.hoverEl ? state.hoverEl : pageElementAt(end.x, end.y);
      show(hoverBox, false); show(hoverTag, false);
      state.hoverLock = null;
      state.hoverStack = [];
      addMark('element', { rect: rectOf(target), target });
    }
  }
  layer.addEventListener('pointermove', onMove);
  layer.addEventListener('pointerdown', onDown);
  layer.addEventListener('pointerup', onUp);
  layer.addEventListener('pointercancel', () => { state.down = null; show(dragBox, false); preview.setAttribute('d', ''); });
  layer.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });
  layer.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---------- open / close ----------
  function open() {
    if (state.active) return;
    state.active = true;
    state.path = pathNow();
    // Drafts left on this page earlier (made, then you moved on and sent from another page) come back.
    const back = parked.get(state.path);
    if (back) { parked.delete(state.path); state.marks = back.marks; state.redactions = back.redactions; state.order = back.order; }
    show(launch, false); show(layer, true); show(bar, true);
    ink.style.display = '';
    setTool(state.tool);
    refresh();
    homeBar();
    eyeBtn.classList.toggle('on', ex.show);
    eyeBtn.setAttribute('aria-pressed', String(ex.show));
    loadExisting();
    // Live while marking: new items show up, fixed ones disappear (also after a client-side page change).
    clearInterval(ex.timer);
    ex.timer = setInterval(() => { if (state.active && !state.sending) loadExisting(); }, 15000);
  }
  function close(force) {
    if (!state.active) return;
    const total = state.marks.length + [...parked.values()].reduce((k, d) => k + d.marks.length, 0);
    if (!force && total && !window.confirm(`Discard ${total} mark${total === 1 ? '' : 's'}?`)) return;
    // Sending only sends this page's marks: drafts parked on other pages are kept for when you go back.
    if (force !== 'sent') parked.clear();
    state.active = false;
    state.marks = [];
    state.redactions = [];
    state.order = [];
    state.editing = null;
    state.commitEdit = null;
    state.down = null;
    noteInput.value = '';
    for (const node of [layer, bar, pop, hoverBox, hoverTag, dragBox, hint]) show(node, false);
    toggleHistory(false);
    show(gcard, false);
    show(acct, false);
    ghostBox.replaceChildren();
    clearInterval(ex.timer);
    ink.style.display = 'none';
    preview.setAttribute('d', '');
    show(launch, true);
    homeButton();
    refresh();
  }

  // ---------- send ----------
  async function buildPayload(note) {
    // Element marks may have moved since they were made: use where they are now.
    for (const m of state.marks) {
      if (m.el?.isConnected) { const r = rectOf(m.el); m.rect = { ...toPage(r), w: r.w, h: r.h }; }
      if (m.type === 'text') m.text = m.comment;
    }
    let shot = null;
    if (opt.screenshot) {
      try {
        const { capturePage } = await import('./capture.js');
        shot = await capturePage({ marks: state.marks, redactions: state.redactions, host, maskInputs: opt.maskInputs });
      } catch (e) {
        console.warn('[redlinez] Could not capture a screenshot, sending without one:', e?.message || e);
      }
    }
    // Without a screenshot, coordinates are sent relative to the viewport.
    const outMark = (m) => shot?.marks[m.n] || viewMark(m);
    return {
      clientId: newClientId(),
      capturedAt: new Date().toISOString(),
      // Who was signed in when this was made; sent as a header, not in the body.
      authToken: auth?.token || undefined,
      sdk: `redlinez-react-js@${SDK_VERSION}`,
      mode: opt.mode,
      invite: opt.invite || inviteToken() || undefined,
      note,
      page: {
        url: location.href, title: document.title, route: location.pathname, referrer: document.referrer || undefined,
        viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1 },
        scroll: { x: window.scrollX, y: window.scrollY }, language: navigator.language,
      },
      reporter: { ...(user ? { id: user.id != null ? String(user.id) : undefined, name: user.name, email: user.email } : {}), signature: userSignature, anonId: anonId(), token: reporterToken() },
      build: opt.build || {},
      diagnostics: readDiagnostics(),
      marks: state.marks.map((m) => {
        const o = outMark(m);
        const b = markBounds(o);
        return {
          n: m.n, type: m.type, comment: m.type === 'text' ? '' : m.comment, text: m.type === 'text' ? m.comment : undefined,
          rect: { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) },
          points: o.points?.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })),
          target: { ...m.target, pageRect: m.rect || markBounds(m) },
          from: m.from,
          // The drawing in page coordinates, with the element it was drawn on, so it can be shown again in place.
          page: {
            points: m.points?.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })),
            rect: m.rect ? { x: Math.round(m.rect.x), y: Math.round(m.rect.y), w: Math.round(m.rect.w), h: Math.round(m.rect.h) } : undefined,
            anchor: (() => {
              const a = m.anchorEl?.isConnected ? rectOf(m.anchorEl) : null;
              return a ? { x: Math.round(a.x + window.scrollX), y: Math.round(a.y + window.scrollY), w: Math.round(a.w), h: Math.round(a.h) } : undefined;
            })(),
            viewport: { w: window.innerWidth, h: window.innerHeight },
          },
        };
      }),
      images: shot ? { size: shot.size, screenshot: shot.screenshot, annotated: shot.annotated, crops: shot.crops } : undefined,
    };
  }

  async function send() {
    if (state.sending) return;
    commitEdit();
    const note = noteInput.value.trim();
    if (!state.marks.length && !note) return;
    state.sending = true;
    show(hoverBox, false); show(hoverTag, false); show(hint, false);
    refresh();
    try {
      const payload = await buildPayload(note);
      const n = state.marks.length;
      const box = outbox || (await outboxReady);
      // Saved first, sent second: if anything below fails, the submission is still in this browser.
      await box.add(payload);
      state.sending = false;
      close(parked.size ? 'sent' : true);
      const res = await flush({ force: true });
      const mine = res.sent.find((s) => s.clientId === payload.clientId);
      if (mine) {
        loadExisting();
        say(mine.result?.approved === false ? 'Thanks! Your feedback was sent for review.' : `Sent ${n ? `${n} mark${n === 1 ? '' : 's'}` : 'your note'}. Thank you!`);
      } else {
        const left = await box.count();
        say(`The Redlinez server is not reachable. Saved in this browser (${left} waiting); it will be sent automatically.`, 'warn');
      }
    } catch (e) {
      state.sending = false;
      refresh();
      say(e?.message || 'Sending failed', 'err');
      opt.onError?.(e);
    }
  }

  // ---------- global listeners ----------
  function onKey(e) {
    if (hotkeyHit(hotkey, e)) { e.preventDefault(); state.active ? close() : open(); return; }
    if (!state.active || isTyping(e) || state.editing) return;
    const k = e.key.toLowerCase();
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if ((e.metaKey || e.ctrlKey) && k === 'z') { e.preventDefault(); undo(); return; }
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    if (k === 'y') { e.preventDefault(); toggleHistory(); return; }
    if (k === 'e') { e.preventDefault(); toggleExisting(); return; }
    const tool = TOOLS.find((t) => t.key === k);
    if (tool) { e.preventDefault(); e.stopPropagation(); setTool(tool.id); return; }
    if (state.tool === 'select' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); stepHover(e.key === 'ArrowUp' ? 'up' : 'down'); }
  }
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);
  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisible);
  document.body.append(host);
  homeButton();
  // Fonts can change the button's size after the first layout.
  requestAnimationFrame(homeButton);

  const api = {
    open, close: () => close(true),
    /** The Redlinez account signed in on this site, if any. */
    get account() { return auth?.user || null; },
    /** Whether a screenshot is taken with each submission (the prop, unless the website's server setting is Off). */
    get screenshots() { return Boolean(opt.screenshot); },
    /** Open marking mode with the history panel showing. */
    history: () => { open(); toggleHistory(true); },
    setUser(next, signature) { user = next || null; userSignature = signature; },
    /** Try to send everything waiting in this browser now. */
    flush: () => flush({ force: true }),
    /** Submissions saved in this browser that the server has not confirmed yet. */
    pending: async () => (outbox || (await outboxReady)).list(),
    get active() { return state.active; },
    destroy() {
      state.destroyed = true;
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(retryTimer);
      clearInterval(pathTimer);
      clearInterval(hist.timer);
      for (const u of hist.images.values()) URL.revokeObjectURL(u);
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
 *   dev    → shown
 *   team   → shown to people with an invite (?redlinez=<token>), or when `enabled` is passed as true
 *   public → shown to everyone
 * The server can override the mode or switch feedback off (project settings). When the server cannot
 * be reached the overlay is still shown: submissions wait in the browser and are sent later.
 */
// Each initRedlinez call gets a number; only the newest one may mount. In development React Strict Mode
// runs effects twice (run, clean up, run again): both runs fetch the config, and whichever answer comes back
// last used to win, so an older run could replace (and then destroy) the newer widget. See test/strictmode.test.js.
let initGeneration = 0;

/**
 * isCancelled: optional () => boolean. When it returns true after the config request (the caller was
 * unmounted meanwhile), nothing is mounted and null is returned.
 */
export async function initRedlinez(options = {}, isCancelled = () => false) {
  if (typeof window === 'undefined') return null;
  const generation = ++initGeneration;
  const mode = options.mode || 'off';
  if (mode === 'off' || options.enabled === false) return null;
  const serverUrl = String(options.serverUrl || (mode === 'dev' ? LOCAL_SERVER : CLOUD_SERVER)).replace(/\/+$/, '');
  const invite = options.invite || inviteToken();
  if (mode === 'team' && !invite && options.enabled !== true) return null;
  const remote = await fetchRemoteConfig({ serverUrl, projectKey: options.projectKey, invite });
  // Cancelled by the caller, or a newer call started while this one waited: do not mount.
  if (isCancelled() || generation !== initGeneration) return null;
  if (remote === null) console.info(`[redlinez] Server ${serverUrl} is not reachable right now; feedback will be kept in this browser until it is.`);
  if (remote && remote.enabled === false) return null;
  // The website's Screenshots setting on the server wins over the prop when it is "off"
  // (the server would drop the images anyway). The prop can still turn them off locally.
  const screenshot = remote?.screenshots === 'off' ? false : options.screenshot;
  return mountRedlinez({ ...options, ...(screenshot === undefined ? {} : { screenshot }), mode: remote?.mode && remote.mode !== 'off' ? remote.mode : mode, serverUrl, invite });
}
