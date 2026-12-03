// Redlinez dashboard: a live list of feedback requests. Everything a visitor wrote is put into the
// page with textContent (never innerHTML), because comments come from untrusted app users.

const $ = (id) => document.getElementById(id);
const TYPE_LABEL = { element: 'selected element', box: 'drawn box', pen: 'freehand drawing', arrow: 'arrow', text: 'text on the page' };
const STATUS_LABEL = { open: 'Open', in_progress: 'In progress', partial: 'Partially done', review: 'Waiting for confirmation', done: 'Done', wontfix: "Won't fix" };

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
  return data;
}

const state = { me: null, requests: [], selected: location.hash.slice(1) || null, tab: null };

// The same tabs as the desktop app's History: what the agent still has to do, what a person has to
// confirm, what is finished. "Approve" holds public-mode feedback that no agent may see yet.
const ACTIVE = ['open', 'in_progress', 'partial'];
// Security scan of feedback waiting for approval (computed by the server).
const RISK = { high: 'High risk', medium: 'Check carefully', low: 'Low risk' };
function riskChip(sec) {
  if (!sec || sec.risk === 'none') return null;
  return h('span', { class: `chip risk ${sec.risk}`, title: sec.flags.map((f) => f.what).join('\n') }, RISK[sec.risk]);
}
function securityBox(sec) {
  if (!sec) return null;
  if (!sec.flags.length) return h('p', { class: 'scan none' }, 'Security scan: nothing suspicious found. That is not proof it is safe.');
  return h('div', { class: `scan ${sec.risk}` },
    h('strong', {}, `Security scan: ${RISK[sec.risk]}`),
    h('ul', {}, sec.flags.map((f) => h('li', {}, `${f.what} `, h('span', { class: 'muted' }, `(${f.where.join(', ')})`)))));
}

const TABS = [
  { id: 'todo', label: 'To do', key: '1', test: (r) => r.approved && r.marks.some((m) => ACTIVE.includes(m.status)) },
  { id: 'confirm', label: 'Confirm', key: '2', test: (r) => r.approved && r.marks.some((m) => m.status === 'review') },
  { id: 'approve', label: 'Approve', key: '3', test: (r) => !r.approved },
  { id: 'done', label: 'Done', key: '4', test: (r) => r.approved && r.marks.length > 0 && r.marks.every((m) => m.status === 'done' || m.status === 'wontfix') },
  { id: 'all', label: 'All', key: '5', test: () => true },
];
const EMPTY = {
  todo: 'Nothing for the agent to do. New feedback appears here as soon as someone sends it. Project keys: Websites page.',
  confirm: 'Nothing to confirm. When an agent reports a mark as fixed, it shows up here for you to check.',
  approve: 'Nothing waiting for approval. Public-mode feedback from visitors lands here first; feedback from you and your team (signed in on the Redline button) goes straight to To do.',
  done: 'Nothing finished yet.',
  all: 'No feedback yet. Your project keys are on the Websites page.',
};

const ago = (iso) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
};
const chip = (status) => h('span', { class: `chip ${status}` }, STATUS_LABEL[status] || status);
const who = (r) => r.reporter?.name || r.reporter?.id || 'Anonymous';
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : null);
const fileUrl = (r, rel) => (rel ? `/files/${r.id}/${rel.split('/').slice(2).join('/')}` : null);

// ---------- list ----------
async function loadList() {
  state.all = (await api(`/api/requests?status=all${state.website ? `&project=${encodeURIComponent(state.website)}` : ''}`)).requests;
  if (!state.tab) {
    let saved = null;
    try { saved = localStorage.getItem('redlinez_dash_tab'); } catch { /* ignore */ }
    // Start where attention is needed, like the desktop app.
    state.tab = state.all.some(TABS[1].test) && !state.all.some(TABS[0].test) ? 'confirm' : saved && TABS.some((t) => t.id === saved) ? saved : 'todo';
  }
  const tab = TABS.find((t) => t.id === state.tab);
  state.requests = state.all.filter(tab.test);
  renderTabs();
  renderList();
}

function renderTabs() {
  $('tabs').replaceChildren(...TABS.map((t) => {
    const n = state.all.filter(t.test).length;
    return h('button', { class: `tab${t.id === state.tab ? ' on' : ''}`, type: 'button', role: 'tab', 'aria-selected': String(t.id === state.tab), title: `${t.label} (${t.key})`,
      onclick: () => setTab(t.id) }, t.label, h('i', { class: (t.id === 'confirm' || t.id === 'approve') && n ? 'hot' : '' }, String(n)));
  }));
}

function setTab(id) {
  state.tab = id;
  try { localStorage.setItem('redlinez_dash_tab', id); } catch { /* ignore */ }
  loadList();
}

function renderList() {
  const list = $('list');
  list.replaceChildren();
  if (!state.requests.length) {
    list.append(h('p', { class: 'empty' }, EMPTY[state.tab] || 'Nothing here.'));
    return;
  }
  for (const r of state.requests) {
    list.append(h('button', { class: `card${r.id === state.selected ? ' sel' : ''}`, type: 'button', onclick: () => select(r.id) },
      h('div', { class: 'card-title' }, r.title || '(no title)'),
      h('div', { class: 'card-meta' },
        r.approved ? chip(r.status) : h('span', { class: 'chip pending' }, 'Needs approval'),
        !r.approved && riskChip(r.security),
        h('span', {}, `${r.marks.length} mark${r.marks.length === 1 ? '' : 's'}`),
        h('span', {}, who(r)),
        h('span', {}, ago(r.createdAt)))));
  }
}

function select(id) {
  state.selected = id;
  history.replaceState(null, '', id ? `#${id}` : location.pathname);
  renderList();
  loadDetail();
}

// ---------- detail ----------
async function loadDetail() {
  const box = $('detail');
  if (!state.selected) {
    box.replaceChildren(h('p', { class: 'empty' }, state.requests.length ? 'Select a request on the left.' : 'Waiting for the first feedback. Open your app, press the Redline button (or Alt+Shift+R), mark something and send it.'));
    return;
  }
  let r;
  try { r = (await api(`/api/requests/${state.selected}`)).request; } catch (e) {
    box.replaceChildren(h('p', { class: 'empty' }, e.status === 404 ? 'This request no longer exists.' : e.message));
    return;
  }
  if (r.id !== state.selected) return;
  box.replaceChildren(...renderDetail(r));
}

