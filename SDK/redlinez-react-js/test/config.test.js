import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveRedlinezConfig } from '../src/index.js';

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) { saved[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return fn(); } finally { for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
}

test('on in development, off in production by default', () => {
  withEnv({ NODE_ENV: 'development', NEXT_PUBLIC_REDLINEZ_MODE: undefined }, () => assert.equal(resolveRedlinezConfig().mode, 'dev'));
  withEnv({ NODE_ENV: 'production', NEXT_PUBLIC_REDLINEZ_MODE: undefined }, () => assert.equal(resolveRedlinezConfig().mode, 'off'));
});

test('a production build ignores a leftover dev mode', () => {
  withEnv({ NODE_ENV: 'production', NEXT_PUBLIC_REDLINEZ_MODE: 'dev' }, () => assert.equal(resolveRedlinezConfig().mode, 'off'));
  withEnv({ NODE_ENV: 'production' }, () => assert.equal(resolveRedlinezConfig({ mode: 'dev' }).mode, 'off'));
});

test('team and public work in production when set on purpose', () => {
  withEnv({ NODE_ENV: 'production', NEXT_PUBLIC_REDLINEZ_MODE: 'public' }, () => assert.equal(resolveRedlinezConfig().mode, 'public'));
  withEnv({ NODE_ENV: 'production', NEXT_PUBLIC_REDLINEZ_MODE: undefined }, () => assert.equal(resolveRedlinezConfig({ mode: 'team' }).mode, 'team'));
});

test('props win over env, unknown modes are off, env values are read', () => {
  withEnv({ NODE_ENV: 'development', NEXT_PUBLIC_REDLINEZ_MODE: 'team', NEXT_PUBLIC_REDLINEZ_SERVER_URL: 'https://fb.example.com', NEXT_PUBLIC_REDLINEZ_PROJECT_KEY: 'rlz_pk_x' }, () => {
    const c = resolveRedlinezConfig({ mode: 'off' });
    assert.equal(c.mode, 'off');
    const d = resolveRedlinezConfig();
    assert.equal(d.serverUrl, 'https://fb.example.com');
    assert.equal(d.projectKey, 'rlz_pk_x');
  });
  withEnv({ NODE_ENV: 'development', NEXT_PUBLIC_REDLINEZ_MODE: 'sometimes' }, () => assert.equal(resolveRedlinezConfig().mode, 'off'));
});
