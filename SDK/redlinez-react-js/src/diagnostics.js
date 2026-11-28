// Keeps the last few console errors of the page so a mark can say what was going wrong.
// Listens only; it never changes what the page's own error handling does.

const MAX = 20;
const errors = [];
let installed = false;

const clip = (s) => (s.length > 600 ? `${s.slice(0, 599)}…` : s);
function show(v) {
  if (v instanceof Error) return `${v.name}: ${v.message}`;
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}
function push(text) {
  errors.push(clip(text));
  if (errors.length > MAX) errors.shift();
}

export function installDiagnostics() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const original = console.error;
  console.error = function redlinezConsoleError(...args) {
    try { push(args.map(show).join(' ')); } catch { /* never break the page's logging */ }
    return original.apply(this, args);
  };
  window.addEventListener('error', (e) => { if (e.message) push(`${e.message}${e.filename ? ` (${e.filename}:${e.lineno})` : ''}`); });
  window.addEventListener('unhandledrejection', (e) => push(`Unhandled rejection: ${show(e.reason)}`));
}

export function readDiagnostics() {
  const failedRequests = [];
  try {
    for (const e of performance.getEntriesByType('resource')) {
      if (e.responseStatus >= 400) failedRequests.push({ url: e.name.slice(0, 500), status: e.responseStatus });
    }
  } catch { /* Resource Timing is not available everywhere */ }
  return { consoleErrors: errors.slice(), failedRequests: failedRequests.slice(-15) };
}