async function act(fn) {
  try { await fn(); await Promise.all([loadList(), loadDetail()]); } catch (e) { alert(e.message); }
}
const patch = (r, body) => act(() => api(`/api/requests/${r.id}`, { method: 'PATCH', body }));

function zoom(src) {
  $('zoom-img').src = src;
  $('zoom').showModal();
}

function renderDetail(r) {
  const out = [];
  const page = safeUrl(r.page?.url);
  out.push(h('h1', {}, r.title || '(no title)'));
  out.push(h('div', { class: 'meta' },
    r.approved ? chip(r.status) : h('span', { class: 'chip pending' }, 'Needs approval'),
    h('span', {}, `${who(r)}${r.reporter?.verified ? ' (verified)' : ''}${r.reporter?.email ? ` · ${r.reporter.email}` : ''}`),
    r.reporter?.ip && h('span', {}, `IP ${r.reporter.ip}`),
    h('span', {}, new Date(r.createdAt).toLocaleString()),
    h('span', {}, `mode: ${r.mode}`),
    r.build?.commit && h('span', { class: 'mono' }, `commit ${String(r.build.commit).slice(0, 10)}`),
    r.agentSeenAt && h('span', {}, `agent read it ${ago(r.agentSeenAt)}`)));
  if (page) out.push(h('div', { class: 'meta' }, h('a', { href: page, target: '_blank', rel: 'noopener noreferrer' }, r.page.url)));
  else if (r.page?.url) out.push(h('div', { class: 'meta' }, r.page.url));

  if (!r.approved) {
    out.push(h('div', { class: 'banner' },
      h('p', {}, 'This came in through public mode. It is not work for agents until you approve it (agents can only read it to check it for you). Read it first: the text was written by an unknown visitor.'),
      securityBox(r.security),
      h('button', { class: 'btn primary', type: 'button', onclick: () => patch(r, { approved: true }) }, 'Approve for agents'),
      h('button', { class: 'btn danger', type: 'button', onclick: () => remove(r) }, 'Delete')));
  }

  const shot = fileUrl(r, r.image?.annotated || r.image?.screenshot);
  if (shot) out.push(h('img', { class: 'shot', src: shot, alt: 'Annotated screenshot of the page', onclick: () => zoom(shot) }));
  else out.push(h('p', { class: 'meta' }, 'No screenshot was captured for this request.'));
  if (r.note) out.push(h('div', { class: 'note' }, r.note));

  out.push(h('h2', {}, `Marks (${r.marks.length})`));
  for (const m of r.marks) out.push(renderMark(r, m));

  const toConfirm = r.marks.filter((m) => m.status === 'review');
  out.push(h('div', { class: 'actions' },
    r.approved && toConfirm.length > 0 && h('button', { class: 'btn primary', type: 'button', onclick: () => patch(r, { marks: toConfirm.map((m) => ({ n: m.n, status: 'done' })) }) },
      toConfirm.length === 1 ? 'Confirm fixed' : `Confirm all ${toConfirm.length} fixed`),
    r.approved && r.status !== 'done' && h('button', { class: 'btn', type: 'button', onclick: () => patch(r, { status: 'done' }) }, 'Mark everything done'),
    r.approved && r.status !== 'open' && h('button', { class: 'btn', type: 'button', onclick: () => patch(r, { status: 'open' }) }, 'Reopen everything'),
    r.approved && h('button', { class: 'btn', type: 'button', onclick: () => patch(r, { approved: false }) }, 'Hide from agents'),
    h('button', { class: 'btn danger', type: 'button', onclick: () => remove(r) }, 'Delete request')));

  const d = r.diagnostics || {};
  if (d.consoleErrors?.length || d.failedRequests?.length) {
    out.push(h('details', {}, h('summary', {}, `Page diagnostics (${(d.consoleErrors?.length || 0) + (d.failedRequests?.length || 0)})`),
      h('ul', { class: 'diag mono' },
        (d.consoleErrors || []).map((e) => h('li', {}, e)),
        (d.failedRequests || []).map((f) => h('li', {}, `${f.status} ${f.url}`)))));
  }
  out.push(h('details', {}, h('summary', {}, 'Details'),
    h('dl', { class: 'facts' },
      h('dt', {}, 'Request id'), h('dd', { class: 'mono' }, r.id),
      h('dt', {}, 'Project'), h('dd', {}, r.projectId),
      r.page?.viewport && [h('dt', {}, 'Viewport'), h('dd', {}, `${r.page.viewport.w}×${r.page.viewport.h} at ${r.page.viewport.dpr}x`)],
      r.reporter?.userAgent && [h('dt', {}, 'Browser'), h('dd', {}, r.reporter.userAgent)],
      r.build?.branch && [h('dt', {}, 'Branch'), h('dd', {}, r.build.branch)])));
  return out;
}

