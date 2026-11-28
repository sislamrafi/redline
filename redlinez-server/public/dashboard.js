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
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
  return data;
}

const state = { me: null, requests: [], selected: location.hash.slice(1) || null, filter: 'active' };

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
  const f = state.filter;
  const q = f === 'pending' ? 'approved=0' : f === 'all' ? '' : `status=${f}&approved=1`;
  state.requests = (await api(`/api/requests?${q}`)).requests;
  renderList();
}

function renderList() {
  const list = $('list');
  list.replaceChildren();
  if (!state.requests.length) {
    list.append(h('p', { class: 'empty' }, state.filter === 'active' ? 'No feedback needs work. New marks appear here as soon as someone sends them.' : 'Nothing here.'));
    return;
  }
  for (const r of state.requests) {
    list.append(h('button', { class: `card${r.id === state.selected ? ' sel' : ''}`, type: 'button', onclick: () => select(r.id) },
      h('div', { class: 'card-title' }, r.title || '(no title)'),
      h('div', { class: 'card-meta' },
        r.approved ? chip(r.status) : h('span', { class: 'chip pending' }, 'Needs approval'),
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
      h('p', {}, 'This came in through public mode. Agents cannot see it until you approve it. Read it first: the text was written by an unknown visitor.'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => patch(r, { approved: true }) }, 'Approve for agents'),
      h('button', { class: 'btn danger', type: 'button', onclick: () => remove(r) }, 'Delete')));
  }

  const shot = fileUrl(r, r.image?.annotated || r.image?.screenshot);
  if (shot) out.push(h('img', { class: 'shot', src: shot, alt: 'Annotated screenshot of the page', onclick: () => zoom(shot) }));
  else out.push(h('p', { class: 'meta' }, 'No screenshot was captured for this request.'));
  if (r.note) out.push(h('div', { class: 'note' }, r.note));

  out.push(h('h2', {}, `Marks (${r.marks.length})`));
  for (const m of r.marks) out.push(renderMark(r, m));

  out.push(h('div', { class: 'actions' },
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

// ---------- setup ----------
async function openSetup() {
  const me = state.me;
  const dlg = $('setup');
  const base = me.baseUrl || location.origin;
  const projects = me.role === 'admin' ? (await api('/api/projects')).projects : [me.project];
  const first = projects[0];
  const keyLine = (p) => (p && (me.requireKey || p.id !== 'local') ? `\nNEXT_PUBLIC_REDLINEZ_PROJECT_KEY=${p.key}` : '');
  const auth = me.open ? '' : ' --header "Authorization: Bearer <admin token or project secret>"';
  const body = h('div', { class: 'setup-in' },
    h('div', { class: 'setup-head' }, h('h1', {}, 'Setup'), h('button', { class: 'btn small', type: 'button', onclick: () => dlg.close() }, 'Close')),
    h('h2', {}, '1. Add Redlinez to your app'),
    h('pre', {}, 'npm install redlinez-react-js'),
    h('pre', {}, "// Next.js: app/layout.tsx · React: your root component\nimport { Redlinez } from 'redlinez-react-js';\n\n<Redlinez />"),
    h('h2', {}, '2. Point it at this server (.env.local)'),
    h('pre', {}, `NEXT_PUBLIC_REDLINEZ_SERVER_URL=${base}${keyLine(first)}`),
    h('h2', {}, '3. Connect your agent'),
    h('pre', {}, `claude mcp add --transport http redlinez-server ${base}/mcp${auth}`),
    h('h2', {}, me.role === 'admin' ? 'Projects' : 'Project'),
    projects.filter(Boolean).map((p) => h('div', { class: 'project' },
      h('b', {}, p.name), ` · mode: ${p.mode || 'chosen by the app'} · limit: ${p.monthlyLimit ?? 'server default'}`,
      h('dl', { class: 'facts' },
        h('dt', {}, 'Project key'), h('dd', { class: 'mono' }, p.key),
        p.secret && [h('dt', {}, 'Secret'), h('dd', { class: 'mono' }, p.secret)],
        p.inviteToken && [h('dt', {}, 'Invite link'), h('dd', { class: 'mono' }, `https://your-app.example/?redlinez=${p.inviteToken}`)]))),
    me.role === 'admin' && h('form', { class: 'row', onsubmit: async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      try {
        await api('/api/projects', { method: 'POST', body: { name: f.get('name'), mode: f.get('mode') || null } });
        openSetup();
      } catch (err) { alert(err.message); }
    } },
      h('input', { name: 'name', placeholder: 'New project name', required: true, 'aria-label': 'New project name' }),
      h('select', { name: 'mode', 'aria-label': 'Mode' },
        h('option', { value: '' }, 'Mode: chosen by the app'), h('option', { value: 'team' }, 'team'), h('option', { value: 'public' }, 'public (needs approval)'), h('option', { value: 'off' }, 'off')),
      h('button', { class: 'btn', type: 'submit' }, 'Create project')),
    !me.open && h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: async () => { await api('/api/logout', { method: 'POST' }); location.reload(); } }, 'Sign out')));
  dlg.replaceChildren(body);
  if (!dlg.open) dlg.showModal();
}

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
      await loadList();
      if (ev.type === 'created' && !state.selected) select(ev.id);
      else if (ev.id === state.selected) loadDetail();
    }, 150);
  };
}

async function boot() {
  try { state.me = await api('/api/me'); } catch (e) {
    if (e.status !== 401) { document.body.append(h('p', { class: 'empty' }, e.message)); return; }
    $('login').hidden = false;
    $('token').focus();
    return;
  }
  $('app').hidden = false;
  await loadList();
  if (!state.selected && state.requests[0]) state.selected = state.requests[0].id;
  renderList();
  loadDetail();
  live();
}

$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('/api/login', { method: 'POST', body: { token: $('token').value } }); location.reload(); } catch (err) { $('login-error').textContent = err.message; }
});
$('filter').addEventListener('change', (e) => { state.filter = e.target.value; loadList(); });
$('setup-btn').addEventListener('click', () => (state.me ? openSetup().catch((e) => alert(e.message)) : $('token').focus()));
$('zoom').addEventListener('click', () => $('zoom').close());
window.addEventListener('hashchange', () => { state.selected = location.hash.slice(1) || null; renderList(); loadDetail(); });
boot();
