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

Start your app, press the **Feedback** button (or `Alt+Shift+F`), click something, write a comment and press **Send**.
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
| `hotkey` | | `alt+shift+f` | Shortcut that starts marking; `''` turns it off |
| `position` | | `right` | Corner the button starts in: `right` or `left` (people can drag it anywhere) |
| `label` | | `Feedback` | Text on the button |
| `maskInputs` | | `true` | Replace typed text with dots in screenshots |
| `screenshot` | | `true` | Capture a screenshot with each submission |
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

| Mode | Who sees the Feedback button | Notes |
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

## The Feedback button

A small floating **Feedback** button sits in the bottom corner of every page.

- **Click** it to start marking: click elements or drag boxes, comment on each, then **Send**. `Esc` or **Cancel** leaves.
- **Drag** it anywhere if it covers something. Each browser remembers the spot (in `localStorage`), and it stays on screen when the window is resized.
- **Keyboard:** `Alt+Shift+F` does the same as a click. Change it with `hotkey`, or turn it off with `hotkey=""`.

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

- **Source files.** React 18 dev builds give the exact file and line of a marked element. React 19 no longer exposes that directly; the SDK reads it from the dev stack trace when the bundler keeps real file paths (Vite, webpack) and leaves it out otherwise (Turbopack). The component name and selector are always sent.
- **Screenshots.** Elements with `position: fixed` can be missing or misplaced when the page is scrolled, and cross-origin images without CORS headers come out blank. If the capture fails, the mark is still sent without an image.
- **Hotkey.** The default is `Alt+Shift+F`, so it does not clash with the Redlinez desktop app (`Alt+Shift+M`).
- **Content Security Policy.** Your `connect-src` must allow the server URL.

## License

MIT