function renderMark(r, m) {
  const t = m.target || {};
  const crop = fileUrl(r, m.crop);
  const set = (status, feedback) => patch(r, { marks: [{ n: m.n, status, feedback }] });
  const reopen = () => {
    const feedback = prompt('What is still wrong? (optional, the agent will see this)') ?? undefined;
    set('open', feedback || undefined);
  };
  return h('article', { class: 'mark' },
    h('span', { class: 'badge' }, m.n),
    h('div', { class: 'mark-body' },
      m.type === 'text' && h('div', { class: 'label-text' }, m.label || ''),
      (m.comment || m.type !== 'text') && h('div', { class: 'comment' }, m.comment || '(no comment)'),
      h('div', { class: 'card-meta' }, chip(m.status), h('span', {}, TYPE_LABEL[m.type] || m.type)),
      h('dl', { class: 'facts' },
        t.component && [h('dt', {}, 'Component'), h('dd', { class: 'mono' }, t.componentStack?.length > 1 ? t.componentStack.join(' ‹ ') : t.component)],
        m.type === 'arrow' && m.from && [h('dt', {}, 'From'), h('dd', { class: 'mono' }, [m.from.context?.a11y || m.from.tag, m.from.component && `<${m.from.component}>`].filter(Boolean).join(' · '))],
        m.type === 'arrow' && [h('dt', {}, 'To'), h('dd', {}, 'the element below')],
        t.context?.a11y && [h('dt', {}, 'Element'), h('dd', { class: 'mono' }, t.context.a11y)],
        (t.context?.landmarks?.length || t.context?.heading) && [h('dt', {}, 'On page'), h('dd', {}, [t.context.landmarks?.length && `in ${t.context.landmarks.join(' › ')}`, t.context.heading && `under ${t.context.heading}`].filter(Boolean).join(', '))],
        t.selector && [h('dt', {}, 'Selector'), h('dd', { class: 'mono' }, t.selector)],
        t.text && [h('dt', {}, 'Text'), h('dd', {}, t.text)],
        t.source && [h('dt', {}, 'Source'), h('dd', { class: 'mono' }, t.source)]),
      m.agentNote && h('div', { class: 'agent' }, `Agent: ${m.agentNote}`),
      m.userFeedback && h('div', { class: 'agent user' }, `Feedback: ${m.userFeedback}`)),
    crop && h('img', { class: 'crop', src: crop, alt: `Crop of mark ${m.n}`, onclick: () => zoom(crop) }),
    r.approved && h('div', { class: 'actions' },
      m.status === 'review' && h('button', { class: 'btn small primary', type: 'button', onclick: () => set('done') }, 'Confirm done'),
      !['done', 'review'].includes(m.status) && h('button', { class: 'btn small', type: 'button', onclick: () => set('done') }, 'Mark done'),
      m.status !== 'open' && h('button', { class: 'btn small', type: 'button', onclick: reopen }, 'Reopen'),
      !['wontfix', 'done'].includes(m.status) && h('button', { class: 'btn small', type: 'button', onclick: () => set('wontfix') }, "Won't fix")));
}

function remove(r) {
  if (!confirm('Delete this request and its screenshots? This cannot be undone.')) return;
  act(async () => { await api(`/api/requests/${r.id}`, { method: 'DELETE' }); state.selected = null; history.replaceState(null, '', location.pathname); });
}

// ---------- shared bits for the pages ----------
const page = () => $('page');
// Empty slots (no notice to show, admin-only parts) are skipped instead of printed.
const setPage = (...kids) => page().replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false && k !== ''));
const isAdmin = () => state.me?.role === 'admin';
const envLines = (base, p) => `NEXT_PUBLIC_REDLINEZ_SERVER_URL=${base}\nNEXT_PUBLIC_REDLINEZ_PROJECT_KEY=${p.key}`;
const originsText = (o) => (o === '*' ? 'Any website (no domain set)' : o.join(', '));
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString() : '—');

function copyBtn(text, label = 'Copy') {
  return h('button', { class: 'btn small', type: 'button', onclick: async (e) => {
    try { await navigator.clipboard.writeText(text); e.target.textContent = 'Copied'; setTimeout(() => { e.target.textContent = label; }, 1500); } catch { prompt('Copy this:', text); }
  } }, label);
}
function codeBlock(text) { return h('div', { class: 'code' }, h('pre', {}, text), copyBtn(text)); }
function section(title, ...kids) { return h('section', { class: 'box' }, h('h2', {}, title), ...kids); }
function notice(kind, ...kids) { return h('div', { class: `notice ${kind}` }, ...kids); }
function field(label, input, help) { return h('label', { class: 'field' }, h('span', {}, label), input, help && h('small', {}, help)); }
function form(onsubmit, ...kids) {
  return h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('[type=submit]');
    if (btn) btn.disabled = true;
    try { await onsubmit(new FormData(e.target), e.target); } catch (err) { alert(err.message); } finally { if (btn) btn.disabled = false; }
  } }, ...kids);
}
// A secret shown once: copy it now.
function shownOnce(title, value, note) {
  return notice('ok', h('b', {}, title), h('p', {}, note || 'Copy it now. It is not shown again.'), codeBlock(value));
}

// ---------- page: websites ----------
async function pageWebsites(flash) {
  const { projects } = await api('/api/projects');
  const me = state.me;
  const rows = projects.map((p) => h('tr', {},
    h('td', {}, h('a', { href: `/websites/${p.id}`, 'data-nav': '' }, p.name), p.access === 'member' && h('div', { class: 'muted' }, 'team member')),
    h('td', { class: 'muted' }, p.allowedOrigins === '*' ? 'any' : p.allowedOrigins.filter((o) => !o.startsWith('https://www.')).map((o) => o.replace(/^https?:\/\//, '')).join(', '),
      p.access !== 'member' && p.blockedCount > 0 && h('div', {}, h('a', { href: `/websites/${p.id}#blocked`, 'data-nav': '', class: 'hot' }, `${p.blockedCount} blocked origin${p.blockedCount === 1 ? '' : 's'}`))),
    isAdmin() && h('td', { class: 'muted' }, p.owner?.email || 'no owner'),
    h('td', {}, h('span', { class: 'keycell' }, h('code', {}, p.key), copyBtn(p.key))),
    h('td', {}, p.mode || 'app decides'),
    h('td', { class: 'num' }, `${p.stats.thisMonth}${p.effectiveLimit ? ` / ${p.effectiveLimit}` : ''}`),
    h('td', { class: 'num' }, String(p.stats.todo)),
    h('td', { class: 'num' }, p.stats.review ? h('b', { class: 'hot' }, String(p.stats.review)) : '0'),
    h('td', { class: 'muted' }, p.stats.lastAt ? ago(p.stats.lastAt) : 'never')));
  setPage(
    h('div', { class: 'page-head' }, h('h1', {}, 'Websites'), h('p', { class: 'muted' }, isAdmin() ? 'Every website on this server.' : 'The websites of your account. Each has its own project key for its .env file.')),
    flash,
    section('Add a website',
      form(async (f) => {
        const domains = String(f.get('domains')).split(/[\s,]+/).filter(Boolean);
        if (f.get('dev') && domains.length) domains.push('http://localhost:*');
        const r = await api('/api/projects', { method: 'POST', body: { name: f.get('name'), domains, ...(isAdmin() && f.get('owner') ? { ownerEmail: f.get('owner') } : {}) } });
        navigate(`/websites/${r.project.id}`);
      },
      h('div', { class: 'row' },
        field('Name', h('input', { name: 'name', required: true, placeholder: 'Ledgerly' })),
        field('Domains', h('input', { name: 'domains', placeholder: 'ledgerly.com' }), 'Only pages on these can send feedback. A domain also allows www. More can be added later.'),
        isAdmin() && field('Owner (email)', h('input', { name: 'owner', type: 'email', placeholder: me.user?.email || 'leave empty' }))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'dev', checked: true }), ' Also allow localhost on any port, for development'),
      h('button', { class: 'btn primary', type: 'submit' }, 'Add website'))),
    projects.length > 0 && h('p', { class: 'muted' }, 'The project key goes in your app\'s .env (it is public). Click a website for the full setup, its team and the agent command.'),
    section(`All websites (${projects.length})`,
      projects.length
        ? h('div', { class: 'table-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Domains'), isAdmin() && h('th', {}, 'Owner'), h('th', {}, 'Project key'), h('th', {}, 'Mode'), h('th', { class: 'num' }, 'This month'), h('th', { class: 'num' }, 'To do'), h('th', { class: 'num' }, 'Confirm'), h('th', {}, 'Last feedback'))),
          h('tbody', {}, rows)))
        : h('p', { class: 'muted' }, 'No websites yet. Add one above to get its project key.')));
}

