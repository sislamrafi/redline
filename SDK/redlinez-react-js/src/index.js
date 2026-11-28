'use client';
// <Redlinez /> for React and Next.js. Renders nothing itself: when feedback is switched on it
// loads the overlay on demand, so an app with Redlinez off ships none of the overlay code.

import { useEffect, useRef } from 'react';

// Bundlers replace these only when written out literally, one by one. Outside a bundler that
// defines them (for example `process` in Vite) the read throws, which is why each has its own try.
function readEnv() {
  const e = {};
  const pick = (k, read) => { if (e[k] === undefined) { try { const v = read(); if (v !== undefined && v !== '') e[k] = v; } catch { /* not defined here */ } } };
  pick('mode', () => process.env.NEXT_PUBLIC_REDLINEZ_MODE);
  pick('serverUrl', () => process.env.NEXT_PUBLIC_REDLINEZ_SERVER_URL);
  pick('projectKey', () => process.env.NEXT_PUBLIC_REDLINEZ_PROJECT_KEY);
  pick('commit', () => process.env.NEXT_PUBLIC_REDLINEZ_COMMIT);
  pick('commit', () => process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA);
  pick('branch', () => process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_REF);
  pick('mode', () => process.env.REACT_APP_REDLINEZ_MODE);
  pick('serverUrl', () => process.env.REACT_APP_REDLINEZ_SERVER_URL);
  pick('projectKey', () => process.env.REACT_APP_REDLINEZ_PROJECT_KEY);
  pick('mode', () => import.meta.env?.VITE_REDLINEZ_MODE);
  pick('serverUrl', () => import.meta.env?.VITE_REDLINEZ_SERVER_URL);
  pick('projectKey', () => import.meta.env?.VITE_REDLINEZ_PROJECT_KEY);
  pick('nodeEnv', () => process.env.NODE_ENV);
  pick('nodeEnv', () => import.meta.env?.MODE);
  return e;
}

const MODES = ['off', 'dev', 'team', 'public'];

/** Props win over environment variables; with neither, feedback is on in development and off elsewhere. */
export function resolveRedlinezConfig(props = {}) {
  const env = readEnv();
  let mode = props.mode || env.mode || (env.nodeEnv === 'development' ? 'dev' : 'off');
  if (!MODES.includes(mode)) mode = 'off';
  // A production build never shows the local dev overlay. Only an explicit `team` or `public`
  // mode (feedback from a deployed site, sent to a real server) turns it on there.
  if (env.nodeEnv === 'production' && mode === 'dev') mode = 'off';
  const build = { ...(env.commit ? { commit: env.commit } : {}), ...(env.branch ? { branch: env.branch } : {}), env: env.nodeEnv, ...(props.build || {}) };
  return { ...props, mode, serverUrl: props.serverUrl || env.serverUrl, projectKey: props.projectKey || env.projectKey, build };
}

export function Redlinez(props) {
  const latest = useRef(props);
  latest.current = props;
  const instance = useRef(null);
  const { mode, serverUrl, projectKey, enabled, hotkey, position, label, invite, maskInputs, screenshot, user, userSignature } = props;

  useEffect(() => {
    const cfg = resolveRedlinezConfig(latest.current);
    if (cfg.mode === 'off' || cfg.enabled === false) return undefined;
    let cancelled = false;
    import('./core.js')
      .then(({ initRedlinez }) => initRedlinez(cfg, () => cancelled))
      .then((api) => {
        if (!api) return;
        if (cancelled) { api.destroy(); return; }
        instance.current = api;
        api.setUser(latest.current.user, latest.current.userSignature);
      })
      .catch((e) => console.warn('[redlinez] Could not start:', e));
    return () => {
      cancelled = true;
      instance.current?.destroy();
      instance.current = null;
    };
  }, [mode, serverUrl, projectKey, enabled, hotkey, position, label, invite, maskInputs, screenshot]);

  useEffect(() => {
    instance.current?.setUser(user, userSignature);
  }, [user?.id, user?.name, user?.email, userSignature]);

  return null;
}

/** Open or close the overlay from your own button: `redlinez.open()`. No-ops while feedback is off. */
export const redlinez = {
  open: () => (typeof window !== 'undefined' ? window.__redlinez?.open() : undefined),
  close: () => (typeof window !== 'undefined' ? window.__redlinez?.close() : undefined),
  /** Open marking mode with the person's feedback history showing. */
  history: () => (typeof window !== 'undefined' ? window.__redlinez?.history() : undefined),
  get available() { return typeof window !== 'undefined' && Boolean(window.__redlinez); },
};

export default Redlinez;
