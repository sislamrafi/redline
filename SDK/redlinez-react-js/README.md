# redlinez-react-js

[Website](https://redlinez.dev) · [GitHub](https://github.com/sislamrafi/redline/tree/main/SDK/redlinez-react-js) · [Server](https://www.npmjs.com/package/redlinez-server) · [Issues](https://github.com/sislamrafi/redline/issues)

In-app visual feedback for React and Next.js. Anyone using your app can click an element or drag a box,
write what should change, and send it. The marks go to a [Redlinez server](https://www.npmjs.com/package/redlinez-server),
where you see them in a live dashboard and an AI agent can fix them over MCP.

Each mark carries what an agent needs to find the code:

- CSS selector, tag, visible text and key attributes of the element
- React component name and the components around it (and the source file, where the build exposes it)
- Screenshot with numbered outlines, plus a zoomed crop per mark
- Page URL, viewport, recent console errors and failed requests
- The signed-in user, if you pass one

Works with Next.js (App Router and Pages Router) and any other React 17+ app (Vite, CRA, Remix…).
Tested with Next.js 16 on React 19 (Turbopack) and with Vite.

## Quick start

**1. Install**

```bash
npm install redlinez-react-js
```

**2. Set it up**

```bash
npx redlinez-react-js init
```

This adds `<Redlinez />` to your root layout and writes the env values to `.env.local`. It is safe to run twice.
To do it by hand instead:

```tsx
// Next.js: app/layout.tsx
import { Redlinez } from 'redlinez-react-js';

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Redlinez />
      </body>
    </html>
  );
}
```

```bash
# .env.local
NEXT_PUBLIC_REDLINEZ_SERVER_URL=http://localhost:4480
```

**3. Run a server and try it**

```bash
npx redlinez-server
```

Start your app, press the **Redline** button (or `Alt+Shift+R`), click something, write a comment and press **Send**.
Open `http://localhost:4480` to see it.

## Configuration

Props win over environment variables. With neither, feedback is on in development and off everywhere else.

**Production is safe by default.** When `NODE_ENV` is `production` (set automatically by `next build`, `vite build` and
`react-scripts build`), the button never shows in `dev` mode, even if `NEXT_PUBLIC_REDLINEZ_MODE=dev` is left in an
env file. To collect feedback on a deployed site, set the mode to `team` or `public` on purpose.

| Prop | Env (Next.js) | Default | Meaning |
| --- | --- | --- | --- |
| `mode` | `NEXT_PUBLIC_REDLINEZ_MODE` | `dev` in development, else `off` | `off`, `dev`, `team` or `public` |
| `serverUrl` | `NEXT_PUBLIC_REDLINEZ_SERVER_URL` | `http://localhost:4480` in dev | Where marks are sent |
| `projectKey` | `NEXT_PUBLIC_REDLINEZ_PROJECT_KEY` | none | Public project key; not needed for a local server |
| `user` | | none | `{ id, name, email }` of the signed-in person |
| `userSignature` | | none | Proves the user id is real, see below |
| `enabled` | | | `false` hides it; `true` shows it in team mode without an invite |
| `hotkey` | | `alt+shift+r` | Shortcut that starts marking; `''` turns it off |
| `position` | | `right` | Corner the button starts in: `right` or `left` (people can drag it anywhere) |
| `label` | | `Redline` | Text on the button |
| `maskInputs` | | `true` | Replace typed text with dots in screenshots |
| `screenshot` | | `true` | Capture a screenshot with each submission. The website's **Screenshots** setting on the Redlinez server (dashboard → Websites → your site → Settings) overrides it when set to Off |
| `build` | `NEXT_PUBLIC_REDLINEZ_COMMIT` | | `{ commit, branch, version }` attached to each mark |

Create React App reads `REACT_APP_REDLINEZ_MODE`, `REACT_APP_REDLINEZ_SERVER_URL` and `REACT_APP_REDLINEZ_PROJECT_KEY`.

**Vite** does not replace env values inside installed packages, so pass them as props (`init` writes this for you):

```tsx
<Redlinez
  mode={import.meta.env.VITE_REDLINEZ_MODE}
  serverUrl={import.meta.env.VITE_REDLINEZ_SERVER_URL}
  projectKey={import.meta.env.VITE_REDLINEZ_PROJECT_KEY}
/>
```

## Modes

| Mode | Who sees the Redline button | Notes |
| --- | --- | --- |
| `off` | Nobody | The overlay code is never loaded |
| `dev` | Everyone running the app | Default in development. Sends to the local server |
| `team` | People who opened the app once with `?redlinez=<invite token>`, or anyone when you pass `enabled` | For staging and previews |
| `public` | Every visitor | Marks wait for a team member's approval in the dashboard before agents see them |

The server can override the mode for a project, or switch feedback off, without a redeploy.
The component asks the server on load (`GET /api/config`).

For team mode with your own roles, decide in your app:

```tsx
<Redlinez mode="team" enabled={session?.user.role === 'staff'} user={session?.user} />
```

## Who sent it

Pass the signed-in user and it is stored with each mark:

```tsx
<Redlinez user={{ id: user.id, name: user.name, email: user.email }} />
```

Without a user, marks carry an anonymous id kept in the browser. The server adds the IP address and browser itself.

A page can claim any user id. To have the server mark an identity as verified, sign the id on your backend with
the project secret and pass the result:

```ts
import { createHmac } from 'node:crypto';
const userSignature = createHmac('sha256', process.env.REDLINEZ_PROJECT_SECRET).update(String(user.id)).digest('hex');
```

```tsx
<Redlinez user={user} userSignature={userSignature} />
```

## Privacy

- Password fields are always replaced with dots in screenshots. Other inputs and textareas are too, unless you set `maskInputs={false}`.
- Add `data-redlinez-mask` to any element to blur it in screenshots and keep its text out of the mark.
- Text typed into form fields is never sent as the element's text.
- Screenshots are rendered from the page's DOM in the browser. No screen-capture permission is asked for.

## The Redline button and tools

A small floating **Redline** button sits in the bottom corner of every page.
**Drag** it anywhere if it covers something; each browser remembers the spot. **Click** it (or press `Alt+Shift+R`) to start marking.

| Tool | Key | What it does |
| --- | --- | --- |
| Select | `V` | Click an element, or drag a box over an area. While hovering, `↑` picks the parent element and `↓` goes back |
| Draw | `P` | Freehand line, for circling or crossing out |
| Arrow | `A` | Drag from one element to another ("move this there", "make this like that"). The agent gets both ends described: the element at the tail and the one at the head |
| Text | `T` | Click and type a label that appears on the page and in the screenshot |
| Hide | `H` | Drag over anything private; it is blacked out in the screenshot before it leaves the browser |

Every mark gets a number and a comment. `Ctrl/⌘+Z` undoes the last mark, `Esc` leaves.
The toolbar can be dragged by its grip (⋮⋮) on the left, or moved with the arrow keys while the grip has focus.

## Open feedback on the page

When marking starts, the feedback that is still open **on this page** is drawn where it belongs: a dashed outline with a
numbered pin (amber when the agent says it is fixed and it waits for confirmation). A pin opens a card with the comment,
status, who sent it and when. The eye button on the toolbar shows how many are open and hides or shows them (`E`).
It refreshes every 15 seconds while marking, so new items appear and fixed ones disappear.

- **Anonymous visitors** see what *their browser* sent: it is recognised by a random id kept in the browser, so it works
  without any sign-in and after reloads.
- **Signed-in team members** (below) see everything still open on the page, from everyone.

What you see is what was drawn: freehand lines, arrows, boxes and text labels come back exactly as they were made
(selected elements as an outline). Each drawing is tied to the element it was drawn on, so it moves with that element
when the layout changes (scrolling, another screen width); if the element is gone, its page position is used.
The element, selector and other context are for the agent, on the server.

**Per page.** Marks belong to the page they were made on. In single-page apps (Next.js, React Router) the widget
notices client-side navigation: the open marks of the new page are loaded, and your unsent marks stay on the page where
you made them (the toolbar shows how many are elsewhere; going back brings them back).

## Signing in to Redlinez (optional)

The person button on the toolbar signs in with a Redlinez account that is on the website's team (its owner, an admin,
or a member added on the dashboard). Then:

- their feedback carries their name, verified by the server (the page cannot fake it);
- they see all open feedback on each page, and their history from every device.

Anyone can still send feedback without signing in.

It works when the app and the Redlinez server are on different domains: a sign-in returns a token that is kept in the
site's `localStorage` and sent as `Authorization: Bearer`. No cookies are used, so third-party-cookie blocking and
credentialed CORS do not apply. The token is valid for that one website only, and ends when the person signs out, is
removed from the team, or is disabled.

## History: what happened to my feedback

The clock button on the toolbar (or `Y`) opens **Your feedback**: everything this browser sent, newest first, in tabs like the desktop app's History:
**To do** (the agent has not finished; also what is still waiting to send), **Confirm** (the agent says it is fixed: check it), **Done** and **All**, each with a count. It opens on *Confirm* when something is waiting for you.

- The status of each submission and each mark: open, agent working, fixed (please check), done, won't fix.
- What the agent did, in its own words, and a short timeline: sent, picked up by an agent, fixed, confirmed.
- **Confirm fixed** or **Not fixed yet** (with a note the agent will see) for marks waiting for confirmation, and **Reopen** for done ones.
- The screenshot with the marks, on request.
- Anything still **waiting to send** because the server was offline.

When the server is reachable the list is loaded from it and refreshed every 15 seconds while the panel is open.
When it is not, the last list (text only, no screenshots) is shown from the browser's storage, with a notice.

**Privacy.** Each browser has a random secret (in `localStorage`) that is sent with its submissions; only that secret
can read them back, so visitors never see each other's feedback. Pass `user` and `userSignature` and a signed-in person
also sees what they sent from other devices.

Open it from your own UI with `redlinez.history()`.

## When the server is offline

Every submission is saved in the browser (IndexedDB) **before** it is sent, and removed only after the server confirms it.
If the server is down or unreachable, the person sees "Saved in this browser", and the button shows how many are waiting.
They are sent automatically when the server is back: on the next page load, when the browser comes back online, and every 20 seconds while any are waiting.

Each submission carries an id (sent as the `Idempotency-Key` header), so a retry after a lost answer is never stored twice.
`redlinez.pending()` lists what is waiting and `redlinez.flush()` sends it now. A browser with no IndexedDB keeps them in memory for that page only.

## What a mark tells the agent

For the selected element (or the element under a drawing, an arrow head or a text label):

- **Where in the code:** React component and its parents, source file:line when available, accessible role and name (`button "Book a demo"`), a short HTML snippet, CSS classes and a unique selector.
- **Where on the page:** the region it is in (`section#pricing`, `nav "Main menu"`), the nearest heading above it, its position among its siblings, its size, and the link it points to.
- **What it looks like** (on request): DOM path, the text around it and key computed styles.
- **Pictures:** the annotated screenshot with every mark numbered, and a zoomed crop per mark.

**Exact source file:line with Next.js (Turbopack) and React 19.** React 19 no longer exposes source locations at runtime.
Add [code-inspector-plugin](https://www.npmjs.com/package/code-inspector-plugin): it stamps `data-insp-path="file:line:col"` on elements in development, and Redlinez reads it automatically.
You can also set `data-redlinez-source="src/components/Hero.tsx:12"` on any element by hand.

## Open it from your own button

```tsx
import { redlinez } from 'redlinez-react-js';

<button onClick={() => redlinez.open()}>Report a problem</button>
```

## Without React

```js
import { initRedlinez } from 'redlinez-react-js/core';

initRedlinez({ mode: 'dev', serverUrl: 'http://localhost:4480' });
```

## Good to know

- **Source files.** React 18 dev builds give the exact file and line. With React 19 the SDK reads it from the dev stack trace when the bundler keeps real file paths (Vite, webpack); with Turbopack use code-inspector-plugin (see above). The component name and selector are always sent.
- **Screenshots.** Elements with `position: fixed` can be missing or misplaced when the page is scrolled, and cross-origin images without CORS headers come out blank. If the capture fails, the mark is still sent without an image.
- **Hotkey.** The default is `Alt+Shift+R`, so it does not clash with the Redlinez desktop app (`Alt+Shift+M`).
- **Content Security Policy.** Your `connect-src` must allow the server URL.

## Changes

- **0.4.2** — Follows the website's **Screenshots** setting on the Redlinez server (on by default). When the owner
  switches it off on the dashboard, no screenshot is taken, without changing the site's code.
- **0.4.1** — Fix: in development (React Strict Mode) the Redline button sometimes did not appear, most often in
  Safari/WebKit. Strict Mode runs the mount effect twice; when the second run's config request finished first, the
  first run replaced the widget and then removed itself. Now only the newest call mounts, and a cancelled one never
  does. `initRedlinez(options, isCancelled)` takes an optional cancel check. Production builds were not affected.

## License

MIT