// ---------- allowed origins (CORS) of a website ----------
// Pages on these origins may use the website's project key. Several per website (aliases): the live domain,
// www, staging, preview deployments, local development servers.
function originsSection(p, reload) {
  const list = p.allowedOrigins === '*' ? [] : p.allowedOrigins.slice();
  const save = async (next) => {
    await api(`/api/projects/${p.id}`, { method: 'PATCH', body: { domains: next } });
    reload();
  };
  const add = async (value) => {
    const v = String(value || '').trim();
    if (!v) return;
    try { await save([...list, ...v.split(/[\s,]+/).filter(Boolean)]); } catch (e) { alert(e.message); }
  };
  const input = h('input', { name: 'origin', placeholder: 'https://staging.example.com, example.com or http://localhost:*', 'aria-label': 'Origin to allow' });
  const quick = (label, value) => !list.includes(value) && h('button', { class: 'btn small', type: 'button', onclick: () => add(value) }, `+ ${label}`);
  return section('Allowed origins (CORS)',
    h('p', { class: 'muted' }, 'Only pages on these origins can use this website\'s project key. Add every place the app runs: the live domain, www, staging, preview deployments and your local dev server.'),
    list.length
      ? h('ul', { class: 'origins' }, list.map((o) => h('li', {},
        h('code', {}, o), o.endsWith(':*') && h('span', { class: 'muted' }, 'any port'),
        h('button', { class: 'btn small danger', type: 'button', 'aria-label': `Remove ${o}`, onclick: async () => {
          if (list.length === 1 && !confirm('Remove the last origin? With none, any website can use this key.')) return;
          if (list.length > 1 && !confirm(`Stop accepting feedback from ${o}?`)) return;
          try { await save(list.filter((x) => x !== o)); } catch (e) { alert(e.message); }
        } }, 'Remove'))))
      : notice('warn', 'No origins: any website can use this project key. Add at least your live domain.'),
    form(async (f, el) => { await add(f.get('origin')); el.reset(); },
      h('div', { class: 'row' }, h('label', { class: 'field' }, h('span', {}, 'Add an origin'), input,
        h('small', {}, 'A full origin (https://staging.example.com, http://localhost:3000), a domain (example.com also allows www) or http://localhost:* for any port.')),
        h('button', { class: 'btn', type: 'submit' }, 'Add'))),
    h('div', { class: 'row quick' }, quick('localhost, any port', 'http://localhost:*'), quick('http://localhost:3000', 'http://localhost:3000'), quick('127.0.0.1, any port', 'http://127.0.0.1:*')));
}

// Pages that tried to use this website's key from an origin it does not allow. One click allows one.
function blockedSection(p, reload) {
  const list = p.blocked || [];
  if (!list.length) return null;
  const act = async (method, origin, question) => {
    if (question && !confirm(question)) return;
    try { await api(`/api/projects/${p.id}/blocked`, { method, body: { origin } }); reload(); } catch (e) { alert(e.message); }
  };
  if (location.hash === '#blocked') requestAnimationFrame(() => $('blocked')?.scrollIntoView({ block: 'start' }));
  return h('section', { class: 'box blocked', id: 'blocked' },
    h('h2', {}, `Blocked requests (${list.length})`),
    h('p', { class: 'muted' }, 'These pages tried to use this website\'s project key but their origin is not allowed, so the Redline button did not work there. ' +
      'Allow the ones that are yours (staging, previews, a new domain). Anyone can send a fake origin to the server, so only allow domains you recognise.'),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Origin'), h('th', { class: 'num' }, 'Attempts'), h('th', {}, 'First'), h('th', {}, 'Last'), h('th', {}, ''))),
      h('tbody', {}, list.map((b) => h('tr', {},
        h('td', {}, h('code', {}, b.origin)),
        h('td', { class: 'num' }, String(b.count)),
        h('td', { class: 'muted' }, ago(b.firstAt)),
        h('td', { class: 'muted' }, ago(b.lastAt)),
        h('td', { class: 'num nowrap' },
          h('button', { class: 'btn small primary', type: 'button', onclick: () => act('POST', b.origin, `Allow ${b.origin} to use this website's project key?`) }, 'Allow'), ' ',
          h('button', { class: 'btn small', type: 'button', onclick: () => act('DELETE', b.origin) }, 'Dismiss'))))))));
}

