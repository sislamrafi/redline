// Electron tray app: press the hotkey → freeze-frame the screen under the cursor →
// mark it up → save an edit request that the MCP server serves to agents.
// A second hotkey opens the history: browse, re-open, edit, confirm or delete requests.
//
//   npm run app                    start (tray icon "✎", hotkeys registered)
//   npm run app -- --capture       ask the running instance to capture now (for Raycast/Alfred/etc.)
//   npm run app -- --history       ask the running instance to open the history
//   npm run app -- --selftest      headless render test with a demo screenshot, then quit

import { app, BrowserWindow, globalShortcut, ipcMain, desktopCapturer, screen, Tray, Menu, nativeImage, shell, Notification, systemPreferences } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ensureDirs, newId, requestDir, readRequest, writeRequest, listRequests, deleteRequest,
  updateStatus, deriveStatus, progress, REQUESTS_DIR, HOME, AGENTS_FILE, readAgents, readSettings, writeSettings,
} from '../shared/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOTKEY = process.env.REDLINEZ_HOTKEY || process.env.REDLINE_HOTKEY || process.env.ANNOTATE_HOTKEY || 'Alt+Shift+M';
const HISTORY_HOTKEY = process.env.REDLINEZ_HISTORY_HOTKEY || process.env.REDLINE_HISTORY_HOTKEY || process.env.ANNOTATE_HISTORY_HOTKEY || 'Alt+Shift+H';
const SELFTEST = process.argv.includes('--selftest');
const pretty = (k) => k.replace('Alt', '⌥').replace('Shift', '⇧').replace('CommandOrControl', '⌘').replaceAll('+', '');

let tray = null;
let overlay = null;
let dash = null; // the History window
let busy = false;

app.setName('Redlinez');
if (!SELFTEST && !app.requestSingleInstanceLock()) {
  app.quit();
}
app.on('second-instance', (_e, argv) => {
  if (argv.includes('--capture')) startCapture();
  if (argv.includes('--history')) openDashboard();
});

app.whenReady().then(async () => {
  ensureDirs();
  if (process.platform === 'darwin' && app.dock) app.dock.hide();
  if (SELFTEST) return runSelfTest();

  tray = new Tray(trayIcon());
  tray.setToolTip('Redlinez');
  refreshTrayMenu();
  watchStore();

  for (const [key, fn] of [[HOTKEY, startCapture], [HISTORY_HOTKEY, () => openDashboard()]]) {
    const ok = globalShortcut.register(key, fn);
    console.log(ok ? `[redlinez] hotkey ${key} registered` : `[redlinez] could not register ${key} (in use?)`);
  }
  console.log(`[redlinez] requests saved under ${REQUESTS_DIR}`);
  if (process.platform === 'darwin') console.log(`[redlinez] screen recording permission: ${systemPreferences.getMediaAccessStatus('screen')}`);
  if (process.argv.includes('--capture')) startCapture();
  if (process.argv.includes('--history')) openDashboard();
  // First launch: open History with the setup guide (connect your agent).
  else if (!readSettings().setupDone) openDashboard(null, { setup: true });
});

// macOS: a black "template" image that the menu bar tints for light/dark mode.
// Windows/Linux: the full-color icon.
function trayIcon() {
  const dir = path.join(__dirname, 'assets');
  if (process.platform === 'darwin') {
    const img = nativeImage.createFromPath(path.join(dir, 'trayTemplate.png'));
    img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromPath(path.join(dir, 'tray-color.png'));
}

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { /* stay alive in tray */ });

