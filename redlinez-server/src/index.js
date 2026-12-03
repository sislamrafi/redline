// HTTP layer of the Redlinez server: ingestion API for the SDK, read API + live events for the
// dashboard, image files, and the MCP endpoint for agents.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { loadConfig, assertSafe } from './config.js';
import { Store, HttpError, MODES, MIME_BY_EXT, CLIENT_ID, originAllowed, scanRequest } from './store.js';

// Feedback waiting for approval carries a security scan, so the person approving it sees the flags.
const withScan = (r) => (r && !r.approved ? { ...r, security: scanRequest(r) } : r);
import { verifyUserSignature } from './identity.js';
import { buildMcpServer, VERSION } from './mcp.js';

export { loadConfig, Store, VERSION };

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const STATIC = {
  '/': ['dashboard.html', 'text/html; charset=utf-8'],
  '/dashboard.js': ['dashboard.js', 'text/javascript; charset=utf-8'],
  '/dashboard.css': ['dashboard.css', 'text/css; charset=utf-8'],
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
  '/export-pdf.js': ['export-pdf.js', 'text/javascript; charset=utf-8'],
};
// jsPDF (MIT) for the dashboard's PDF export, served from this server so nothing loads from a CDN.
const requireHere = createRequire(import.meta.url);
const JSPDF = (() => {
  try {
    const file = requireHere.resolve('jspdf/dist/jspdf.umd.min.js');
    const { version } = JSON.parse(fs.readFileSync(path.join(path.dirname(file), '..', 'package.json'), 'utf8'));
    return { file, version };
  } catch { return null; }
})();
const COOKIE = 'redlinez_token';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Redlinez-Key, Idempotency-Key, X-Redlinez-Reporter, X-Redlinez-User, X-Redlinez-Signature',
  'Access-Control-Max-Age': '86400',
};

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function createApp(overrides = {}, env = process.env) {
  const config = loadConfig(env, overrides);
  assertSafe(config);
  const store = new Store(config);
  if (!config.requireKey) store.defaultProject();
  const hits = new Map(); // rate limiter: key → timestamps within the last minute

  const send = (res, status, body, headers = {}) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(data);
  };

  function readBody(req) {
    return new Promise((resolve, reject) => {
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return reject(new HttpError(415, 'Content-Type must be application/json'));
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > config.maxBodyBytes) { reject(new HttpError(413, `Body is larger than ${config.maxBodyBytes} bytes`)); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new HttpError(400, 'Body is not valid JSON')); }
      });
      req.on('error', reject);
    });
  }

  const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => {
    const i = c.indexOf('=');
    return i < 0 ? [c.trim(), ''] : [c.slice(0, i).trim(), decodeURIComponent(c.slice(i + 1).trim())];
  }));

  // Who is calling?
  //   { role: 'admin' }                        every project (the admin token, or an open local server)
  //   { role: 'user', user, projectIds }       the websites this account owns (dashboard session or API key)
  //   { role: 'project', project, projectIds } one website (its secret)
  function authOf(req, url) {
    if (config.open) return { role: 'admin', open: true };
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1];
    const tok = bearer || cookies(req)[COOKIE] || (url.pathname === '/mcp' ? url.searchParams.get('token') : null);
    if (!tok) return null;
    if (safeEqual(tok, config.adminToken)) return { role: 'admin' };
    const session = store.getSessionUser(tok);
    const user = session || store.getUserByApiKey(tok);
    // An admin account sees and manages everything, like the admin token, but still has its own profile.
    if (user?.role === 'admin') return { role: 'admin', user, session: session ? tok : undefined };
    if (user) return { role: 'user', user, session: session ? tok : undefined, projectIds: store.listProjectsFor(user.id).map((p) => p.id) };
    const project = store.getProjectBySecret(tok);
    return project ? { role: 'project', project, projectIds: [project.id] } : null;
  }
  // dashboard.html with ?v=<version> on its files: the version changes whenever a file changes.
  let pageCache = null;
  function versionedPage() {
    const files = ['dashboard.js', 'dashboard.css', 'logo.svg', 'dashboard.html', 'export-pdf.js'];
    const stamp = files.map((f) => { try { return fs.statSync(path.join(PUBLIC_DIR, f)).mtimeMs; } catch { return 0; } }).join('|');
    if (pageCache?.stamp === stamp) return pageCache.html;
    const v = (f) => `${VERSION}.${Math.round(fs.statSync(path.join(PUBLIC_DIR, f)).mtimeMs).toString(36)}`;
    const html = fs.readFileSync(path.join(PUBLIC_DIR, 'dashboard.html'), 'utf8')
      .replaceAll('"/dashboard.js"', `"/dashboard.js?v=${v('dashboard.js')}"`)
      .replaceAll('"/dashboard.css"', `"/dashboard.css?v=${v('dashboard.css')}"`)
      .replaceAll('"/logo.svg"', `"/logo.svg?v=${v('logo.svg')}"`)
      .replaceAll('"/export-pdf.js"', `"/export-pdf.js?v=${v('export-pdf.js')}"`)
      .replaceAll('"/vendor/jspdf.js"', `"/vendor/jspdf.js?v=${JSPDF?.version || 0}"`);
    pageCache = { stamp, html };
    return html;
  }
  const canSee = (auth, r) => Boolean(r) && (auth.role === 'admin' || auth.projectIds.includes(r.projectId));
  const canManage = (auth, p) => Boolean(p) && (auth.role === 'admin' || (auth.role === 'user' && p.ownerId === auth.user.id));
  const newPassword = () => crypto.randomBytes(12).toString('base64url');

  function clientIp(req) {
    const fwd = config.trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
    return (fwd || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  }
  function storedIp(ip, project) {
    if (config.ipMode === 'off' || !ip) return null;
    if (config.ipMode === 'hash') return `h:${crypto.createHmac('sha256', project.secret).update(ip).digest('hex').slice(0, 16)}`;
    return ip;
  }
  function rateLimit(key) {
    if (!config.ratePerMinute) return;
    const t = Date.now();
    const list = (hits.get(key) || []).filter((x) => t - x < 60_000);
    if (list.length >= config.ratePerMinute) throw new HttpError(429, 'Too many requests, try again in a minute');
    list.push(t);
    hits.set(key, list);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((x) => t - x < 60_000)) hits.delete(k);
  }

  function projectFor(req, url, body) {
    const key = req.headers['x-redlinez-key'] || url.searchParams.get('key') || body?.projectKey;
    if (key) {
      const p = store.getProjectByKey(String(key));
      if (!p) throw new HttpError(401, 'Unknown project key');
      return p;
    }
    if (config.requireKey) throw new HttpError(401, 'A project key is required (X-Redlinez-Key)');
    return store.defaultProject();
  }
  function checkOrigin(req, project) {
    const origin = req.headers.origin;
    if (originAllowed(project.allowedOrigins, origin)) return;
    // Remember it, so the owner sees it under "Blocked requests" and can allow it with one click.
    try { store.noteBlockedOrigin(project.id, origin, new URL(req.url, 'http://x').pathname); } catch { /* never let logging fail the request */ }
    throw new HttpError(403, `Origin ${origin || '(none)'} is not allowed for the website "${project.name}". ` +
      `Add it on ${config.baseUrl} → Websites → ${project.name} → Allowed origins.`);
  }
  const publicProject = (p) => ({ id: p.id, name: p.name, key: p.key, mode: p.mode, screenshots: p.screenshots, allowedOrigins: p.allowedOrigins, monthlyLimit: p.monthlyLimit, createdAt: p.createdAt, hasInvite: Boolean(p.inviteToken), ownerId: p.ownerId });

  // ---------- public endpoints (called by the SDK from any page) ----------
  function getConfig(req, res, url) {
    const project = projectFor(req, url);
    checkOrigin(req, project);
    const invite = url.searchParams.get('invite') || '';
    let enabled = project.mode !== 'off';
    if (enabled && project.mode === 'team' && project.inviteToken && !safeEqual(invite, project.inviteToken)) enabled = false;
    send(res, 200, { enabled, mode: project.mode, screenshots: project.screenshots, project: project.name, server: 'redlinez-server', version: VERSION }, CORS);
  }

  async function ingest(req, res, url) {
    const body = await readBody(req);
    const project = projectFor(req, url, body);
    checkOrigin(req, project);
    // A retry of something already stored (the SDK resends until it gets an answer) returns the first result.
    const clientId = String(req.headers['idempotency-key'] || body.clientId || '');
    if (clientId && !CLIENT_ID.test(clientId)) throw new HttpError(400, 'Idempotency-Key must be 8 to 100 letters, digits, - or _');
    const ack = (r, status, extra = {}) => send(res, status, { id: r.id, status: r.status, approved: r.approved, marks: r.marks.length, ...extra }, CORS);
    const earlier = store.findByClientId(project.id, clientId);
    if (earlier) return ack(earlier, 200, { duplicate: true });
    const ip = clientIp(req);
    rateLimit(`${project.id}|${ip}`);
    if (project.mode === 'off') throw new HttpError(403, 'Feedback is switched off for this project');
    const mode = project.mode || (MODES.includes(body.mode) ? body.mode : 'dev');
    if (mode === 'team' && project.inviteToken && !safeEqual(body.invite || '', project.inviteToken)) throw new HttpError(403, 'A valid invite is required to send feedback');

    let notice;
    const limit = project.monthlyLimit ?? config.monthlyLimit;
    if (limit > 0) {
      const used = store.countThisMonth(project.id);
      const grace = Math.max(5, Math.ceil(limit * 0.1));
      if (used >= limit + grace) throw new HttpError(402, `This project reached its monthly limit of ${limit} feedback requests`);
      if (used >= limit) notice = 'monthly_limit_reached';
    }
    // Signed in from the widget: the server, not the page, says who this is. Such a token only exists for people with
    // access to this website (owner, team, admin), so their feedback skips the Approve step even in public mode.
    // Screenshots switched off for this website: whatever an (older) SDK sends, no image is stored.
    if (project.screenshots === 'off') { delete body.images; for (const m of Array.isArray(body.marks) ? body.marks : []) delete m.crop; }
    const signedIn = widgetUser(req, project);
    if (signedIn) body.reporter = { ...(body.reporter || {}), id: `rlz:${signedIn.id}`, name: signedIn.name || signedIn.email, email: signedIn.email, signature: undefined, redlinezUser: true };
    else if (body.reporter && typeof body.reporter === 'object') {
      // Only the server may mark a reporter as a Redlinez account.
      delete body.reporter.redlinezUser;
      if (String(body.reporter.id || '').startsWith('rlz:')) delete body.reporter.id;
    }
    let r;
    try {
      r = store.createRequest(project, body, { ip: storedIp(ip, project), userAgent: req.headers['user-agent'], mode, trusted: Boolean(signedIn), clientId: clientId || undefined, reporterToken: reporterTokenOf(req, body) });
    } catch (e) {
      // Two copies of the same submission arrived at once: the other one won.
      const won = /UNIQUE/i.test(e.message) && store.findByClientId(project.id, clientId);
      if (won) return ack(won, 200, { duplicate: true });
      throw e;
    }
    ack(r, 201, { notice });
  }

  // ---------- signing in from the widget ----------
  // The widget runs on the app's own domain, the server may be on another. Cookies would be third-party
  // (blocked by browsers, and they would need credentialed CORS), so a sign-in returns a token that the
  // widget keeps in the page's storage and sends as "Authorization: Bearer". The token is valid for one
  // website only, and only while the account still has access to it.
  function widgetUser(req, project) {
    const bearer = /^Bearer\s+(rlz_wt_\S+)$/i.exec(req.headers.authorization || '')?.[1];
    return bearer ? store.getWidgetUser(bearer, project.id) : null;
  }
  const publicUser = (u, access) => ({ id: u.id, name: u.name || u.email.split('@')[0], email: u.email, access });
  async function widgetAuth(req, res, url) {
    const project = projectFor(req, url);
    checkOrigin(req, project);
    const p = url.pathname;
    if (p === '/api/widget/login' && req.method === 'POST') {
      rateLimit(`widget-login|${clientIp(req)}`);
      const body = await readBody(req);
      const user = store.checkPassword(body.email, body.password);
      if (!user) throw new HttpError(401, 'Wrong email or password');
      const access = store.accessTo(user, project.id);
      if (!access) throw new HttpError(403, `${user.email} is not on the team of ${project.name}. Ask its owner to add you on the Redlinez dashboard.`);
      return send(res, 200, { token: store.createWidgetSession(user.id, project.id), user: publicUser(user, access), website: project.name }, CORS);
    }
    if (p === '/api/widget/me' && req.method === 'GET') {
      const user = widgetUser(req, project);
      if (!user) throw new HttpError(401, 'Not signed in');
      return send(res, 200, { user: publicUser(user, store.accessTo(user, project.id)), website: project.name }, CORS);
    }
    if (p === '/api/widget/logout' && req.method === 'POST') {
      const bearer = /^Bearer\s+(rlz_wt_\S+)$/i.exec(req.headers.authorization || '')?.[1];
      store.deleteSession(bearer);
      return send(res, 200, { ok: true }, CORS);
    }
    throw new HttpError(404, 'Not found');
  }

  // ---------- open feedback on one page (shown on the page while marking) ----------
  // Marks sent before page-space shapes were stored: rebuild the drawing from its screenshot points.
  // The mark's bounds are known in both spaces (screenshot pixels and page CSS pixels), which gives the scale and offset.
  function shapeFromScreenshot(m) {
    const pr = m.target?.pageRect, ir = m.rect;
    if (m.type === 'box' && pr) return { rect: pr };
    if (!pr || !ir || !(ir.w > 0) || !m.points?.length) return undefined;
    const k = pr.w / ir.w;
    const ox = pr.x - ir.x * k, oy = pr.y - ir.y * k;
    // The element it was drawn on, as it was then: lets the widget move the drawing with that element.
    const c = m.target?.context;
    const anchor = c?.pagePoint && c?.size?.w > 0 ? { x: c.pagePoint.x, y: c.pagePoint.y, w: c.size.w, h: c.size.h } : undefined;
    return { points: m.points.map((p) => ({ x: Math.round(p.x * k + ox), y: Math.round(p.y * k + oy) })), anchor };
  }
  // Signed-in team members see everything still open on the page; anyone else sees only what their own browser sent.
  const pathOf = (u) => { try { return new URL(u).pathname.replace(/\/+$/, '') || '/'; } catch { return null; } };
  async function pageMarks(req, res, url) {
    const project = projectFor(req, url);
    checkOrigin(req, project);
    rateLimit(`marks|${project.id}|${clientIp(req)}`);
    const path = (url.searchParams.get('path') || '/').replace(/\/+$/, '') || '/';
    const user = widgetUser(req, project);
    const team = Boolean(user);
    let rs;
    if (team) rs = store.listRequests({ projectId: project.id, status: 'all', approved: true, limit: 500 });
    else {
      const reporterToken = reporterTokenOf(req);
      if (!reporterToken) return send(res, 200, { team: false, marks: [] }, CORS);
      rs = store.listForReporter(project.id, { reporterToken, limit: 200 });
    }
    const ACTIVE_MARKS = ['open', 'in_progress', 'partial', 'review'];
    const marks = [];
    for (const r of rs) {
      if (pathOf(r.page?.url) !== path) continue;
      for (const m of r.marks) {
        if (!ACTIVE_MARKS.includes(m.status)) continue;
        marks.push({
          requestId: r.id, n: m.n, type: m.type, status: m.status, comment: m.comment, label: m.label, agentNote: m.agentNote,
          selector: m.target?.selector, pageRect: m.target?.pageRect, component: m.target?.component, a11y: m.target?.context?.a11y,
          shape: m.pageShape || shapeFromScreenshot(m),
          viewport: r.page?.viewport, createdAt: r.createdAt, title: r.title,
          by: team ? (r.reporter?.name || (r.reporter?.id ? 'signed-in user' : 'anonymous')) : 'you',
        });
      }
    }
    return send(res, 200, { team, path, marks }, CORS);
  }

  // ---------- the reporter's own history (called by the SDK from the page) ----------
  // A browser proves which submissions are its own with the random reporter token it sent them with.
  // A signed-in person whose id is signed by the app's backend also sees theirs from other devices.
  function reporterTokenOf(req, body) {
    const t = String(req.headers['x-redlinez-reporter'] || body?.reporter?.token || '');
    return /^[\w-]{16,100}$/.test(t) ? t : undefined;
  }
  function reporterOf(req, project) {
    const reporterToken = reporterTokenOf(req);
    const signedIn = widgetUser(req, project);
    const uid = String(req.headers['x-redlinez-user'] || '');
    const userId = signedIn ? `rlz:${signedIn.id}` : uid && verifyUserSignature(project.secret, uid, req.headers['x-redlinez-signature']) ? uid : undefined;
    if (!reporterToken && !userId) throw new HttpError(401, 'X-Redlinez-Reporter is required');
    return { reporterToken, userId };
  }
  // What a reporter may see of their own submission: no IP, no other people's data, no internal paths.
  const forReporter = (r) => ({
    id: r.id, createdAt: r.createdAt, updatedAt: r.updatedAt, status: r.status, approved: r.approved, title: r.title, note: r.note,
    page: { url: r.page?.url, title: r.page?.title }, hasImage: Boolean(r.image?.annotated || r.image?.screenshot), agentSeenAt: r.agentSeenAt,
    resolutionNote: r.resolutionNote,
    marks: r.marks.map((m) => ({ n: m.n, type: m.type, status: m.status, comment: m.comment, label: m.label, agentNote: m.agentNote, userFeedback: m.userFeedback,
      target: { component: m.target?.component, tag: m.target?.tag, text: m.target?.text } })),
    history: (r.history || []).map((h) => ({ at: h.at, by: h.by, event: h.event, status: h.status, note: h.by === 'agent' ? h.note : undefined })),
  });
  async function myRequests(req, res, url) {
    const project = projectFor(req, url);
    checkOrigin(req, project);
    rateLimit(`history|${project.id}|${clientIp(req)}`);
    const who = reporterOf(req, project);
    const p = url.pathname;
    if (p === '/api/my-requests' && req.method === 'GET') {
      return send(res, 200, { requests: store.listForReporter(project.id, who).map(forReporter) }, CORS);
    }
    const m = /^\/api\/my-requests\/([\w-]+)(\/annotated)?$/.exec(p);
    const r = m && store.ownsRequest(m[1], project.id, who);
    if (!r) throw new HttpError(404, 'Not found');
    if (m[2] && req.method === 'GET') {
      const abs = store.imagePath(r.image?.annotated) || store.imagePath(r.image?.screenshot);
      if (!abs) throw new HttpError(404, 'No screenshot');
      res.writeHead(200, { ...CORS, 'Content-Type': MIME_BY_EXT[path.extname(abs).slice(1)] || 'image/png', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
      return fs.createReadStream(abs).pipe(res);
    }
    if (!m[2] && req.method === 'PATCH') {
      // The reporter can confirm a fix or reopen it with a note; nothing else.
      const body = await readBody(req);
      const marks = (Array.isArray(body.marks) ? body.marks : []).slice(0, 50).map((x) => ({
        n: Number(x?.n), status: x?.status, feedback: typeof x?.feedback === 'string' ? x.feedback.slice(0, 2000) : undefined,
      }));
      for (const x of marks) {
        const mark = r.marks.find((y) => y.n === x.n);
        if (!mark) throw new HttpError(400, `No mark #${x.n}`);
        if (x.status === 'done' && !['review', 'partial'].includes(mark.status)) throw new HttpError(400, `Mark #${x.n} is not waiting for confirmation`);
        if (x.status !== 'done' && x.status !== 'open') throw new HttpError(400, 'Only "done" (confirm) and "open" (reopen) are allowed');
      }
      if (!marks.length) throw new HttpError(400, 'Nothing to change');
      const out = store.updateStatus(r.id, { marks, by: 'reporter' });
      return send(res, 200, { request: forReporter(out) }, CORS);
    }
    throw new HttpError(405, 'Method not allowed');
  }

  // ---------- dashboard / read API ----------
  async function api(req, res, url, auth) {
    const p = url.pathname;
    const m = req.method;
    if (p === '/api/me' && m === 'GET') {
      return send(res, 200, {
        role: auth.role, open: Boolean(auth.open), version: VERSION, baseUrl: config.baseUrl, requireKey: config.requireKey,
        project: auth.project ? publicProject(auth.project) : null, user: auth.user || null,
      });
    }
    if (p.startsWith('/api/me/') || (p === '/api/me' && m === 'PATCH')) {
      if (!auth.user) throw new HttpError(403, 'Sign in with an account for this');
      const me = auth.user;
      if (p === '/api/me' && m === 'PATCH') return send(res, 200, { user: store.updateUser(me.id, { name: (await readBody(req)).name }) });
      if (p === '/api/me/api-key' && m === 'POST') return send(res, 200, { apiKey: store.rotateApiKey(me.id), note: 'Shown once. The previous key stops working now.' });
      if (p === '/api/me/password' && m === 'POST') {
        const body = await readBody(req);
        if (!store.checkPassword(me.email, body.current)) throw new HttpError(400, 'The current password is wrong');
        store.setPassword(me.id, body.next);
        store.deleteSessionsOf(me.id, { except: auth.session }); // other devices must sign in again
        return send(res, 200, { ok: true });
      }
      if (p === '/api/me/sessions' && m === 'GET') return send(res, 200, { sessions: store.countSessions(me.id) });
      if (p === '/api/me/sessions' && m === 'DELETE') { store.deleteSessionsOf(me.id, { except: auth.session }); return send(res, 200, { ok: true }); }
    }

    // ---------- accounts (admins only) ----------
    if (p.startsWith('/api/users')) {
      if (auth.role !== 'admin') throw new HttpError(403, 'Only an admin can manage accounts');
      const withInfo = (u) => ({ ...u, websites: store.listProjects({ ownerId: u.id }).map((x) => ({ id: x.id, name: x.name })), sessions: store.countSessions(u.id) });
      if (p === '/api/users' && m === 'GET') return send(res, 200, { users: store.listUsers().map(withInfo) });
      if (p === '/api/users' && m === 'POST') {
        const body = await readBody(req);
        const password = body.password || newPassword();
        const { user, apiKey } = store.createUser({ email: body.email, name: body.name, password, role: body.role || 'member' });
        return send(res, 201, { user: withInfo(user), apiKey, password: body.password ? undefined : password });
      }
      const um = /^\/api\/users\/([\w-]+)(?:\/(reset-password|api-key))?$/.exec(p);
      const target = um && store.getUser(um[1]);
      if (!target) throw new HttpError(404, 'No such account');
      const self = auth.user?.id === target.id;
      if (!um[2] && m === 'PATCH') {
        const body = await readBody(req);
        const patch = Object.fromEntries(['name', 'role', 'disabled'].filter((k) => k in body).map((k) => [k, body[k]]));
        if (self && ((patch.role && patch.role !== 'admin') || patch.disabled)) throw new HttpError(400, 'You cannot remove your own admin role or disable yourself');
        return send(res, 200, { user: withInfo(store.updateUser(target.id, patch)) });
      }
      if (um[2] === 'reset-password' && m === 'POST') {
        const password = newPassword();
        store.setPassword(target.id, password);
        store.deleteSessionsOf(target.id);
        return send(res, 200, { password, note: 'Shown once. Their other sign-ins were ended.' });
      }
      if (um[2] === 'api-key' && m === 'POST') return send(res, 200, { apiKey: store.rotateApiKey(target.id), note: 'Shown once. The previous key stops working now.' });
      if (!um[2] && m === 'DELETE') {
        if (self) throw new HttpError(400, 'You cannot delete your own account here');
        store.deleteUser(target.id);
        return send(res, 200, { deleted: target.id });
      }
      throw new HttpError(405, 'Method not allowed');
    }
    if (p === '/api/requests' && m === 'GET') {
      const approved = url.searchParams.get('approved');
      const rs = store.listRequests({
        projectIds: auth.role === 'admin' ? undefined : auth.projectIds,
        projectId: url.searchParams.get('project') || undefined,
        status: url.searchParams.get('status') || 'all',
        approved: approved === null ? undefined : approved === '1' || approved === 'true',
        limit: Number(url.searchParams.get('limit')) || 200,
      });
      return send(res, 200, { requests: rs.map(withScan) });
    }
    const one = /^\/api\/requests\/([\w-]+)$/.exec(p);
    if (one) {
      const r = store.getRequest(one[1]);
      if (!canSee(auth, r)) throw new HttpError(404, `No edit request with id ${one[1]}`);
      if (m === 'GET') return send(res, 200, { request: withScan(r) });
      if (m === 'DELETE') { store.deleteRequest(r.id); return send(res, 200, { deleted: r.id }); }
      if (m === 'PATCH') {
        const body = await readBody(req);
        let out = r;
        if (typeof body.approved === 'boolean') out = store.setApproved(r.id, body.approved);
        if (body.status || body.marks?.length || body.note) {
          out = store.updateStatus(r.id, { status: body.status, note: body.note, marks: Array.isArray(body.marks) ? body.marks : [], by: 'user' });
        }
        return send(res, 200, { request: withScan(out) });
      }
    }
    if (p === '/api/events' && m === 'GET') return events(req, res, auth);

    if (p.startsWith('/api/projects')) {
      if (auth.role === 'project') throw new HttpError(403, 'A project secret cannot manage websites; sign in to your account');
      const full = (pr) => ({
        ...publicProject(pr), secret: pr.secret, inviteToken: pr.inviteToken, stats: store.projectStats(pr.id), blockedCount: store.listBlockedOrigins(pr.id).length,
        owner: pr.ownerId ? (({ id, email, name }) => ({ id, email, name }))(store.getUser(pr.ownerId) || {}) : null,
        effectiveLimit: pr.monthlyLimit ?? config.monthlyLimit,
      });
      const pick = (b) => Object.fromEntries(['name', 'mode', 'domains', 'inviteToken', 'monthlyLimit', 'screenshots'].filter((k) => k in (b || {})).map((k) => [k, b[k]]));
      if (p === '/api/projects' && m === 'GET') {
        const list = auth.role === 'user' ? store.listProjectsFor(auth.user.id) : store.listProjects().map((x) => ({ ...x, access: 'admin' }));
        return send(res, 200, { projects: list.map((x) => ({ ...full(x), access: x.access, ...(x.access === 'member' ? { secret: undefined, inviteToken: undefined } : {}) })) });
      }
      if (p === '/api/projects' && m === 'POST') {
        const body = await readBody(req);
        // Limits are the server owner's business: an account cannot raise its own.
        const fields = pick(body);
        if (auth.role === 'user') delete fields.monthlyLimit;
        if (auth.role === 'user' && config.maxWebsitesPerUser > 0 && store.listProjects({ ownerId: auth.user.id }).length >= config.maxWebsitesPerUser) {
          throw new HttpError(403, `This server allows ${config.maxWebsitesPerUser} website${config.maxWebsitesPerUser === 1 ? '' : 's'} per account. Delete one or ask the server owner.`);
        }
        let ownerId = auth.role === 'user' ? auth.user.id : auth.user?.id || null;
        if (auth.role === 'admin' && body.ownerEmail) {
          const owner = store.getUserByEmail(body.ownerEmail);
          if (!owner) throw new HttpError(400, `No account ${body.ownerEmail}`);
          ownerId = owner.id;
        }
        return send(res, 201, { project: full(store.createProject({ ...fields, ownerId })) });
      }
      const pid = /^\/api\/projects\/([\w-]+)(\/rotate|\/blocked|\/members(?:\/([\w-]+))?)?$/.exec(p);
      const pr = pid && store.getProject(pid[1]);
      const access = pr && (auth.role === 'admin' ? 'admin' : auth.projectIds.includes(pr.id) ? store.accessTo(auth.user, pr.id) : null);
      if (pid && !access) throw new HttpError(404, 'No such website');
      // Team members can look; owners and admins can change things.
      if (pid && !pid[2] && m === 'GET') {
        const out = { ...full(pr), access, members: store.listMembers(pr.id).map(({ id, email, name, addedAt }) => ({ id, email, name, addedAt })) };
        if (access === 'member') { delete out.secret; delete out.inviteToken; } else out.blocked = store.listBlockedOrigins(pr.id);
        return send(res, 200, { project: out });
      }
      if (pid && !canManage(auth, pr)) throw new HttpError(403, 'Only the owner of this website or an admin can change it');
      if (pid && pid[2]?.startsWith('/members')) {
        if (m === 'POST' && !pid[3]) {
          const u = store.addMember(pr.id, (await readBody(req)).email);
          return send(res, 201, { member: { id: u.id, email: u.email, name: u.name } });
        }
        if (m === 'DELETE' && pid[3]) { store.removeMember(pr.id, pid[3]); return send(res, 200, { removed: pid[3] }); }
        throw new HttpError(405, 'Method not allowed');
      }
      // Blocked requests: allow an origin (it joins the allowed origins) or dismiss it from the list.
      if (pid && pid[2] === '/blocked') {
        const { origin } = await readBody(req);
        const entry = store.listBlockedOrigins(pr.id).find((b) => b.origin === String(origin || '').toLowerCase());
        if (!entry) throw new HttpError(404, 'That origin is not in the blocked list');
        if (m === 'POST') {
          const list = pr.allowedOrigins === '*' ? [] : pr.allowedOrigins;
          const updated = store.updateProject(pr.id, { allowedOrigins: [...list, entry.origin] });
          store.dismissBlockedOrigin(pr.id, entry.origin);
          return send(res, 200, { project: full(updated), allowed: entry.origin });
        }
        if (m === 'DELETE') { store.dismissBlockedOrigin(pr.id, entry.origin); return send(res, 200, { dismissed: entry.origin }); }
        throw new HttpError(405, 'Method not allowed');
      }
      if (pid && pid[2] === '/rotate' && m === 'POST') return send(res, 200, { project: full(store.rotateProjectCredential(pr.id, (await readBody(req)).which)) });
      if (pid && !pid[2] && m === 'PATCH') {
        const body = await readBody(req);
        const fields = pick(body);
        if (auth.role === 'user') delete fields.monthlyLimit;
        if (auth.role === 'admin' && 'ownerEmail' in body) {
          const owner = body.ownerEmail ? store.getUserByEmail(body.ownerEmail) : null;
          if (body.ownerEmail && !owner) throw new HttpError(400, `No account ${body.ownerEmail}`);
          store.setProjectOwner(pr.id, owner?.id);
        }
        return send(res, 200, { project: full(store.updateProject(pr.id, fields)) });
      }
      if (pid && m === 'DELETE') { store.deleteProject(pr.id); return send(res, 200, { deleted: pr.id }); }
    }
    throw new HttpError(404, 'Not found');
  }

  function events(req, res, auth) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    const onChange = (e) => {
      if (auth.role !== 'admin' && !auth.projectIds.includes(e.projectId)) return;
      res.write(`data: ${JSON.stringify(e)}\n\n`);
    };
    const beat = setInterval(() => res.write(': ping\n\n'), 25_000);
    store.events.on('change', onChange);
    req.on('close', () => { clearInterval(beat); store.events.off('change', onChange); });
  }

  function file(req, res, url, auth) {
    const m = /^\/files\/([\w-]+)\/((?:crops\/)?[\w-]+\.(png|jpg|webp))$/.exec(url.pathname);
    const r = m && store.getRequest(m[1]);
    const abs = canSee(auth, r) ? store.imagePath(`images/${m[1]}/${m[2]}`) : null;
    if (!abs) throw new HttpError(404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME_BY_EXT[m[3]], 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(abs).pipe(res);
  }

  async function mcp(req, res, auth, url) {
    if (req.method !== 'POST') {
      return send(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: this MCP endpoint is stateless, use POST' }, id: null }, { Allow: 'POST' });
    }
    const body = await readBody(req);
    const server = buildMcpServer({ store, auth, baseUrl: config.baseUrl, website: url.searchParams.get('website') || undefined });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    // In open (no token) mode only local pages may talk to us: blocks DNS-rebinding from other sites.
    if (config.open && config.isLoopback && !config.insecure) {
      const host = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
      if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new HttpError(403, 'Bad Host header');
    }
    const isPublic = p === '/api/config' || (p === '/api/requests' && (req.method === 'POST' || req.method === 'OPTIONS')) || p.startsWith('/api/my-requests') || p.startsWith('/api/widget/') || p === '/api/page-marks';
    if (req.method === 'OPTIONS') {
      if (isPublic) { res.writeHead(204, CORS); return res.end(); }
      throw new HttpError(403, 'Cross-origin requests are not allowed here');
    }
    if (p === '/health') return send(res, 200, { ok: true, name: 'redlinez-server', version: VERSION });
    if (p === '/api/config' && req.method === 'GET') return getConfig(req, res, url);
    if (p === '/api/requests' && req.method === 'POST') return ingest(req, res, url);
    if (p.startsWith('/api/my-requests')) return myRequests(req, res, url);
    if (p.startsWith('/api/widget/')) return widgetAuth(req, res, url);
    if (p === '/api/page-marks' && req.method === 'GET') return pageMarks(req, res, url);

    const page = /^\/(websites(\/[\w-]+)?|account|users|signup)\/?$/.test(p) ? '/' : p;
    if (STATIC[page] && req.method === 'GET') {
      const [name, type] = STATIC[page];
      const headers = {
        'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
      };
      if (name === 'dashboard.html') {
        // The page is never cached and names its files with a version, so an update is picked up at once
        // even where a proxy (Cloudflare's browser cache TTL) makes browsers keep old copies of the files.
        res.writeHead(200, { ...headers, 'Cache-Control': 'no-store' });
        return res.end(versionedPage());
      }
      // A versioned file never changes: cache it for long. Without a version, always check for a new one.
      res.writeHead(200, { ...headers, 'Cache-Control': url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache' });
      return fs.createReadStream(path.join(PUBLIC_DIR, name)).pipe(res);
    }
    if (p === '/vendor/jspdf.js' && req.method === 'GET') {
      if (!JSPDF) throw new HttpError(404, 'The PDF library is not installed (npm install jspdf)');
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8', 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      return fs.createReadStream(JSPDF.file).pipe(res);
    }
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    const setCookie = (v, age) => ({ 'Set-Cookie': `${COOKIE}=${encodeURIComponent(v)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure}` });
    if (p === '/api/login' && req.method === 'POST') {
      rateLimit(`login|${clientIp(req)}`);
      const body = await readBody(req);
      if (body.email !== undefined) {
        const user = store.checkPassword(body.email, body.password);
        if (!user) throw new HttpError(401, 'Wrong email or password');
        return send(res, 200, { ok: true, user }, setCookie(store.createSession(user.id), 2592000));
      }
      const tok = body.token;
      const ok = config.open || (tok && (safeEqual(tok, config.adminToken) || store.getProjectBySecret(String(tok)) || store.getUserByApiKey(String(tok))));
      if (!ok) throw new HttpError(401, 'Wrong token');
      return send(res, 200, { ok: true }, setCookie(tok || '', 2592000));
    }
    if (p === '/api/signup' && req.method === 'POST') {
      if (config.signup !== 'open') throw new HttpError(403, 'Sign-up is closed on this server. Ask its owner for an account.');
      rateLimit(`signup|${clientIp(req)}`);
      const body = await readBody(req);
      const { user, apiKey } = store.createUser({ email: body.email, name: body.name, password: body.password });
      return send(res, 201, { ok: true, user, apiKey }, setCookie(store.createSession(user.id), 2592000));
    }
    if (p === '/api/logout' && req.method === 'POST') {
      store.deleteSession(cookies(req)[COOKIE]);
      return send(res, 200, { ok: true }, setCookie('', 0));
    }
    if (p === '/api/server' && req.method === 'GET') {
      return send(res, 200, { name: 'redlinez-server', version: VERSION, signup: config.signup, open: config.open, serverName: config.serverName });
    }

    const auth = authOf(req, url);
    if (!auth) throw new HttpError(401, 'A token is required', { headers: { 'WWW-Authenticate': 'Bearer realm="redlinez"' } });
    if (p === '/mcp') return mcp(req, res, auth, url);
    if (p.startsWith('/files/') && req.method === 'GET') return file(req, res, url, auth);
    if (p.startsWith('/api/')) return api(req, res, url, auth);
    throw new HttpError(404, 'Not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error('[redlinez-server]', e);
      if (res.headersSent) return res.end();
      const cors = /^\/api\/(config|my-requests|widget\/|page-marks)/.test(req.url) || (req.url.startsWith('/api/requests') && req.method === 'POST') ? CORS : {};
      send(res, status, { error: status === 500 ? 'Internal error' : e.message }, { ...cors, ...(e.extra?.headers || {}) });
    });
  });

  // Screenshot retention: once at start, then daily.
  let pruneTimer = null;
  if (config.imageRetentionDays > 0) {
    const prune = () => { try { const n = store.pruneImages(config.imageRetentionDays); if (n) console.log(`[redlinez-server] removed screenshots of ${n} old request(s)`); } catch (e) { console.error('[redlinez-server] pruning failed', e); } };
    setTimeout(prune, 5000).unref();
    pruneTimer = setInterval(prune, 864e5);
    pruneTimer.unref();
  }

  return {
    config, store, server,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, config.host, () => { config.port = server.address().port; resolve(server); });
    }),
    close: () => new Promise((resolve) => { clearInterval(pruneTimer); server.closeAllConnections?.(); server.close(() => { store.close(); resolve(); }); }),
  };
}