// ---------- page: one website ----------
async function pageWebsite(id) {
  const { project: p } = await api(`/api/projects/${id}`);
  const base = state.me.baseUrl || location.origin;
  const st = p.stats;
  const reload = () => pageWebsite(id);
  const stat = (label, value, hot) => h('div', { class: `stat${hot ? ' hot' : ''}` }, h('b', {}, String(value)), h('span', {}, label));
  const domains = p.allowedOrigins === '*' ? '' : p.allowedOrigins.join('\n');
  const canEdit = p.access !== 'member';
  const agentAuth = state.me.open ? '' : ` \\\n  --header "Authorization: Bearer ${state.me.user ? '<your account API key>' : p.secret}"`;
  setPage(
    h('div', { class: 'page-head' }, h('a', { href: '/websites', 'data-nav': '', class: 'back' }, '← Websites'), h('h1', {}, p.name),
      h('p', { class: 'muted' }, `${originsText(p.allowedOrigins)}${p.owner ? ` · owner ${p.owner.email}` : ''} · created ${fmtDate(p.createdAt)}${p.access === 'member' ? ' · you are a team member' : ''}`)),
    h('div', { class: 'stats' },
      stat('feedback in total', st.total), stat(`this month${p.effectiveLimit ? ` of ${p.effectiveLimit}` : ''}`, st.thisMonth),
      stat('for the agent', st.todo), stat('to confirm', st.review, st.review > 0), stat('to approve', st.unapproved, st.unapproved > 0),
      stat('last feedback', st.lastAt ? ago(st.lastAt) : 'never')),
    h('p', {}, h('a', { href: `/?website=${p.id}`, 'data-nav': '', class: 'btn' }, 'Open this website\'s feedback →')),
    canEdit && blockedSection(p, reload),
    canEdit && originsSection(p, reload),
    canEdit && section('Settings',
      form(async (f) => {
        const body = { name: f.get('name'), mode: f.get('mode') || null, inviteToken: f.get('invite') || null, screenshots: f.get('screenshots') };
        if (isAdmin()) { body.monthlyLimit = f.get('limit'); body.ownerEmail = f.get('owner'); }
        await api(`/api/projects/${p.id}`, { method: 'PATCH', body });
        reload();
      },
      field('Name', h('input', { name: 'name', value: p.name, required: true })),
      h('div', { class: 'row' },
        field('Mode', h('select', { name: 'mode' }, [['', 'Chosen by the app'], ['team', 'Team: invited people'], ['public', 'Public: anyone; visitors need approval'], ['off', 'Off']]
          .map(([v, t]) => h('option', { value: v, selected: (p.mode || '') === v }, t))), 'Overrides NEXT_PUBLIC_REDLINEZ_MODE in the app.'),
        field('Team invite token', h('input', { name: 'invite', value: p.inviteToken || '', placeholder: 'optional' }), 'People open your site once with ?redlinez=<token>.')),
      h('div', { class: 'row' },
        field('Screenshots', h('select', { name: 'screenshots' }, [['on', 'On: a screenshot with each feedback (default)'], ['off', 'Off: text and element details only']]
          .map(([v, t]) => h('option', { value: v, selected: (p.screenshots || 'on') === v }, t))),
          'The Redline button follows this. When off, the server also refuses to store any image for this website.')),
      isAdmin() && h('div', { class: 'row' },
        field('Monthly limit', h('input', { name: 'limit', type: 'number', min: 0, value: p.monthlyLimit ?? '', placeholder: 'server default' }), 'Feedback per calendar month. Empty = server default.'),
        field('Owner (email)', h('input', { name: 'owner', type: 'email', value: p.owner?.email || '' }), 'Empty = no owner (only admins see it).')),
      h('button', { class: 'btn primary', type: 'submit' }, 'Save'))),
    section('Team',
      h('p', { class: 'muted' }, 'Team members see this website\'s feedback on the dashboard and through their own API key, and can sign in to the Redline button on the site to see all open feedback there. Only the owner and admins change settings.'),
      p.members.length
        ? h('div', { class: 'table-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Member'), h('th', {}, 'Added'), canEdit && h('th', {}, ''))),
          h('tbody', {}, p.members.map((mb) => h('tr', {},
            h('td', {}, h('b', {}, mb.email), mb.name && h('div', { class: 'muted' }, mb.name)),
            h('td', { class: 'muted' }, new Date(mb.addedAt).toLocaleDateString()),
            canEdit && h('td', { class: 'num' }, h('button', { class: 'btn small danger', type: 'button', onclick: async () => {
              if (!confirm(`Remove ${mb.email} from ${p.name}? They lose access right away.`)) return;
              await api(`/api/projects/${p.id}/members/${mb.id}`, { method: 'DELETE' }); reload();
            } }, 'Remove')))))))
        : h('p', { class: 'muted' }, 'No team members yet.'),
      canEdit && form(async (f, el) => {
        await api(`/api/projects/${p.id}/members`, { method: 'POST', body: { email: f.get('email') } });
        el.reset(); reload();
      }, h('div', { class: 'row' }, field('Add a member by email', h('input', { name: 'email', type: 'email', required: true, placeholder: 'teammate@example.com' }),
        'They need an account on this server first (Users page, or sign-up if it is open).')),
      h('button', { class: 'btn', type: 'submit' }, 'Add to team'))),
    section('Install in the app',
      h('p', { class: 'muted' }, '1. Add the package and the component:'),
      codeBlock('npm install redlinez-react-js\nnpx redlinez-react-js init'),
      h('p', { class: 'muted' }, '2. Put these in the app\'s .env.local (or your host\'s environment variables):'),
      codeBlock(envLines(base, p)),
      p.inviteToken && [h('p', { class: 'muted' }, 'Team invite link (the page remembers it):'), codeBlock(`https://${(p.allowedOrigins[0] || 'your-site').replace(/^https?:\/\//, '')}/?redlinez=${p.inviteToken}`)]),
    section('Connect an agent to this website',
      h('p', { class: 'muted' }, 'Run in the repository of this website. ?website= keeps the agent on this website even if your account has others.'),
      codeBlock(`claude mcp add --transport http redlinez-server "${base}/mcp?website=${encodeURIComponent(p.name)}"${agentAuth}`)),
    canEdit && section('Keys',
      h('dl', { class: 'facts' },
        h('dt', {}, 'Project key'), h('dd', {}, h('code', {}, p.key), ' ', copyBtn(p.key)),
        h('dd', { class: 'muted wide' }, 'Public: it goes in the app. It can only send feedback, and only from the domains above.'),
        h('dt', {}, 'Project secret'), h('dd', {}, h('code', { class: 'secret', tabindex: 0, title: 'Click to show' , onclick: (e) => e.target.classList.toggle('shown') }, p.secret), ' ', copyBtn(p.secret)),
        h('dd', { class: 'muted wide' }, 'Private: reads and updates this website\'s feedback (API, MCP). Never put it in the app.')),
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onclick: async () => {
          if (!confirm('Make a new project key? Apps still using the old one stop sending feedback until you update their .env.')) return;
          await api(`/api/projects/${p.id}/rotate`, { method: 'POST', body: { which: 'key' } }); reload();
        } }, 'Make a new project key'),
        h('button', { class: 'btn', type: 'button', onclick: async () => {
          if (!confirm('Make a new project secret? Anything using the old secret stops working.')) return;
          await api(`/api/projects/${p.id}/rotate`, { method: 'POST', body: { which: 'secret' } }); reload();
        } }, 'Make a new project secret'))),
    canEdit && section('Danger zone',
      h('p', { class: 'muted' }, `Deleting removes this website and all ${st.total} pieces of feedback with their screenshots. It cannot be undone.`),
      h('button', { class: 'btn danger', type: 'button', onclick: async () => {
        const typed = prompt(`Type the website name (${p.name}) to delete it:`);
        if (typed !== p.name) return;
        await api(`/api/projects/${p.id}`, { method: 'DELETE' });
        navigate('/websites');
      } }, 'Delete website')));
}

