#!/usr/bin/env node
// redlinez-server            start the server
// redlinez-server project add "<name>" [--mode dev|team|public|off] [--limit N] [--origins a,b] [--invite token]
// redlinez-server project list

// node:sqlite still prints an ExperimentalWarning on some Node versions; keep the output clean.
const emitWarning = process.emitWarning;
process.emitWarning = (w, ...rest) => (String(w?.message || w).includes('SQLite is an experimental feature') ? undefined : emitWarning.call(process, w, ...rest));

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`redlinez-server needs Node 22.13 or newer (you have ${process.versions.node}).`);
  process.exit(1);
}

const { createApp, loadConfig, Store, VERSION } = await import('./index.js');
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };

const HELP = `redlinez-server ${VERSION}

  redlinez-server                     start the server (default http://localhost:4480)
  redlinez-server project add <name>  create a project  [--mode dev|team|public|off] [--limit N] [--origins a,b] [--invite token]
  redlinez-server project list        list projects with their keys

Environment:
  REDLINEZ_PORT (4480)   REDLINEZ_HOST (127.0.0.1)   REDLINEZ_DATA_DIR (~/.redlinez/server)
  REDLINEZ_ADMIN_TOKEN   required when listening on anything but localhost
  REDLINEZ_REQUIRE_KEY   REDLINEZ_MONTHLY_LIMIT   REDLINEZ_RATE_PER_MINUTE   REDLINEZ_IP_MODE (store|hash|off)
  REDLINEZ_TRUST_PROXY   REDLINEZ_PUBLIC_URL      see README.md`;

const printProject = (p) => console.log(
  `${p.name}  (${p.id})\n  project key (public, goes in the app):   ${p.key}\n  secret (private, for dashboard and MCP): ${p.secret}\n` +
  `  mode: ${p.mode || 'chosen by the app'} · monthly limit: ${p.monthlyLimit ?? 'server default'} · origins: ${p.allowedOrigins === '*' ? 'any' : p.allowedOrigins.join(', ')}\n`,
);

if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP);
} else if (args.includes('--version') || args.includes('-v')) {
  console.log(VERSION);
} else if (args[0] === 'project') {
  const store = new Store(loadConfig());
  try {
    if (args[1] === 'add') {
      const name = args[2] && !args[2].startsWith('--') ? args[2] : '';
      const origins = flag('origins');
      printProject(store.createProject({
        name, mode: flag('mode') || null, inviteToken: flag('invite') || null,
        monthlyLimit: flag('limit') === undefined ? null : Number(flag('limit')),
        allowedOrigins: origins ? origins.split(',').map((s) => s.trim()).filter(Boolean) : '*',
      }));
    } else if (args[1] === 'list') {
      const all = store.listProjects();
      if (!all.length) console.log('No projects yet. Create one: redlinez-server project add "My app"');
      all.forEach(printProject);
    } else {
      console.log(HELP);
    }
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    store.close();
  }
} else if (args.length && args[0] !== 'start') {
  console.log(HELP);
  process.exitCode = 1;
} else {
  let app;
  try {
    app = createApp();
    await app.listen();
  } catch (e) {
    console.error(e.code === 'EADDRINUSE'
      ? `Port ${e.port} is already in use. Is redlinez-server already running? Set REDLINEZ_PORT to use another port.`
      : e.message);
    process.exit(1);
  }
  const c = app.config;
  console.log(`
  Redlinez server ${VERSION}

  Dashboard     ${c.baseUrl}/
  MCP endpoint  ${c.baseUrl}/mcp
  Data          ${c.dataDir}
  Access        ${c.open ? 'open (local only, no token)' : 'token required (REDLINEZ_ADMIN_TOKEN or a project secret)'}

  In your app:        NEXT_PUBLIC_REDLINEZ_SERVER_URL=${c.baseUrl}
  Connect an agent:   claude mcp add --transport http redlinez-server ${c.baseUrl}/mcp${c.open ? '' : ' --header "Authorization: Bearer <token>"'}
`);
  const stop = () => app.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
