import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

let describeElement, selectorFor, accessibleName, stampedSource, elementContext;
let doc;

before(async () => {
  const dom = new JSDOM(`<!doctype html><body>
    <header><nav aria-label="Main menu"><a href="/pricing" id="nav-pricing">Pricing</a></nav></header>
    <main>
      <section id="pricing">
        <h2>Simple pricing</h2>
        <div class="plans">
          <div class="plan"><strong>Starter</strong><button class="btn ghost">Choose Starter</button></div>
          <div class="plan pop" data-insp-path="app/PlanCard.tsx:9:7"><strong>Team</strong><button class="btn cta" data-testid="choose-team">Choose Team</button></div>
        </div>
      </section>
      <form name="signup">
        <label for="email">Email</label><input id="email" type="email" value="secret@example.com">
        <input type="password" value="hunter2" placeholder="Password">
        <p data-redlinez-mask>Account 1234-5678</p>
        <button id=":r1:">Generated id</button>
      </form>
      <img src="/logo.png" alt="Company logo">
    </main>
  </body>`, { pretendToBeVisual: true });
  for (const k of ['window', 'document', 'NodeFilter', 'getComputedStyle', 'CSS']) globalThis[k] = k === 'window' ? dom.window : dom.window[k];
  doc = dom.window.document;
  ({ describeElement, selectorFor, accessibleName, stampedSource, elementContext } = await import('../src/describe.js'));
});

const $ = (s) => doc.querySelector(s);

test('selectors are unique and prefer ids and data-testid', () => {
  assert.equal(selectorFor($('#nav-pricing')), '#nav-pricing');
  assert.equal(selectorFor($('[data-testid=choose-team]')), '[data-testid="choose-team"]');
  const starter = selectorFor($('.plan:not(.pop) button'));
  assert.equal(doc.querySelectorAll(starter).length, 1);
  assert.ok(doc.querySelector(starter) === $('.plan:not(.pop) button'));
  assert.ok(!selectorFor($('button[id=":r1:"]')).includes(':r1:'), 'generated React ids are not used');
});

test('context says where the element is on the page', () => {
  const ctx = elementContext($('[data-testid=choose-team]'));
  assert.deepEqual(ctx.landmarks, ['section#pricing', 'main']);
  assert.equal(ctx.heading, 'h2: Simple pricing');
  assert.equal(ctx.position, undefined, 'only one <button> in its parent');
  assert.match(ctx.path, /section#pricing:nth-child\(1\) > div\.plans:nth-child\(2\) > div\.plan:nth-child\(2\) > button\.btn:nth-child\(2\)$/);
  assert.equal(ctx.a11y, 'button "Choose Team"');
  assert.match(ctx.parentText, /^Team ?Choose Team$/); // jsdom has no innerText, so no space between blocks
  const nav = elementContext($('#nav-pricing'));
  assert.deepEqual(nav.landmarks, ['nav “Main menu”', 'header']);
  assert.equal(nav.href, '/pricing');
});

test('accessible names follow labels, alt text and placeholders', () => {
  assert.equal(accessibleName($('#email')), 'textbox "Email"');
  assert.equal(accessibleName($('input[type=password]')), 'textbox "Password"');
  assert.equal(accessibleName($('img')), 'img "Company logo"');
  assert.equal(accessibleName($('#nav-pricing')), 'link "Pricing"');
});

test('source stamps from code-inspector-plugin are picked up from the nearest ancestor', () => {
  assert.equal(stampedSource($('[data-testid=choose-team]')), 'app/PlanCard.tsx:9:7');
  assert.equal(describeElement($('[data-testid=choose-team]')).source, 'app/PlanCard.tsx:9:7');
  assert.equal(stampedSource($('#nav-pricing')), undefined);
});

test('private content never leaves the page', () => {
  const email = describeElement($('#email'));
  assert.equal(email.text, undefined, 'typed text is not sent');
  assert.ok(!email.html.includes('secret@example.com'));
  const pw = describeElement($('input[type=password]'));
  assert.ok(!JSON.stringify(pw).includes('hunter2'));
  const masked = describeElement($('[data-redlinez-mask]'));
  assert.equal(masked.text, undefined);
  assert.equal(masked.html, undefined);
  assert.ok(!JSON.stringify(masked).includes('1234-5678'));
  // ...and not through a neighbour's or parent's text either
  const sibling = describeElement($('button[id=":r1:"]'));
  assert.ok(!JSON.stringify(sibling).includes('1234-5678'), 'parentText leaves masked content out');
  assert.ok(!JSON.stringify(describeElement($('form'))).includes('1234-5678'), 'an ancestor\'s text leaves it out');
});