function refreshTrayMenu() {
  if (!tray) return;
  const all = listRequests();
  const active = all.filter((r) => ['open', 'in_progress', 'partial'].includes(r.status));
  const review = all.filter((r) => r.status === 'review');
  tray.setTitle(`${active.length ? `${active.length}` : ''}${review.length ? `${active.length ? ' · ' : ''}${review.length}?` : ''}`);
  const item = (r) => ({ label: `  ${(r.title || r.id).slice(0, 48)}  (${progress(r)})`, click: () => openDashboard(r.id) });
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Mark up screen\t${pretty(HOTKEY)}`, click: startCapture },
    { label: `History…\t${pretty(HISTORY_HOTKEY)}`, click: () => openDashboard() },
    { label: 'Connect an agent…', click: () => openDashboard(null, { setup: true }) },
    { type: 'separator' },
    { label: `${active.length} to do`, enabled: false },
    ...active.slice(0, 6).map(item),
    { label: `${review.length} waiting for your confirmation`, enabled: false },
    ...review.slice(0, 6).map(item),
    { type: 'separator' },
    { label: 'Open requests folder', click: () => shell.openPath(REQUESTS_DIR) },
    { label: 'Quit', role: 'quit' },
  ]));
}

// Agents update request.json through the MCP server (another process): reflect that live.
function watchStore() {
  let t = null;
  try {
    fs.watch(REQUESTS_DIR, { recursive: true }, (_ev, file) => {
      if (file && !file.endsWith('request.json')) return;
      clearTimeout(t);
      t = setTimeout(() => {
        refreshTrayMenu();
        overlay?.webContents.send('history:changed');
        dash?.webContents.send('history:changed');
      }, 250);
    });
  } catch (err) { console.warn('[redlinez] cannot watch store', err.message); }
  // The MCP server writes agents.json when an agent connects or calls a tool.
  let a = null;
  try {
    fs.watch(HOME, (_ev, file) => {
      if (file && file !== path.basename(AGENTS_FILE)) return;
      clearTimeout(a);
      a = setTimeout(() => dash?.webContents.send('agents:changed', readAgents()), 150);
    });
  } catch (err) { console.warn('[redlinez] cannot watch agents', err.message); }
}

// ---------- context about what's on screen (best effort, never blocks capture) ----------

function osa(script, timeout = 1500) {
  return new Promise((resolve) => {
    execFile('osascript', ['-e', script], { timeout }, (err, stdout) => resolve(err ? null : stdout.trim() || null));
  });
}

function frontAppViaLsappinfo() {
  return new Promise((resolve) => {
    execFile('/bin/sh', ['-c', 'lsappinfo info -only name "$(lsappinfo front)"'], { timeout: 1500 }, (err, out) => {
      const m = !err && out.match(/="(.+)"/);
      resolve(m ? m[1] : null);
    });
  });
}

async function frontmostContext() {
  if (process.platform !== 'darwin') return {};
  const appName = await osa('tell application "System Events" to get name of first application process whose frontmost is true')
    || await frontAppViaLsappinfo(); // needs no Automation permission
  const windowTitle = appName
    ? await osa(`tell application "System Events" to tell process "${appName}" to get name of front window`)
    : null;
  let url = null;
  const chromium = ['Google Chrome', 'Brave Browser', 'Microsoft Edge', 'Arc', 'Chromium', 'Vivaldi'];
  if (chromium.includes(appName)) url = await osa(`tell application "${appName}" to get URL of active tab of front window`);
  else if (appName === 'Safari') url = await osa('tell application "Safari" to get URL of front document');
  return { app: appName, windowTitle, url };
}

// ---------- capture + overlay ----------

async function startCapture() {
  if (busy) return;
  busy = true;
  try {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const [context, png] = await Promise.all([frontmostContext(), captureDisplay(display)]);
    openOverlay(display, {
      mode: 'new',
      screenshot: `data:image/png;base64,${png.toString('base64')}`,
      context: { ...context, scaleFactor: display.scaleFactor, displayBounds: display.bounds },
    });
  } catch (err) {
    busy = false;
    console.error('[redlinez] capture failed', err.message || err);
    if (err.message === 'PERMISSION') explainPermission();
    else new Notification({ title: 'Redlinez: capture failed', body: String(err.message || err) }).show();
  }
}

function openHistory(id) {
  if (overlay) { // already open: just switch to it
    overlay.webContents.send('history:open', { id });
    overlay.focus();
    return;
  }
  if (busy) return;
  busy = true;
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  openOverlay(display, { mode: 'history', loadId: id || listRequests()[0]?.id || null, context: { scaleFactor: display.scaleFactor } });
}

// The History window: a normal app window (not the full-screen editor) where requests can be
// browsed, their status changed in one click, and the agent's activity followed over time.
function openDashboard(id, { setup = false } = {}) {
  if (dash) {
    if (id) dash.webContents.send('dash:select', { id });
    if (setup) dash.webContents.send('setup:open');
    if (dash.isMinimized()) dash.restore();
    dash.show(); dash.focus(); app.focus({ steal: true });
    return;
  }
  const mac = process.platform === 'darwin';
  dash = new BrowserWindow({
    width: 1120, height: 760, minWidth: 780, minHeight: 520, show: false,
    title: 'Redlinez — History', backgroundColor: '#171815',
    ...(mac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 } } : { autoHideMenuBar: true }),
    icon: mac ? undefined : path.join(__dirname, 'assets', 'tray-color@2x.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs') },
  });
  dash.loadFile(path.join(__dirname, 'renderer', 'history.html'), { query: { ...(id ? { id } : {}), ...(setup ? { setup: '1' } : {}) } });
  dash.once('ready-to-show', () => { dash.show(); dash.focus(); app.focus({ steal: true }); });
  dash.on('closed', () => { dash = null; });
}

async function captureDisplay(display) {
  // 1) Electron's capturer (fast, exact display match).
  try {
    const size = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const src = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
    if (src && !src.thumbnail.isEmpty()) return src.thumbnail.toPNG();
  } catch (err) {
    console.warn('[redlinez] desktopCapturer failed, trying screencapture:', err.message);
  }
  // 2) macOS `screencapture` CLI (works when the launching app has the permission).
  if (process.platform === 'darwin') {
    const file = path.join(app.getPath('temp'), `redlinez-${Date.now()}.png`);
    const idx = screen.getAllDisplays().findIndex((d) => d.id === display.id) + 1;
    const ok = await new Promise((resolve) =>
      execFile('screencapture', ['-x', '-t', 'png', ...(idx > 0 ? ['-D', String(idx)] : []), file], { timeout: 8000 }, (err) => resolve(!err)));
    if (ok && fs.existsSync(file) && fs.statSync(file).size > 0) {
      const buf = fs.readFileSync(file);
      fs.rmSync(file, { force: true });
      return buf;
    }
  }
  throw new Error('PERMISSION');
}

function explainPermission() {
  const status = process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'n/a';
  console.error(`[redlinez] screen recording permission status: ${status}`);
  new Notification({
    title: 'Redlinez needs Screen Recording permission',
    body: 'Turn on "Electron" in Privacy & Security → Screen & System Audio Recording, then quit & restart the app.',
  }).show();
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
}

function openOverlay(display, init) {
  const { x, y, width, height } = display.bounds;
  overlay = new BrowserWindow({
    x, y, width, height,
    frame: false, transparent: false, backgroundColor: '#000000',
    resizable: false, movable: false, fullscreenable: false, hasShadow: false,
    enableLargerThanScreen: true, skipTaskbar: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), backgroundThrottling: !init.selftest },
  });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlay.loadFile(path.join(__dirname, 'renderer', 'editor.html'));
  overlay.webContents.once('did-finish-load', () => {
    overlay.webContents.send('init', init);
    if (init.selftest) return;
    overlay.show();
    overlay.focus();
    app.focus({ steal: true });
  });
  overlay.on('closed', () => { overlay = null; busy = false; });
}

// ---------- save / update ----------

const dataUrlToBuf = (d) => Buffer.from(d.split(',')[1], 'base64');
const toDataUrl = (file) => `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;

function writeImages(dir, payload) {
  const annotated = dataUrlToBuf(payload.annotated);
  fs.writeFileSync(path.join(dir, 'annotated.png'), annotated);
  // Downscaled preview: VL models resize big images anyway; this keeps payloads small.
  const img = nativeImage.createFromBuffer(annotated);
  const { width } = img.getSize();
  fs.writeFileSync(path.join(dir, 'preview.png'), (width > 1600 ? img.resize({ width: 1600, quality: 'best' }) : img).toPNG());
  fs.writeFileSync(path.join(dir, 'thumb.png'), img.resize({ width: 360, quality: 'good' }).toPNG());
  fs.rmSync(path.join(dir, 'crops'), { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'crops'), { recursive: true });
  for (const m of payload.marks) {
    if (m.cropDataUrl) fs.writeFileSync(path.join(dir, 'crops', `mark-${m.n}.png`), dataUrlToBuf(m.cropDataUrl));
    delete m.cropDataUrl;
  }
}

function saveRequest(payload) {
  const existing = payload.id ? readRequest(payload.id) : null;
  const id = existing ? existing.id : newId();
  const dir = requestDir(id);
  fs.mkdirSync(dir, { recursive: true });
  if (!existing) fs.writeFileSync(path.join(dir, 'screenshot.png'), dataUrlToBuf(payload.screenshot));
  writeImages(dir, payload);

  const now = new Date().toISOString();
  const firstLine = (payload.note || payload.marks.find((m) => m.comment)?.comment || '').split('\n')[0].trim();
  for (const m of payload.marks) m.status ||= 'open';
  const req = {
    ...(existing || {}),
    id,
    createdAt: existing?.createdAt || now,
    title: firstLine.slice(0, 80) || `${payload.marks.length} mark(s)`,
    note: payload.note || '',
    context: existing?.context || payload.context || {},
    image: payload.image,
    marks: payload.marks,
    files: {
      screenshot: 'screenshot.png', annotated: 'annotated.png', preview: 'preview.png',
      crops: payload.marks.filter((m) => m.crop).map((m) => `crops/mark-${m.n}.png`),
    },
  };
  req.status = deriveStatus(req.marks);
  (req.history ||= []).push({ at: now, by: 'user', status: req.status, note: existing ? 'edited in app' : 'created' });
  writeRequest(req);
  return req;
}

ipcMain.handle('save', (_e, payload) => {
  const isUpdate = !!payload.id;
  const req = saveRequest(payload);
  refreshTrayMenu();
  if (!SELFTEST && !isUpdate) {
    overlay?.close();
    new Notification({ title: 'Edit request saved', body: `${req.marks.length} mark(s) · ask Claude to "apply my latest Redlinez"` }).show();
  }
  console.log(`[redlinez] ${isUpdate ? 'updated' : 'saved'} ${req.id} → ${requestDir(req.id)}`);
  return { id: req.id, request: req };
});
ipcMain.on('cancel', () => overlay?.close());

// ---------- history ----------

// When the agent first touched a request: the explicit fetch time, or (for requests made
// before fetches were recorded) the first history entry written by an agent.
const firstAgentAt = (r) => r.agentSeenAt || (r.history || []).find((h) => h.by === 'agent')?.at || null;
const lastAgentAt = (r) => [...(r.history || [])].reverse().find((h) => h.by === 'agent')?.at || null;

ipcMain.handle('history:list', () => listRequests().map((r) => {
  const thumb = path.join(requestDir(r.id), 'thumb.png');
  const preview = path.join(requestDir(r.id), 'preview.png');
  if (!fs.existsSync(thumb) && fs.existsSync(preview)) {
    fs.writeFileSync(thumb, nativeImage.createFromPath(preview).resize({ width: 360, quality: 'good' }).toPNG());
  }
  return {
    id: r.id, title: r.title, note: r.note, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt,
    app: r.context?.app, url: r.context?.url, progress: progress(r),
    seenAt: firstAgentAt(r), agentAt: lastAgentAt(r),
    marks: r.marks.map((m) => ({ n: m.n, status: m.status, color: m.color, comment: m.comment })),
    thumb: fs.existsSync(thumb) ? toDataUrl(thumb) : null,
  };
}));

// Everything the History window shows for one request: the full JSON plus the annotated preview.
ipcMain.handle('history:detail', (_e, id) => {
  const request = readRequest(id);
  if (!request) throw new Error(`No request ${id}`);
  const dir = requestDir(id);
  const preview = ['preview.png', 'annotated.png', 'screenshot.png'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
  return { request, preview: preview ? toDataUrl(preview) : null, seenAt: firstAgentAt(request) };
});

// Open a request in the full-screen editor (to move marks, edit comments, add marks).
ipcMain.handle('history:edit', (_e, id) => { openHistory(id); return true; });
ipcMain.handle('capture', () => { setTimeout(startCapture, dash?.isFocused() ? 250 : 0); return true; });
ipcMain.handle('reveal', (_e, id) => { shell.openPath(requestDir(id)); return true; });

// ---------- setup: connect an agent ----------
const MCP_SERVER = path.resolve(__dirname, '..', 'mcp', 'server.js');
const CLAUDE_COMMAND = path.resolve(__dirname, '..', 'claude', 'commands', 'redlinez.md');
ipcMain.handle('setup:info', () => ({
  serverPath: MCP_SERVER.split(path.sep).join('/'), // forward slashes work in every config file and shell
  serverExists: fs.existsSync(MCP_SERVER),
  platform: process.platform,
  home: app.getPath('home'),
  appData: app.getPath('appData'),
  agents: readAgents(),
  settings: readSettings(),
  hotkey: pretty(HOTKEY),
}));
ipcMain.handle('setup:done', (_e, patch = {}) => writeSettings({ setupDone: true, ...patch }));
ipcMain.handle('setup:settings', (_e, patch = {}) => writeSettings(patch));
ipcMain.handle('agents:list', () => readAgents());
// Copies the /redlinez slash command into ~/.claude/commands for Claude Code.
ipcMain.handle('setup:install-claude-command', () => {
  const dir = path.join(app.getPath('home'), '.claude', 'commands');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(CLAUDE_COMMAND, path.join(dir, 'redlinez.md'));
  // Remove the command this app installed under its old name (/redline), but never a file the user wrote.
  try {
    const old = path.join(dir, 'redline.md');
    if (fs.readFileSync(old, 'utf8').startsWith('---\ndescription: Redline — apply / list / check my screen markups')) fs.rmSync(old);
  } catch { /* no old command */ }
  return path.join(dir, 'redlinez.md');
});
ipcMain.handle('open-external', (_e, url) => { if (/^(https?|cursor|vscode):/.test(url)) shell.openExternal(url); return true; });

ipcMain.handle('history:load', (_e, id) => {
  const request = readRequest(id);
  if (!request) throw new Error(`No request ${id}`);
  return { request, screenshot: toDataUrl(path.join(requestDir(id), 'screenshot.png')) };
});

ipcMain.handle('history:delete', (_e, id) => {
  deleteRequest(id);
  refreshTrayMenu();
  return true;
});

ipcMain.handle('history:status', (_e, { id, marks, status, note }) => {
  const r = updateStatus(id, { marks: marks || [], status, note, by: 'user' });
  refreshTrayMenu();
  return r;
});

// ---------- self test: render a demo screenshot with programmatic marks ----------

async function runSelfTest() {
  const svg = fs.readFileSync(path.join(__dirname, 'renderer', 'demo-bg.svg'), 'utf8');
  const display = { bounds: { x: 0, y: 0, width: 1440, height: 900 } };
  openOverlay(display, {
    mode: 'new',
    screenshot: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
    context: { app: 'Demo Browser', windowTitle: 'Acme Dashboard', url: 'http://localhost:3000/dashboard', scaleFactor: 1 },
    selftest: true,
  });
  ipcMain.handleOnce('selftest-done', () => setTimeout(() => app.quit(), 200));
}