// ---------- page: account ----------
async function pageAccount(flash) {
  const me = state.me;
  const reload = (f) => api('/api/me').then((m) => { state.me = m; renderNav(); pageAccount(f); });
  if (!me.user) {
    setPage(h('div', { class: 'page-head' }, h('h1', {}, 'Account')),
      section(me.open ? 'Open local server' : 'Signed in with a token',
        h('p', {}, me.open ? 'This server runs on your machine without accounts: anyone on it can use the dashboard. Accounts are for a server others can reach (set REDLINEZ_ADMIN_TOKEN).'
          : `You are signed in with ${me.role === 'admin' ? 'the admin token' : 'a project secret'}, not an account. Create accounts on the Users page and sign in with one to get a profile and an API key.`),
        !me.open && h('button', { class: 'btn', type: 'button', onclick: signOut }, 'Sign out')));
    return;
  }
  const { sessions } = await api('/api/me/sessions');
  setPage(
    h('div', { class: 'page-head' }, h('h1', {}, 'Account'), h('p', { class: 'muted' }, `${me.user.email} · ${me.user.role}`)),
    flash,
    section('Profile',
      form(async (f) => { await api('/api/me', { method: 'PATCH', body: { name: f.get('name') } }); reload(notice('ok', 'Saved.')); },
        h('div', { class: 'row' },
          field('Email', h('input', { value: me.user.email, disabled: true })),
          field('Name', h('input', { name: 'name', value: me.user.name || '' })),
          field('Role', h('input', { value: me.user.role === 'admin' ? 'Admin: every website and account' : 'Member: your own websites', disabled: true }))),
        h('button', { class: 'btn primary', type: 'submit' }, 'Save'))),
    section('Password',
      form(async (f, el) => {
        if (f.get('next') !== f.get('again')) throw new Error('The new passwords do not match');
        await api('/api/me/password', { method: 'POST', body: { current: f.get('current'), next: f.get('next') } });
        el.reset();
        reload(notice('ok', 'Password changed. Your other devices were signed out.'));
      },
        h('div', { class: 'row' },
          field('Current password', h('input', { name: 'current', type: 'password', autocomplete: 'current-password', required: true })),
          field('New password', h('input', { name: 'next', type: 'password', autocomplete: 'new-password', minlength: 8, required: true }), 'At least 8 characters.'),
          field('New password again', h('input', { name: 'again', type: 'password', autocomplete: 'new-password', minlength: 8, required: true }))),
        h('button', { class: 'btn primary', type: 'submit' }, 'Change password'))),
    section('API key for your agent',
      h('p', {}, `Current key: ••••${me.user.apiKeyHint || ''}. It lets an agent read and update the feedback of ${me.user.role === 'admin' ? 'every website' : 'your websites'} over MCP.`),
      h('p', { class: 'muted' }, 'Add ?website=<name or domain> to the MCP URL to keep an agent on one website (see each website\'s page).'),
      h('button', { class: 'btn', type: 'button', onclick: async () => {
        if (!confirm('Make a new API key? The current one stops working immediately.')) return;
        const r = await api('/api/me/api-key', { method: 'POST' });
        pageAccount(shownOnce('Your new API key', r.apiKey));
      } }, 'Make a new API key')),
    section('Sign-ins',
      h('p', {}, `You are signed in on ${sessions} device${sessions === 1 ? '' : 's'}.`),
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onclick: async () => { await api('/api/me/sessions', { method: 'DELETE' }); reload(notice('ok', 'Signed out everywhere else.')); } }, 'Sign out everywhere else'),
        h('button', { class: 'btn', type: 'button', onclick: signOut }, 'Sign out'))));
}

