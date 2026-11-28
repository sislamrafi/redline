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

const LANDMARKS = 'header,nav,main,aside,footer,section,article,form,dialog,[role=banner],[role=navigation],[role=main],[role=complementary],[role=contentinfo],[role=dialog],[role=region],[role=form]';
const HEADING = /^h[1-6]$/;
const STYLE_KEYS = ['display', 'position', 'width', 'height', 'margin', 'padding', 'fontSize', 'fontWeight', 'lineHeight', 'color', 'backgroundColor', 'borderRadius', 'textAlign', 'gap'];

// Visible text of an element, without anything inside a data-redlinez-mask element.
function textOf(el, n) {
  let t;
  if (el.querySelector?.('[data-redlinez-mask]')) {
    const copy = el.cloneNode(true);
    copy.querySelectorAll('[data-redlinez-mask]').forEach((x) => x.remove());
    t = copy.textContent;
  } else {
    t = el.innerText ?? el.textContent;
  }
  return clip((t ?? '').replace(/\s+/g, ' ').trim(), n);
}

// "section#pricing", "nav “Main menu”", "form[name=signup]": how a person would name a page region.
function nameRegion(el) {
  const label = el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') && document.getElementById(el.getAttribute('aria-labelledby'))?.textContent);
  let name = el.localName;
  if (el.getAttribute('role')) name += `[role=${el.getAttribute('role')}]`;
  if (el.id && !GENERATED_ID.test(el.id)) name += `#${el.id}`;
  else if (el.getAttribute('name')) name += `[name=${el.getAttribute('name')}]`;
  if (label) name += ` “${clip(label.trim(), 60)}”`;
  return name;
}

function landmarksOf(el) {
  const out = [];
  for (let node = el.parentElement?.closest(LANDMARKS); node && out.length < 3; node = node.parentElement?.closest(LANDMARKS)) out.push(nameRegion(node));
  return out;
}

// The closest heading above the element in reading order: what a person would call "the section it is in".
function headingAbove(el) {
  if (HEADING.test(el.localName)) return undefined;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
  walker.currentNode = el;
  for (let steps = 0; steps < 3000; steps++) {
    const node = walker.previousNode();
    if (!node) break;
    if ((HEADING.test(node.localName) || node.getAttribute('role') === 'heading') && !node.closest('[data-redlinez]')) {
      const t = textOf(node, 120);
      if (t) return `${node.localName === 'div' ? 'heading' : node.localName}: ${t}`;
    }
  }
  return undefined;
}

// "main > section#pricing > div.plans > div.plan:nth-child(2) > button": readable, not necessarily unique.
function breadcrumb(el) {
  const parts = [];
  for (let node = el; node && node.nodeType === 1 && node !== document.body && parts.length < 7; node = node.parentElement) {
    let part = node.localName;
    if (node.id && !GENERATED_ID.test(node.id)) part += `#${node.id}`;
    else {
      const cls = typeof node.className === 'string' ? node.className.split(/\s+/).find((c) => c && !/^(css|sc|jsx|emotion)-|__\w{5,}$/.test(c)) : null;
      if (cls) part += `.${clip(cls, 40)}`;
    }
    const parent = node.parentElement;
    if (parent && parent.children.length > 1) part += `:nth-child(${Array.prototype.indexOf.call(parent.children, node) + 1})`;
    parts.unshift(part);
  }
  return parts.join(' > ');
}

function stylesOf(el) {
  try {
    const cs = getComputedStyle(el);
    const out = {};
    for (const k of STYLE_KEYS) {
      const v = cs[k];
      if (v && v !== 'normal' && v !== 'none' && v !== 'auto' && v !== '0px' && v !== 'rgba(0, 0, 0, 0)' && v !== 'static') out[k] = clip(v, 60);
    }
    return out;
  } catch {
    return undefined;
  }
}

