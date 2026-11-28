// Describes a DOM element for an AI agent: a CSS selector, visible text, key attributes and,
// when the page is a React app, the component that rendered it.

const ATTRS = ['role', 'aria-label', 'name', 'type', 'href', 'src', 'alt', 'placeholder', 'title', 'data-testid', 'data-test', 'data-cy'];
const FORM_TAGS = new Set(['input', 'textarea', 'select']);
// Ids made up at runtime (React useId, Radix, Headless UI, hashes) are useless as selectors.
const GENERATED_ID = /^(:|radix-|headlessui-|react-aria|mui-|rc[-_])|\d{4,}|[a-f0-9]{8,}/i;
// Framework plumbing that says nothing about where the element lives in the codebase.
const INTERNAL = /^(Fragment|Suspense|StrictMode|Profiler|Root|ServerRoot|AppRouter|Router|HotReload|ReactDevOverlay|ClientPageRoot|ClientSegmentRoot|InnerLayoutRouter|OuterLayoutRouter|InnerScrollHandler|ScrollHandler|RenderFromTemplateContext|ScrollAndFocusHandler|InnerScrollAndFocusHandler|SegmentViewNode|SegmentStateProvider|SegmentTrieNode|LayoutRouterContext|ViewTransition|__next_.*|.*Boundary|.*BoundaryHandler|.*ErrorBoundary.*|.*Context|.*Provider|.*Consumer|DevRootHTTPAccessFallback.*|AppDevOverlay.*)$/;

const esc = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : String(s).replace(/[^\w-]/g, '\\$&'));
const unique = (sel) => { try { return document.querySelectorAll(sel).length === 1; } catch { return false; } };
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function selectorFor(el) {
  if (el.id && !GENERATED_ID.test(el.id) && unique(`#${esc(el.id)}`)) return `#${esc(el.id)}`;
  const parts = [];
  for (let node = el; node && node.nodeType === 1 && node !== document.documentElement && parts.length < 8; node = node.parentElement) {
    if (node !== el && node.id && !GENERATED_ID.test(node.id) && unique(`#${esc(node.id)}`)) { parts.unshift(`#${esc(node.id)}`); break; }
    const testId = node.getAttribute('data-testid');
    if (testId) {
      parts.unshift(`[data-testid="${testId.replace(/["\\]/g, '\\$&')}"]`);
      if (unique(parts.join(' > '))) break;
      continue;
    }
    let part = node.localName;
    const parent = node.parentElement;
    if (parent) {
      const same = Array.prototype.filter.call(parent.children, (c) => c.localName === node.localName);
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
    }
    parts.unshift(part);
    // Stop early once the path is unique and long enough to mean something to a reader.
    if (parts.length >= 3 && unique(parts.join(' > '))) break;
  }
  return parts.join(' > ');
}

function fiberOf(el) {
  for (const k in el) if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) return el[k];
  return null;
}

function nameOf(type) {
  if (!type) return null;
  if (typeof type === 'function') return type.displayName || type.name || null;
  if (typeof type === 'object') return type.displayName || type.render?.displayName || type.render?.name || nameOf(type.type) || null;
  return null;
}

// The first stack frame that points at app code rather than at React or the framework.
function frameOf(stack) {
  if (typeof stack !== 'string') return undefined;
  for (const line of stack.split('\n').slice(1)) {
    if (/node_modules|react-dom|react-jsx|jsx-dev-runtime|jsx-runtime|react-server-dom|next[\\/]dist|redlinez/.test(line)) continue;
    const m = /\(?((?:[a-z-]+:\/\/|\/|[A-Za-z]:\\)[^\s)]+)\)?\s*$/.exec(line.trim());
    if (!m) continue;
    const where = m[1].replace(/^webpack-internal:\/\/\/(\([^)]*\)\/)?/, '').replace(/^https?:\/\/[^/]+\//, '/');
    // Bundled chunk URLs (Turbopack, production builds) do not name a source file: better nothing than noise.
    if (/^about:|\/_next\/|\.next\/|\/chunks\/|\/assets\/[^/]+-[\w-]{8,}\.js/.test(where)) return undefined;
    return clip(where, 300);
  }
  return undefined;
}

export function reactInfo(el) {
  let fiber = null;
  for (let node = el; node && !fiber; node = node.parentElement) fiber = fiberOf(node);
  if (!fiber) return {};
  const stack = [];
  let source;
  const add = (name) => { if (name && !INTERNAL.test(name) && stack[stack.length - 1] !== name && stack.length < 6) stack.push(name); };
  for (let f = fiber, depth = 0; f && depth < 200 && stack.length < 6; f = f.return, depth++) {
    if (!source && f._debugSource?.fileName) source = `${f._debugSource.fileName}:${f._debugSource.lineNumber}`; // React 18 and older, dev only
    if (!source && f._debugStack?.stack) source = frameOf(f._debugStack.stack);                                 // React 19, dev only
    add(nameOf(f.type));
    // React 19 dev builds list the Server Components that produced this subtree.
    if (Array.isArray(f._debugInfo)) for (let i = f._debugInfo.length - 1; i >= 0; i--) add(f._debugInfo[i]?.name);
  }
  return { component: stack[0], componentStack: stack, source };
}

export const isMasked = (el) => Boolean(el.closest?.('[data-redlinez-mask]'));

export function describeElement(el) {
  const tag = el.localName;
  const attrs = {};
  for (const a of ATTRS) {
    const v = el.getAttribute?.(a);
    if (v) attrs[a] = clip(v, 200);
  }
  const masked = isMasked(el);
  // Never send what a person typed into a field, or anything the app marked as private.
  let text = '';
  if (!masked && !FORM_TAGS.has(tag)) text = clip((el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim(), 300);
  let html = '';
  if (!masked) {
    const shell = el.cloneNode(false);
    if (FORM_TAGS.has(tag)) shell.removeAttribute('value');
    html = clip(shell.outerHTML.replace(/<\/[^>]+>$/, ''), 400);
  }
  const classes = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean).slice(0, 10) : [];
  return {
    selector: selectorFor(el), tag, id: el.id || undefined, classes, attrs,
    text: text || undefined, html: html || undefined, ...reactInfo(el),
  };
}
