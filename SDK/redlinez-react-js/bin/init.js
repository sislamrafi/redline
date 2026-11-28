#!/usr/bin/env node
// npx redlinez-react-js init [--server-url <url>] [--project-key <key>] [--dry-run]
// Adds <Redlinez /> to a Next.js or React app and writes the env values. Safe to run twice.

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const dry = args.includes('--dry-run');
const cwd = process.cwd();
const rel = (f) => path.relative(cwd, f) || f;
const log = (s = '') => console.log(s);

if (args[0] !== 'init' || args.includes('--help')) {
  log('Usage: npx redlinez-react-js init [--server-url <url>] [--project-key <key>] [--dry-run]');
  process.exit(args.includes('--help') ? 0 : 1);
}

const pkgFile = path.join(cwd, 'package.json');
if (!fs.existsSync(pkgFile)) {
  console.error('No package.json here. Run this in the root folder of your app.');
  process.exit(1);
}
const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
const deps = { ...pkg.dependencies, ...pkg.devDependencies };
const kind = deps.next ? 'next' : deps.vite ? 'vite' : deps['react-scripts'] ? 'cra' : deps.react ? 'react' : null;
if (!kind) {
  console.error('This does not look like a React or Next.js app (no "react" or "next" in package.json).');
  process.exit(1);
}

const first = (...files) => files.map((f) => path.join(cwd, f)).find((f) => fs.existsSync(f));
const write = (file, text) => { if (!dry) fs.writeFileSync(file, text); };
const IMPORT = "import { Redlinez } from 'redlinez-react-js';";
const VITE_TAG = '<Redlinez mode={import.meta.env.VITE_REDLINEZ_MODE} serverUrl={import.meta.env.VITE_REDLINEZ_SERVER_URL} projectKey={import.meta.env.VITE_REDLINEZ_PROJECT_KEY} />';
const done = [];
const manual = [];

// Put the import after the last top-level import (and after a "use client" line when there is one).
function addImport(src) {
  const lines = src.split('\n');
  let at = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^import\s/.test(lines[i])) {
      at = i;
      while (!/(from\s+['"][^'"]+['"]|^import\s+['"][^'"]+['"])\s*;?\s*$/.test(lines[at]) && at < lines.length - 1) at++; // multi-line import
      i = at;
    }
  }
  if (at < 0) at = /^\s*['"]use client['"]/.test(lines[0]) ? 0 : -1;
  lines.splice(at + 1, 0, IMPORT);
  return lines.join('\n');
}

function patch(file, tag, anchor, how) {
  const src = fs.readFileSync(file, 'utf8');
  if (src.includes('redlinez-react-js')) { done.push(`${rel(file)} already has Redlinez`); return true; }
  const m = anchor.exec(src);
  if (!m) return false;
  const indent = /(^|\n)([ \t]*)[^\n]*$/.exec(src.slice(0, m.index))?.[2] ?? '';
  const next = how === 'before'
    ? `${src.slice(0, m.index)}${tag}\n${indent}${src.slice(m.index)}`
    : `${src.slice(0, m.index + m[0].length)}\n${indent}${tag}${src.slice(m.index + m[0].length)}`;
  write(file, addImport(next));
  done.push(`${rel(file)}: added <Redlinez />`);
  return true;
}

if (kind === 'next') {
  const layout = first('app/layout.tsx', 'app/layout.jsx', 'app/layout.js', 'src/app/layout.tsx', 'src/app/layout.jsx', 'src/app/layout.js');
  const app = first('pages/_app.tsx', 'pages/_app.jsx', 'pages/_app.js', 'src/pages/_app.tsx', 'src/pages/_app.jsx', 'src/pages/_app.js');
  if (layout) {
    if (!patch(layout, '<Redlinez />', /<\/body>/, 'before')) manual.push(`Add <Redlinez /> just before </body> in ${rel(layout)}`);
  } else if (app) {
    if (!patch(app, '<Redlinez />', /<Component\s+\{\.\.\.pageProps\}\s*\/>/, 'after')) manual.push(`Add <Redlinez /> next to <Component {...pageProps} /> in ${rel(app)}`);
    else manual.push(`Check ${rel(app)}: <Redlinez /> was added after <Component />. If they are not inside one parent element, wrap both in <>…</>.`);
  } else {
    manual.push('Could not find app/layout or pages/_app. Add <Redlinez /> once in your root layout.');
  }
} else {
  const entry = first('src/main.tsx', 'src/main.jsx', 'src/index.tsx', 'src/index.jsx', 'src/index.js', 'src/main.js');
  const tag = kind === 'vite' ? VITE_TAG : '<Redlinez />';
  const src = entry ? fs.readFileSync(entry, 'utf8') : '';
  // Safe only when <App /> already sits inside a wrapper such as <StrictMode>, so a sibling is valid JSX.
  const wrapped = /<(React\.)?StrictMode>\s*<App\s*\/>/.test(src);
  if (!entry || !(src.includes('redlinez-react-js') || wrapped) || !patch(entry, tag, /<App\s*\/>/, 'after')) {
    manual.push(`Add this next to your root component${entry ? ` in ${rel(entry)}` : ''}:\n      ${IMPORT}\n      ${tag}`);
  }
}

// Env values. Never overwrite a value that is already there.
const prefix = kind === 'next' ? 'NEXT_PUBLIC_' : kind === 'vite' ? 'VITE_' : 'REACT_APP_';
const envFile = path.join(cwd, kind === 'cra' || kind === 'react' ? '.env.development.local' : '.env.local');
const serverUrl = flag('server-url') || 'http://localhost:4480';
const projectKey = flag('project-key');
const existing = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
const add = [];
if (!existing.includes(`${prefix}REDLINEZ_SERVER_URL`)) add.push(`${prefix}REDLINEZ_SERVER_URL=${serverUrl}`);
if (!existing.includes(`${prefix}REDLINEZ_PROJECT_KEY`)) add.push(projectKey ? `${prefix}REDLINEZ_PROJECT_KEY=${projectKey}` : `# ${prefix}REDLINEZ_PROJECT_KEY=   (needed for a hosted server, not for a local one)`);
if (!existing.includes(`${prefix}REDLINEZ_MODE`)) add.push(`# ${prefix}REDLINEZ_MODE=dev   (off | dev | team | public; default: dev in development, off otherwise)`);
if (add.length) {
  write(envFile, `${existing}${existing && !existing.endsWith('\n') ? '\n' : ''}${existing ? '\n' : ''}# Redlinez — https://redlinez.dev\n${add.join('\n')}\n`);
  done.push(`${rel(envFile)}: added ${prefix}REDLINEZ_* values`);
} else {
  done.push(`${rel(envFile)} already has the Redlinez values`);
}

log(dry ? 'Dry run, nothing was written:\n' : 'Redlinez is set up:\n');
done.forEach((d) => log(`  ✓ ${d}`));
if (manual.length) { log('\nDo this by hand:'); manual.forEach((m) => log(`  • ${m}`)); }
log('\nNext steps:');
if (!deps['redlinez-react-js']) log('  1. npm install redlinez-react-js');
log(`  ${deps['redlinez-react-js'] ? 1 : 2}. Start the Redlinez server:   npx redlinez-server`);
log(`  ${deps['redlinez-react-js'] ? 2 : 3}. Start your app, press the Feedback button (or Alt+Shift+F), mark something and send it.`);
log(`  ${deps['redlinez-react-js'] ? 3 : 4}. Open ${serverUrl} to see it, and connect your agent:`);
log(`       claude mcp add --transport http redlinez-server ${serverUrl}/mcp`);