// ---------- page: users (admins) ----------
async function pageUsers(flash) {
  if (!isAdmin()) { setPage(notice('warn', 'Only admins can manage accounts.')); return; }
  const { users } = await api('/api/users');
  const reload = (f) => pageUsers(f);
  const self = (u) => state.me.user?.id === u.id;
  const rows = users.map((u) => h('tr', { class: u.disabled ? 'off' : '' },
    h('td', {}, h('b', {}, u.email), u.name && h('div', { class: 'muted' }, u.name)),
    h('td', {}, h('select', { 'aria-label': `Role of ${u.email}`, disabled: self(u), onchange: async (e) => {
      try { await api(`/api/users/${u.id}`, { method: 'PATCH', body: { role: e.target.value } }); reload(notice('ok', `${u.email} is now ${e.target.value}.`)); } catch (err) { alert(err.message); reload(); }
    } }, ['member', 'admin'].map((r) => h('option', { value: r, selected: u.role === r }, r)))),
    h('td', {}, u.websites.length ? u.websites.map((w, i) => [i ? ', ' : '', h('a', { href: `/websites/${w.id}`, 'data-nav': '' }, w.name)]) : h('span', { class: 'muted' }, 'none')),
    h('td', { class: 'num' }, String(u.sessions)),
    h('td', {}, u.disabled ? h('span', { class: 'chip wontfix' }, 'Disabled') : h('span', { class: 'chip done' }, 'Active')),
    h('td', { class: 'muted' }, new Date(u.createdAt).toLocaleDateString()),
    h('td', {}, h('div', { class: 'actions-cell' },
      h('button', { class: 'btn small', type: 'button', onclick: async () => {
        if (!confirm(`Reset the password of ${u.email}? They are signed out everywhere.`)) return;
        const r = await api(`/api/users/${u.id}/reset-password`, { method: 'POST' });
        reload(shownOnce(`New password for ${u.email}`, r.password, 'Give it to them; they can change it on their Account page. It is not shown again.'));
      } }, 'Reset password'),
      h('button', { class: 'btn small', type: 'button', onclick: async () => {
        if (!confirm(`Make a new API key for ${u.email}? Their current key stops working.`)) return;
        const r = await api(`/api/users/${u.id}/api-key`, { method: 'POST' });
        reload(shownOnce(`New API key for ${u.email}`, r.apiKey));
      } }, 'New API key'),
      !self(u) && h('button', { class: 'btn small', type: 'button', onclick: async () => {
        await api(`/api/users/${u.id}`, { method: 'PATCH', body: { disabled: !u.disabled } });
        reload(notice('ok', `${u.email} is ${u.disabled ? 'active again' : 'disabled: they cannot sign in, and their API key stops working'}.`));
      } }, u.disabled ? 'Enable' : 'Disable'),
      !self(u) && h('button', { class: 'btn small danger', type: 'button', onclick: async () => {
        if (!confirm(`Delete the account ${u.email}? Their websites stay (without an owner) for you to reassign or delete.`)) return;
        await api(`/api/users/${u.id}`, { method: 'DELETE' });
        reload(notice('ok', `${u.email} was deleted.`));
      } }, 'Delete')))));
  setPage(
    h('div', { class: 'page-head' }, h('h1', {}, 'Users'), h('p', { class: 'muted' }, 'Members see and manage only their own websites. Admins see every website and manage accounts.')),
    flash,
    section('Add an account',
      form(async (f, el) => {
        const r = await api('/api/users', { method: 'POST', body: { email: f.get('email'), name: f.get('name'), role: f.get('role'), password: f.get('password') || undefined } });
        el.reset();
        reload(notice('ok', h('b', {}, `Account created for ${r.user.email}.`),
          r.password && [h('p', {}, 'Their password (shown once):'), codeBlock(r.password)],
          h('p', {}, 'Their API key for an agent (shown once):'), codeBlock(r.apiKey)));
      },
        h('div', { class: 'row' },
          field('Email', h('input', { name: 'email', type: 'email', required: true })),
          field('Name', h('input', { name: 'name' })),
          field('Role', h('select', { name: 'role' }, h('option', { value: 'member' }, 'member'), h('option', { value: 'admin' }, 'admin'))),
          field('Password', h('input', { name: 'password', type: 'password', autocomplete: 'new-password', minlength: 8, placeholder: 'empty = generate one' }))),
        h('button', { class: 'btn primary', type: 'submit' }, 'Create account'))),
    section(`Accounts (${users.length})`,
      users.length
        ? h('div', { class: 'table-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Account'), h('th', {}, 'Role'), h('th', {}, 'Websites'), h('th', { class: 'num' }, 'Sign-ins'), h('th', {}, 'Status'), h('th', {}, 'Created'), h('th', {}, ''))),
          h('tbody', {}, rows)))
        : h('p', { class: 'muted' }, 'No accounts yet.')));
}

// ---------- navigation ----------
async function signOut() { await api('/api/logout', { method: 'POST' }); location.href = '/'; }

function renderNav() {
  $('nav').hidden = false;
  $('live').hidden = false;
  document.querySelector('[data-page="users"]').hidden = !isAdmin();
  const me = state.me;
  // Signing out makes no sense on an open local server (there is no sign-in).
  $('signout').hidden = Boolean(me.open);
  $('whoami').textContent = me.user ? `${me.user.name || me.user.email}${me.role === 'admin' ? ' · admin' : ''}` : me.open ? 'local' : me.role === 'admin' ? 'admin token' : me.project ? `project: ${me.project.name}` : '';
}

function navigate(path) {
  if (location.pathname + location.search !== path) history.pushState(null, '', path);
  route();
}

async function route() {
  if (location.pathname === '/signup') history.replaceState(null, '', '/websites');
  const p = location.pathname;
  const name = p === '/' ? 'feedback' : p.startsWith('/websites') ? 'websites' : p.slice(1);
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.page === name));
  const feedback = name === 'feedback';
  $('app').hidden = !feedback;
  page().hidden = feedback;
  try {
    if (feedback) {
      state.website = new URLSearchParams(location.search).get('website') || null;
      await loadList();
      if (!state.selected && state.requests[0]) state.selected = state.requests[0].id;
      renderList();
      loadDetail();
      return;
    }
    setPage(h('p', { class: 'muted' }, 'Loading…'));
    const m = /^\/websites\/([\w-]+)$/.exec(p);
    if (m) await pageWebsite(m[1]);
    else if (name === 'websites') await pageWebsites();
    else if (name === 'account') await pageAccount();
    else if (name === 'users') await pageUsers();
    else setPage(notice('warn', 'Page not found.'));
  } catch (e) {
    setPage(notice('warn', e.message));
  }
}

document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[data-nav]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || a.target) return;
  e.preventDefault();
  navigate(a.getAttribute('href'));
});
window.addEventListener('popstate', route);
$('signout').addEventListener('click', signOut);

// ---------- boot ----------
function live() {
  const es = new EventSource('/api/events');
  const el = $('live');
  let timer;
  es.onopen = () => { el.className = 'live on'; el.textContent = 'live'; };
  es.onerror = () => { el.className = 'live off'; el.textContent = 'reconnecting'; };
  es.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if ($('app').hidden) return;
      await loadList();
      if (ev.type === 'created' && !state.selected) select(ev.id);
      else if (ev.id === state.selected) loadDetail();
    }, 150);
  };
}

// ---------- export to PDF ----------
// Everything (or one tab, one website) as one PDF: a summary page, then each request with its marks,
// statuses, agent notes and screenshot. Built in the browser by /export-pdf.js, loaded on first use.
const assetUrl = (name, fallback) => document.querySelector(`meta[name="${name}"]`)?.content || fallback;

