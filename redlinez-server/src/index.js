// HTTP layer of the Redlinez server: ingestion API for the SDK, read API + live events for the
// dashboard, image files, and the MCP endpoint for agents.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { loadConfig, assertSafe } from './config.js';
import { Store, HttpError, MODES, MIME_BY_EXT, CLIENT_ID } from './store.js';
import { buildMcpServer, VERSION } from './mcp.js';

export { loadConfig, Store, VERSION };

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const STATIC = {
  '/': ['dashboard.html', 'text/html; charset=utf-8'],
  '/dashboard.js': ['dashboard.js', 'text/javascript; charset=utf-8'],
  '/dashboard.css': ['dashboard.css', 'text/css; charset=utf-8'],
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
};
const COOKIE = 'redlinez_token';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Redlinez-Key, Idempotency-Key',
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

  // Who is calling? { role: 'admin' } sees every project, { role: 'project', project } sees one.
  function authOf(req, url) {
    if (config.open) return { role: 'admin', open: true };
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1];
    const tok = bearer || cookies(req)[COOKIE] || (url.pathname === '/mcp' ? url.searchParams.get('token') : null);
    if (!tok) return null;
    if (safeEqual(tok, config.adminToken)) return { role: 'admin' };
    const project = store.getProjectBySecret(tok);
    return project ? { role: 'project', project } : null;
  }
  const canSee = (auth, r) => r && (auth.role === 'admin' || r.projectId === auth.project.id);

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
    if (project.allowedOrigins === '*') return;
    const origin = req.headers.origin;
    if (!origin || !project.allowedOrigins.includes(origin)) throw new HttpError(403, `Origin ${origin || '(none)'} is not allowed for this project`);
  }
  const publicProject = (p) => ({ id: p.id, name: p.name, key: p.key, mode: p.mode, allowedOrigins: p.allowedOrigins, monthlyLimit: p.monthlyLimit, createdAt: p.createdAt, hasInvite: Boolean(p.inviteToken) });

  // ---------- public endpoints (called by the SDK from any page) ----------
  function getConfig(req, res, url) {
    const project = projectFor(req, url);
    checkOrigin(req, project);
    const invite = url.searchParams.get('invite') || '';
    let enabled = project.mode !== 'off';
    if (enabled && project.mode === 'team' && project.inviteToken && !safeEqual(invite, project.inviteToken)) enabled = false;
    send(res, 200, { enabled, mode: project.mode, project: project.name, server: 'redlinez-server', version: VERSION }, CORS);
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
    let r;
    try {
      r = store.createRequest(project, body, { ip: storedIp(ip, project), userAgent: req.headers['user-agent'], mode, clientId: clientId || undefined });
    } catch (e) {
      // Two copies of the same submission arrived at once: the other one won.
      const won = /UNIQUE/i.test(e.message) && store.findByClientId(project.id, clientId);
      if (won) return ack(won, 200, { duplicate: true });
      throw e;
    }
    ack(r, 201, { notice });
  }

  // ---------- dashboard / read API ----------
  async function api(req, res, url, auth) {
    const p = url.pathname;
    const m = req.method;
    if (p === '/api/me' && m === 'GET') {
      return send(res, 200, {
        role: auth.role, open: Boolean(auth.open), version: VERSION, baseUrl: config.baseUrl,
        project: auth.project ? publicProject(auth.project) : null, requireKey: config.requireKey,
      });
    }
    if (p === '/api/requests' && m === 'GET') {
      const approved = url.searchParams.get('approved');
      const rs = store.listRequests({
        projectId: auth.role === 'project' ? auth.project.id : url.searchParams.get('project') || undefined,
        status: url.searchParams.get('status') || 'all',
        approved: approved === null ? undefined : approved === '1' || approved === 'true',
      });
      return send(res, 200, { requests: rs });
    }
    const one = /^\/api\/requests\/([\w-]+)$/.exec(p);
    if (one) {
      const r = store.getRequest(one[1]);
      if (!canSee(auth, r)) throw new HttpError(404, `No edit request with id ${one[1]}`);
      if (m === 'GET') return send(res, 200, { request: r });
      if (m === 'DELETE') { store.deleteRequest(r.id); return send(res, 200, { deleted: r.id }); }
      if (m === 'PATCH') {
        const body = await readBody(req);
        let out = r;
        if (typeof body.approved === 'boolean') out = store.setApproved(r.id, body.approved);
        if (body.status || body.marks?.length || body.note) {
          out = store.updateStatus(r.id, { status: body.status, note: body.note, marks: Array.isArray(body.marks) ? body.marks : [], by: 'user' });
        }
        return send(res, 200, { request: out });
      }
    }
    if (p === '/api/events' && m === 'GET') return events(req, res, auth);

    if (p.startsWith('/api/projects')) {
      if (auth.role !== 'admin') throw new HttpError(403, 'Only the admin token can manage projects');
      const full = (pr) => ({ ...publicProject(pr), secret: pr.secret, inviteToken: pr.inviteToken });
      if (p === '/api/projects' && m === 'GET') return send(res, 200, { projects: store.listProjects().map(full) });
      if (p === '/api/projects' && m === 'POST') return send(res, 201, { project: full(store.createProject(await readBody(req))) });
      const pid = /^\/api\/projects\/([\w-]+)$/.exec(p);
      if (pid && m === 'PATCH') return send(res, 200, { project: full(store.updateProject(pid[1], await readBody(req))) });
    }
    throw new HttpError(404, 'Not found');
  }

  function events(req, res, auth) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    const onChange = (e) => {
      if (auth.role === 'project' && e.projectId !== auth.project.id) return;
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

  async function mcp(req, res, auth) {
    if (req.method !== 'POST') {
      return send(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: this MCP endpoint is stateless, use POST' }, id: null }, { Allow: 'POST' });
    }
    const body = await readBody(req);
    const server = buildMcpServer({ store, auth, baseUrl: config.baseUrl });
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
    const isPublic = p === '/api/config' || (p === '/api/requests' && (req.method === 'POST' || req.method === 'OPTIONS'));
    if (req.method === 'OPTIONS') {
      if (isPublic) { res.writeHead(204, CORS); return res.end(); }
      throw new HttpError(403, 'Cross-origin requests are not allowed here');
    }
    if (p === '/health') return send(res, 200, { ok: true, name: 'redlinez-server', version: VERSION });
    if (p === '/api/config' && req.method === 'GET') return getConfig(req, res, url);
    if (p === '/api/requests' && req.method === 'POST') return ingest(req, res, url);

    if (STATIC[p] && req.method === 'GET') {
      const [name, type] = STATIC[p];
      res.writeHead(200, {
        'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
      });
      return fs.createReadStream(path.join(PUBLIC_DIR, name)).pipe(res);
    }
    if (p === '/api/login' && req.method === 'POST') {
      const { token } = await readBody(req);
      const ok = config.open || (token && (safeEqual(token, config.adminToken) || store.getProjectBySecret(String(token))));
      if (!ok) throw new HttpError(401, 'Wrong token');
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      return send(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=${encodeURIComponent(token || '')}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure}` });
    }
    if (p === '/api/logout' && req.method === 'POST') {
      return send(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` });
    }

    const auth = authOf(req, url);
    if (!auth) throw new HttpError(401, 'A token is required', { headers: { 'WWW-Authenticate': 'Bearer realm="redlinez"' } });
    if (p === '/mcp') return mcp(req, res, auth);
    if (p.startsWith('/files/') && req.method === 'GET') return file(req, res, url, auth);
    if (p.startsWith('/api/')) return api(req, res, url, auth);
    throw new HttpError(404, 'Not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error('[redlinez-server]', e);
      if (res.headersSent) return res.end();
      const cors = req.url.startsWith('/api/config') || (req.url.startsWith('/api/requests') && req.method === 'POST') ? CORS : {};
      send(res, status, { error: status === 500 ? 'Internal error' : e.message }, { ...cors, ...(e.extra?.headers || {}) });
    });
  });

  return {
    config, store, server,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, config.host, () => { config.port = server.address().port; resolve(server); });
    }),
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => { store.close(); resolve(); }); }),
  };
}
