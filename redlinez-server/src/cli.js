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
  redlinez-server user add <email>    create an account  [--name "Ada"] [--password …] [--admin] (prints the password if generated, and the API key)
  redlinez-server user list           list accounts
  redlinez-server user key <email>    make a new API key for an account (the old one stops working)
  redlinez-server project add <name>  create a website  [--owner email] [--domain example.com,…] [--mode dev|team|public|off] [--limit N] [--invite token]
  redlinez-server project list        list websites with their keys
  redlinez-server backup <file.db>    consistent copy of the database (safe while running); copy the images folder too

Environment:
  REDLINEZ_PORT (4480)   REDLINEZ_HOST (127.0.0.1)   REDLINEZ_DATA_DIR (~/.redlinez/server)
  REDLINEZ_ADMIN_TOKEN   required when listening on anything but localhost
  REDLINEZ_REQUIRE_KEY   REDLINEZ_MONTHLY_LIMIT   REDLINEZ_RATE_PER_MINUTE   REDLINEZ_IP_MODE (store|hash|off)
  REDLINEZ_TRUST_PROXY   REDLINEZ_PUBLIC_URL      REDLINEZ_ALLOW_SIGNUP (true|false)
  REDLINEZ_MAX_WEBSITES_PER_USER   REDLINEZ_IMAGE_RETENTION_DAYS   REDLINEZ_SERVER_NAME   see README.md`;

const printProject = (p, owner) => console.log(
  `${p.name}  (${p.id})${owner ? `  owner: ${owner}` : ''}\n  project key (public, goes in the app):   ${p.key}\n  secret (private, for dashboard and MCP): ${p.secret}\n` +
  `  mode: ${p.mode || 'chosen by the app'} · monthly limit: ${p.monthlyLimit ?? 'server default'} · origins: ${p.allowedOrigins === '*' ? 'any' : p.allowedOrigins.join(', ')}\n`,
);

if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP);
} else if (args.includes('--version') || args.includes('-v')) {
  console.log(VERSION);
} else if (args[0] === 'backup') {
  const store = new Store(loadConfig());
  try {
    if (!args[1]) throw new Error('Usage: redlinez-server backup <file.db>');
    console.log(`Database copied to ${store.backup(args[1])}`);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    store.close();
  }
} else if (args[0] === 'user') {
  const store = new Store(loadConfig());
  const { randomBytes } = await import('node:crypto');
  try {
    if (args[1] === 'add') {
      const email = args[2] && !args[2].startsWith('--') ? args[2] : '';
      const generated = !flag('password');
      const password = flag('password') || randomBytes(12).toString('base64url');
      const { user, apiKey } = store.createUser({ email, name: flag('name') || '', password, role: args.includes('--admin') ? 'admin' : 'member' });
      console.log(`Account created: ${user.email} (${user.id}), role: ${user.role}`);
      if (generated) console.log(`  password: ${password}   (give it to them; they sign in on the dashboard)`);
      console.log(`  API key for their MCP agent (shown once): ${apiKey}`);
    } else if (args[1] === 'list') {
      const users = store.listUsers();
      if (!users.length) console.log('No accounts yet. Create one: redlinez-server user add ada@example.com');
      for (const u of users) console.log(`${u.email}  ${u.name ? `(${u.name}) ` : ''}${u.role}${u.disabled ? ' DISABLED' : ''}  ${u.id}  websites: ${store.listProjects({ ownerId: u.id }).map((p) => p.name).join(', ') || 'none'}`);
    } else if (args[1] === 'key') {
      const u = store.getUserByEmail(args[2] || '');
      if (!u) throw new Error(`No account ${args[2] || ''}`);
      console.log(`New API key for ${u.email} (shown once; the old one stops working): ${store.rotateApiKey(u.id)}`);
    } else {
      console.log(HELP);
    }
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    store.close();
  }
} else if (args[0] === 'project') {
  const store = new Store(loadConfig());
  try {
    if (args[1] === 'add') {
      const name = args[2] && !args[2].startsWith('--') ? args[2] : '';
      const owner = flag('owner') ? store.getUserByEmail(flag('owner')) : null;
      if (flag('owner') && !owner) throw new Error(`No account ${flag('owner')}`);
      const domains = flag('domain') ?? flag('origins');
      printProject(store.createProject({
        name, mode: flag('mode') || null, inviteToken: flag('invite') || null, ownerId: owner?.id || null,
        monthlyLimit: flag('limit') === undefined ? null : Number(flag('limit')),
        domains: domains ? domains.split(',') : [],
      }), owner?.email);
    } else if (args[1] === 'list') {
      const all = store.listProjects();
      if (!all.length) console.log('No projects yet. Create one: redlinez-server project add "My app"');
      all.forEach((p) => printProject(p, p.ownerId ? store.getUser(p.ownerId)?.email : undefined));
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
