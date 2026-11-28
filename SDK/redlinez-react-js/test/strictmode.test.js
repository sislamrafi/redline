// Regression test for the Strict Mode race (0.4.0): in development React runs the mount effect twice
// (A, cleanup, B). Both runs fetch /api/config and then mount. When B's request finished first, A's late
// mount destroyed B and A then destroyed itself: no Redline button, window.__redlinez undefined.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

let dom;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(() => {
  dom = new JSDOM('<!doctype html><body><main id="root"></main></body>', { pretendToBeVisual: true, url: 'http://localhost:3000/' });
  const w = dom.window;
  for (const k of ['window', 'document', 'navigator', 'location', 'localStorage', 'sessionStorage', 'getComputedStyle', 'NodeFilter',
    'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'PointerEvent', 'requestAnimationFrame', 'cancelAnimationFrame', 'CSS']) {
    try { Object.defineProperty(globalThis, k, { value: w[k], configurable: true, writable: true }); } catch { /* read-only in this Node */ }
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});
after(() => dom.window.close());

// /api/config answers in the order given: the first request waits `delays[0]` ms, the second `delays[1]` …
function slowConfig(delays) {
  let call = 0;
  globalThis.fetch = async (url) => {
    const ms = delays[Math.min(call++, delays.length - 1)];
    await sleep(ms);
    if (String(url).includes('/api/config')) return new Response(JSON.stringify({ enabled: true, mode: null }), { status: 200 });
    return new Response('{}', { status: 404 });
  };
  return () => call;
}

const roots = () => document.querySelectorAll('redlinez-root').length;
const launchVisible = () => {
  const r = document.querySelector('redlinez-root')?.shadowRoot;
  return Boolean(r?.querySelector('.launch') && !r.querySelector('.launch').hidden);
};

async function renderStrict(props) {
  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { act } = React;
  const { Redlinez } = await import('../src/index.js');
  const container = document.getElementById('root');
  const root = createRoot(container);
  await act(async () => { root.render(React.createElement(React.StrictMode, null, React.createElement(Redlinez, props))); });
  return { root, act };
}

const PROPS = { mode: 'dev', serverUrl: 'http://127.0.0.1:4999', projectKey: 'rlz_pk_test' };

for (const [name, delays] of [
  ['second config request finishes first (the bug)', [80, 5]],
  ['first config request finishes first', [5, 80]],
  ['both at once', [20, 20]],
]) {
  test(`Strict Mode double effect: ${name} → exactly one widget, still mounted`, async () => {
    slowConfig(delays);
    const { root, act } = await renderStrict(PROPS);
    await act(async () => { await sleep(200); }); // both requests and mounts settle
    assert.ok(window.__redlinez, 'window.__redlinez is set');
    assert.equal(roots(), 1, 'one widget in the page');
    assert.ok(launchVisible(), 'the Redline button is there');
    await act(async () => { root.unmount(); });
    assert.equal(roots(), 0, 'unmounting removes it');
    assert.equal(window.__redlinez, undefined);
  });
}

test('initRedlinez: a cancelled call never mounts, and an older call cannot replace a newer one', async () => {
  const { initRedlinez } = await import('../src/core.js');
  slowConfig([60, 5]);
  let cancelledA = false;
  const a = initRedlinez(PROPS, () => cancelledA);
  const b = initRedlinez(PROPS);
  cancelledA = true;
  const [apiA, apiB] = await Promise.all([a, b]);
  assert.equal(apiA, null, 'A was cancelled (and is older): it does not mount');
  assert.ok(apiB);
  assert.equal(window.__redlinez, apiB);
  assert.equal(roots(), 1);

  // without any cancel flag, the newest call still wins whatever the network order
  slowConfig([5, 60]);
  const c = initRedlinez(PROPS);
  const d = initRedlinez(PROPS);
  const [apiC, apiD] = await Promise.all([c, d]);
  assert.equal(apiC, null, 'superseded by a newer call');
  assert.equal(window.__redlinez, apiD);
  assert.equal(roots(), 1);
  apiD.destroy();
  assert.equal(roots(), 0);
});

test("the website's Screenshots setting on the server: off wins, on (default) keeps the prop", async () => {
  const { initRedlinez } = await import('../src/core.js');
  const serve = (cfg) => { globalThis.fetch = async (url) => (String(url).includes('/api/config') ? new Response(JSON.stringify(cfg), { status: 200 }) : new Response('{}', { status: 404 })); };
  const check = async (cfg, props, expected, why) => {
    serve(cfg);
    const api = await initRedlinez({ ...PROPS, ...props });
    assert.equal(api.screenshots, expected, why);
    api.destroy();
  };
  await check({ enabled: true, screenshots: 'off' }, {}, false, 'off on the server → no screenshots');
  await check({ enabled: true, screenshots: 'off' }, { screenshot: true }, false, 'off on the server beats the prop');
  await check({ enabled: true, screenshots: 'on' }, {}, true, 'on by default');
  await check({ enabled: true }, {}, true, 'an older server without the setting → on');
  await check({ enabled: true, screenshots: 'on' }, { screenshot: false }, false, 'the site can still turn them off itself');
});
