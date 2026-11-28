import { test } from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { createOutbox, memoryBackend, indexedDbBackend, classifyResponse, nextDelay } from '../src/outbox.js';

// A fake Redlinez server: up or down, and it remembers what it received.
function fakeServer() {
  const s = { up: false, received: [], status: 201 };
  s.send = async (payload) => {
    if (!s.up) return { ok: false, retry: 'soon', error: 'cannot reach server' };
    s.received.push(payload.clientId);
    return classifyResponse(s.status, { id: `req-${s.received.length}` });
  };
  return s;
}

test('a submission waits in the outbox while the server is down, then is sent and removed', async () => {
  let t = 1000;
  const server = fakeServer();
  const box = createOutbox({ backend: memoryBackend(), send: server.send, now: () => t });
  const item = await box.add({ note: 'hello' });
  assert.equal(item.payload.clientId, item.clientId, 'the clientId travels with the payload');

  let res = await box.flush({ force: true });
  assert.deepEqual(res.sent, []);
  assert.equal(res.left, 1, 'not deleted while the server is down');
  const [waiting] = await box.list();
  assert.equal(waiting.attempts, 1);
  assert.match(waiting.lastError, /cannot reach/);
  assert.ok(waiting.nextTry > t, 'backs off before the next try');

  res = await box.flush();
  assert.equal(res.sent.length, 0, 'a normal flush respects the backoff');

  server.up = true;
  t += 10 * 60 * 1000;
  res = await box.flush();
  assert.equal(res.sent.length, 1);
  assert.equal(res.sent[0].result.id, 'req-1');
  assert.equal(await box.count(), 0, 'removed only after the acknowledgement');
});

test('items are sent oldest first and the same clientId is reused on every retry', async () => {
  let t = 0;
  const server = fakeServer();
  const box = createOutbox({ backend: memoryBackend(), send: server.send, now: () => ++t });
  const a = await box.add({ note: 'a' });
  const b = await box.add({ note: 'b' });
  await box.flush({ force: true });
  await box.flush({ force: true });
  server.up = true;
  await box.flush({ force: true });
  assert.deepEqual(server.received, [a.clientId, b.clientId]);
});

test('stops at the first network failure instead of hammering an unreachable server', async () => {
  let calls = 0;
  const box = createOutbox({ backend: memoryBackend(), send: async () => { calls++; return { ok: false, retry: 'soon' }; } });
  await box.add({ note: '1' });
  await box.add({ note: '2' });
  await box.add({ note: '3' });
  await box.flush({ force: true });
  assert.equal(calls, 1);
  assert.equal(await box.count(), 3);
});

test('a refused submission (4xx) is kept, retried rarely, and does not block the others', async () => {
  const sent = [];
  const box = createOutbox({
    backend: memoryBackend(),
    send: async (p) => (p.note === 'bad' ? classifyResponse(413, { error: 'too big' }) : (sent.push(p.note), classifyResponse(201, {}))),
  });
  await box.add({ note: 'bad' });
  await box.add({ note: 'good' });
  const res = await box.flush({ force: true });
  assert.deepEqual(sent, ['good']);
  assert.equal(res.left, 1);
  const [kept] = await box.list();
  assert.equal(kept.payload.note, 'bad');
  assert.equal(kept.lastError, 'too big');
});

test('a thrown error in send is treated as a temporary failure', async () => {
  const box = createOutbox({ backend: memoryBackend(), send: async () => { throw new Error('boom'); } });
  await box.add({ note: 'x' });
  const res = await box.flush({ force: true });
  assert.equal(res.left, 1);
  assert.equal((await box.list())[0].lastError, 'boom');
});

test('concurrent flushes on one page send each item once', async () => {
  const server = fakeServer();
  server.up = true;
  const box = createOutbox({ backend: memoryBackend(), send: async (p) => { await new Promise((r) => setTimeout(r, 20)); return server.send(p); } });
  await box.add({ note: 'once' });
  await Promise.all([box.flush({ force: true }), box.flush({ force: true }), box.flush({ force: true })]);
  assert.equal(server.received.length, 1);
});

test('IndexedDB backend keeps items across reopen (a page reload)', async () => {
  const first = await indexedDbBackend();
  const box = createOutbox({ backend: first, send: async () => ({ ok: false, retry: 'soon' }) });
  const item = await box.add({ note: 'survives reload', images: { screenshot: 'data:image/webp;base64,AAAA' } });
  first.close();

  const second = await indexedDbBackend();
  const again = createOutbox({ backend: second, send: async () => classifyResponse(201, { id: 'r1' }) });
  const [restored] = await again.list();
  assert.equal(restored.clientId, item.clientId);
  assert.equal(restored.payload.images.screenshot, 'data:image/webp;base64,AAAA');
  const res = await again.flush({ force: true });
  assert.equal(res.sent.length, 1);
  assert.equal(await again.count(), 0);
  second.close();
});

test('classifyResponse and backoff', () => {
  assert.equal(classifyResponse(201, {}).ok, true);
  assert.equal(classifyResponse(200, { duplicate: true }).ok, true, 'a duplicate acknowledgement also clears the item');
  assert.equal(classifyResponse(503, {}).retry, 'soon');
  assert.equal(classifyResponse(429, {}).retry, 'soon');
  assert.equal(classifyResponse(0, {}).retry, 'soon');
  assert.equal(classifyResponse(401, { error: 'Unknown project key' }).retry, 'later');
  assert.equal(nextDelay(1, 'soon'), 5000);
  assert.equal(nextDelay(3, 'soon'), 20000);
  assert.equal(nextDelay(20, 'soon'), 300000, 'capped at 5 minutes');
  assert.equal(nextDelay(1, 'later'), 3600000);
});