const IMPLICIT_ROLE = {
  a: 'link', button: 'button', nav: 'navigation', main: 'main', header: 'banner', footer: 'contentinfo', aside: 'complementary',
  form: 'form', img: 'img', ul: 'list', ol: 'list', li: 'listitem', table: 'table', tr: 'row', td: 'cell', th: 'columnheader',
  select: 'combobox', textarea: 'textbox', dialog: 'dialog', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
  section: 'region', article: 'article', label: 'label', p: 'paragraph',
};
const INPUT_ROLE = { checkbox: 'checkbox', radio: 'radio', range: 'slider', search: 'searchbox', button: 'button', submit: 'button', reset: 'button' };

// Role and accessible name in the form Playwright aria snapshots use (`button "Save"`), which agents read well.
export function accessibleName(el) {
  const tag = el.localName;
  const role = el.getAttribute('role') || (tag === 'input' ? INPUT_ROLE[el.type] || 'textbox' : IMPLICIT_ROLE[tag]) || '';
  let name = el.getAttribute('aria-label') || '';
  const by = el.getAttribute('aria-labelledby');
  if (!name && by) name = by.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ');
  if (!name && tag === 'img') name = el.getAttribute('alt') || '';
  if (!name && el.id && (tag === 'input' || tag === 'select' || tag === 'textarea')) name = document.querySelector(`label[for="${esc(el.id)}"]`)?.textContent || '';
  if (!name && (tag === 'input' || tag === 'textarea')) name = el.getAttribute('placeholder') || '';
  if (!name && !FORM_TAGS.has(tag) && !isMasked(el)) name = textOf(el, 80);
  if (!name) name = el.getAttribute('title') || '';
  name = clip(name.replace(/\s+/g, ' ').trim(), 80);
  return role || name ? `${role || tag}${name ? ` "${name.replace(/"/g, "'")}"` : ''}` : undefined;
}

// Source location stamped into the DOM at build time by code-inspector-plugin (data-insp-path,
// works with webpack and Turbopack) or set by hand (data-redlinez-source). The nearest one wins.
export function stampedSource(el) {
  const node = el.closest?.('[data-insp-path],[data-redlinez-source]');
  if (!node) return undefined;
  return clip(node.getAttribute('data-redlinez-source') || node.getAttribute('data-insp-path'), 300);
}

/** Where the element is and what it looks like: for an agent that has to find it in the code. */
export function elementContext(el) {
  const r = el.getBoundingClientRect();
  const parent = el.parentElement;
  const sameTag = parent ? Array.prototype.filter.call(parent.children, (c) => c.localName === el.localName) : [];
  const link = el.closest('a[href]');
  return {
    landmarks: landmarksOf(el),
    heading: headingAbove(el),
    path: breadcrumb(el),
    role: el.getAttribute('role') || undefined,
    a11y: accessibleName(el),
    href: link ? clip(link.getAttribute('href'), 300) : undefined,
    position: sameTag.length > 1 ? `${sameTag.indexOf(el) + 1} of ${sameTag.length} <${el.localName}> in its parent` : undefined,
    parentText: parent && !isMasked(parent) ? textOf(parent, 160) || undefined : undefined,
    size: { w: Math.round(r.width), h: Math.round(r.height) },
    pagePoint: { x: Math.round(r.left + (window.scrollX || 0)), y: Math.round(r.top + (window.scrollY || 0)) },
    inViewport: r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth,
    styles: stylesOf(el),
  };
}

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
  if (!masked && !FORM_TAGS.has(tag)) text = textOf(el, 300);
  let html = '';
  if (!masked) {
    const shell = el.cloneNode(false);
    if (FORM_TAGS.has(tag)) shell.removeAttribute('value');
    html = clip(shell.outerHTML.replace(/<\/[^>]+>$/, ''), 400);
  }
  const classes = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean).slice(0, 10) : [];
  let context;
  try { context = elementContext(el); } catch { context = undefined; }
  const react = reactInfo(el);
  const stamped = stampedSource(el);
  return {
    selector: selectorFor(el), tag, id: el.id || undefined, classes, attrs,
    text: text || undefined, html: html || undefined, ...react, source: stamped || react.source, context,
  };
}