async function openExport() {
  const dlg = $('export-dlg');
  let sites = [];
  try { sites = (await api('/api/projects')).projects || []; } catch { /* a project secret cannot list websites */ }
  const server = await api('/api/server').catch(() => ({}));
  const tabSel = h('select', { name: 'scope' }, TABS.map((t) => h('option', { value: t.id, selected: t.id === state.tab ? true : null }, t.id === 'all' ? 'Everything (all tabs)' : t.label)));
  const ids = [...new Set((state.all || []).map((r) => r.projectId))];
  const nameOf = (id) => sites.find((p) => p.id === id)?.name || id;
  const siteSel = h('select', { name: 'website' }, h('option', { value: '' }, 'All websites'), ids.map((id) => h('option', { value: id, selected: state.website === id ? true : null }, nameOf(id))));
  const shots = h('input', { type: 'checkbox', name: 'shots', checked: true });
  const count = h('p', { class: 'muted export-count' });
  const status = h('p', { class: 'export-status', role: 'status' });
  const pick = () => {
    const tab = TABS.find((t) => t.id === tabSel.value);
    return (state.all || []).filter((r) => tab.test(r) && (!siteSel.value || r.projectId === siteSel.value));
  };
  const recount = () => { const n = pick().length; count.textContent = `${n} request${n === 1 ? '' : 's'} will be in the PDF.`; };
  tabSel.addEventListener('change', recount);
  siteSel.addEventListener('change', recount);
  recount();
  const go = h('button', { class: 'btn primary', type: 'submit' }, 'Download PDF');
  dlg.replaceChildren(h('form', { method: 'dialog', class: 'export-form', onsubmit: async (e) => {
    e.preventDefault();
    go.disabled = true;
    status.textContent = 'Preparing…';
    try {
      // The full list (the dashboard keeps the newest 200); approved and waiting items alike.
      const all = (await api(`/api/requests?status=all&limit=1000${siteSel.value ? `&project=${encodeURIComponent(siteSel.value)}` : ''}`)).requests;
      const tab = TABS.find((t) => t.id === tabSel.value);
      const chosen = all.filter(tab.test);
      const { exportPdf } = await import(assetUrl('rlz-export', '/export-pdf.js'));
      const out = await exportPdf(chosen, nameOf, {
        scope: tab.id === 'all' ? 'Everything' : `${tab.label} only`,
        website: siteSel.value ? nameOf(siteSel.value) : ids.length > 1 ? `All (${ids.length})` : ids[0] ? nameOf(ids[0]) : '—',
        screenshots: shots.checked,
        serverName: server.serverName || location.host,
        jspdfSrc: assetUrl('rlz-jspdf', '/vendor/jspdf.js'),
        onProgress: (i, n) => { status.textContent = `Adding ${i} of ${n}…`; },
      });
      status.textContent = `Downloaded ${out.name} (${out.pages} page${out.pages === 1 ? '' : 's'}).`;
      setTimeout(() => dlg.open && dlg.close(), 1200);
    } catch (err) {
      status.textContent = `Could not create the PDF: ${err.message}`;
    } finally {
      go.disabled = false;
    }
  } },
    h('h2', { id: 'export-title' }, 'Export feedback as PDF'),
    h('p', { class: 'muted' }, 'One PDF with a summary and every request: its status, each mark with its comment, the element, what the agent did and reviewer feedback.'),
    field('Which feedback', tabSel),
    ids.length > 1 || state.website ? field('Website', siteSel) : null,
    h('label', { class: 'check' }, shots, ' Include screenshots'),
    count,
    status,
    h('div', { class: 'actions' }, go, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel'))));
  dlg.showModal();
}
$('export')?.addEventListener('click', () => openExport().catch((e) => alert(e.message)));

async function boot() {
  try { state.me = await api('/api/me'); } catch (e) {
    if (e.status !== 401) { document.body.append(h('p', { class: 'empty' }, e.message)); return; }
    $('login').hidden = false;
    const server = await api('/api/server').catch(() => ({}));
    if (server.serverName) { $('server-name').textContent = server.serverName; document.title = server.serverName; }
    if (server.signup === 'open') {
      $('auth-tabs').hidden = false;
      $('login-lead').textContent = 'Collect visual feedback from your websites and let your AI agent fix it. Free to start.';
      if (location.hash === '#signup' || location.pathname === '/signup') setAuthMode(true);
    }
    $('email').focus();
    return;
  }
  renderNav();
  const newKey = sessionStorage.getItem('redlinez_new_key');
  if (newKey) {
    // Just signed up: start on the Websites page with the API key shown once.
    sessionStorage.removeItem('redlinez_new_key');
    history.replaceState(null, '', '/websites');
    $('page').hidden = false;
    await pageWebsites(shownOnce('Welcome! Your API key for your agent', newKey, 'Copy it now: it is not shown again. Next, add your website below.'));
    document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.page === 'websites'));
  } else {
    // Just signed in: with no feedback yet, start where the project keys are.
    if (sessionStorage.getItem('redlinez_after_login') && location.pathname === '/') {
      sessionStorage.removeItem('redlinez_after_login');
      try {
        const { requests } = await api('/api/requests?status=all');
        if (!requests.length) history.replaceState(null, '', '/websites');
      } catch { /* stay on Feedback */ }
    }
    sessionStorage.removeItem('redlinez_after_login');
    await route();
  }
  live();
}

let signingUp = false;
$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const token = $('token').value.trim();
  try {
    sessionStorage.setItem('redlinez_after_login', '1');
    if (token) await api('/api/login', { method: 'POST', body: { token } });
    else if (signingUp) {
      const r = await api('/api/signup', { method: 'POST', body: { email: $('email').value, password: $('password').value, name: $('name').value } });
      sessionStorage.setItem('redlinez_new_key', r.apiKey);
    } else await api('/api/login', { method: 'POST', body: { email: $('email').value, password: $('password').value } });
    location.reload();
  } catch (err) { $('login-error').textContent = err.message; }
});
function setAuthMode(up) {
  signingUp = up;
  $('name').hidden = !up;
  $('password').autocomplete = up ? 'new-password' : 'current-password';
  $('password').placeholder = up ? 'Password (at least 8 characters)' : 'Password';
  $('login-submit').textContent = up ? 'Create account' : 'Sign in';
  $('login-error').textContent = '';
  document.querySelectorAll('#auth-tabs button').forEach((b) => {
    const on = (b.dataset.auth === 'signup') === up;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
}
document.querySelectorAll('#auth-tabs button').forEach((b) => b.addEventListener('click', () => setAuthMode(b.dataset.auth === 'signup')));
$('signup-link').addEventListener('click', () => setAuthMode(!signingUp));
window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || /^(input|textarea|select)$/i.test(e.target.localName) || $('app').hidden) return;
  const t = TABS.find((x) => x.key === e.key);
  if (t) setTab(t.id);
});
$('zoom').addEventListener('click', () => $('zoom').close());
window.addEventListener('hashchange', () => { state.selected = location.hash.slice(1) || null; renderList(); loadDetail(); });
boot();
