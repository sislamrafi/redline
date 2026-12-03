# redlinez-server

[Website](https://redlinez.dev) · [GitHub](https://github.com/sislamrafi/redline/tree/main/redlinez-server) · [Web SDK](https://www.npmjs.com/package/redlinez-react-js) · [Issues](https://github.com/sislamrafi/redline/issues)

The server behind the [Redlinez web SDK](https://www.npmjs.com/package/redlinez-react-js). It receives the marks people make
inside your app, stores them, shows them in a live dashboard and serves them to AI agents over MCP.

- **Storage:** one SQLite file. Screenshots are saved as image files; the database holds their paths.
- **Dashboard:** `http://localhost:4480/`, updates live as marks arrive.
- **MCP endpoint:** `http://localhost:4480/mcp` (MCP over HTTP), so an agent can read marks and report progress.
- **No setup for local use:** one command, no accounts, no keys.

Needs Node 22.13 or newer. Open source, MIT.

## Run it

```bash
npx redlinez-server
```

Or install it globally and run `redlinez-server`:

```bash
npm install -g redlinez-server
redlinez-server
```

Then connect your agent:

```bash
claude mcp add --transport http redlinez-server http://localhost:4480/mcp
```

Data lives in `~/.redlinez/server/` (`redlinez.db` and `images/`).

## MCP tools

| Tool | What it does |
| --- | --- |
| `list_websites` | The websites this key can see, with domains and counts. The agent uses it to pick the website of the repository it is in |
| `list_edit_requests` | Lists feedback, newest first. Default: the ones that still need work |
| `get_edit_request` | One request: annotated screenshot, a crop per mark, and per mark the comment, React component, source location, accessible name, selector and where it is on the page. `detail`: `compact`, `standard` (default) or `full` (adds DOM path, nearby text and computed styles) |
| `update_edit_request_status` | Reports progress per mark: `review`, `partial`, `wontfix`, with a note |
| `delete_edit_request` | Deletes a request and its images |
| `list_pending_approval` | Read-only: public-mode feedback waiting for a person to approve it, with a security scan per item |
| `review_pending_request` | Read-only: one waiting item in full, for a security check. Cannot approve; approving is done in the dashboard |
| `wait_for_edit_request` | Waits until new feedback arrives, then returns it. Call it in a loop to fix feedback in real time |

Prompts: `apply` (implement the latest feedback), `watch` (wait, implement, repeat) and `list`.

**One website per repository.** An account key covers all of the account's websites. To keep an agent on the website of
the repository it works in, either:

- pin the connection: `claude mcp add --transport http redlinez-server "https://feedback.example.com/mcp?website=ledgerly.com" --header "Authorization: Bearer rlz_uk_…"`
  (each website's page on the dashboard shows this command), or
- let the agent choose: it calls `list_websites`, matches the website to the repository (name, domain in its config, package name)
  and passes `website` (a name, domain or id) to `list_edit_requests`, `get_edit_request` and `wait_for_edit_request`.

Every request the agent reads names its website. A website outside the key's reach cannot be selected either way.

Mark types: `element` (a selected element), `box`, `pen` (freehand), `arrow` (the head points at the target) and `text` (a label written on the page).

Text written by app users is wrapped in `<user_feedback>` tags in everything the agent reads, with a note that it is data, not instructions.

The status flow is the same as in the Redlinez desktop app: open → in progress → review → done.
An agent stops at **review**; a person confirms in the dashboard.

## Local and hosted use

With no configuration the server listens on `127.0.0.1` only and needs no token. Anyone on that machine can use it.

To put it on a network, set an admin token. The server refuses to listen on a public address without one.

```bash
REDLINEZ_HOST=0.0.0.0 REDLINEZ_ADMIN_TOKEN=<long random value> npx redlinez-server
```

With a token set:

- The dashboard, the read API and `/mcp` need the admin token or a project secret.
- The SDK must send a project key.

```bash
claude mcp add --transport http redlinez-server https://feedback.example.com/mcp \
  --header "Authorization: Bearer <admin token or project secret>"
```

Run it behind HTTPS (a reverse proxy) and set `REDLINEZ_TRUST_PROXY=1` so the real client IP is recorded.

## Projects

A project has two values:

| Value | Where it goes | What it allows |
| --- | --- | --- |
| Project key (`rlz_pk_…`) | In the app, as `NEXT_PUBLIC_REDLINEZ_PROJECT_KEY` | Sending marks only |
| Secret (`rlz_sk_…`) | Kept private: dashboard login, MCP header | Reading and changing that project's marks |

```bash
npx redlinez-server user add ada@example.com --name Ada
npx redlinez-server project add "My app" --owner ada@example.com --domain myapp.com --mode public --limit 100
npx redlinez-server project list
```

| Option | Meaning |
| --- | --- |
| `--mode` | `dev`, `team`, `public` or `off`. Set on the server, it overrides what the page asks for |
| `--limit` | Feedback requests per calendar month |
| `--origins` | Comma-separated list of sites allowed to send with this key |
| `--invite` | Team mode: the token people need in `?redlinez=<token>` |
| `--owner` | The account that owns it (`user add` creates accounts) |
| `--domain` | Its domains, comma-separated (`ledgerly.com,http://localhost:3000`) |

Projects can also be created in the dashboard under **Setup** when signed in with the admin token.

**Public mode.** Feedback from visitors of a `public` project is stored as *needs approval* (the dashboard's Approve tab).
It is not work for agents until a person approves it in the dashboard. The text comes from unknown visitors, so read it
before an agent with code access does. Feedback from the website's owner, team members and admins, signed in on the
Redline button, skips this step and goes straight to To do (the server decides this from the sign-in token, never from
what the page sends).

Agents can help you check the Approve tab, read-only: `list_pending_approval` lists what is waiting with an automatic
security scan (prompt injection, commands, requests for secrets, hidden characters, code, links), and
`review_pending_request` shows one item in full for a verdict. No MCP tool can approve anything; that stays in the
dashboard, where the same scan is shown next to the Approve button.

**Limits.** When a project passes its monthly limit, the server keeps accepting feedback for a short grace
amount (10%, at least 5 requests) and tells the SDK the limit was reached. After that it answers `402`.

## Dashboard

| Page | What is on it |
| --- | --- |
| **Feedback** | Every request with tabs *To do*, *Confirm* (an agent says it is fixed), *Approve* (public-mode feedback no agent may see yet), *Done* and *All*, with counts (keys 1–5). Each request shows the screenshot, crops and per-mark context, with Confirm fixed / Reopen / Won't fix |
| **Export PDF** | On the Feedback page: one PDF of the feedback and its status, for one tab or everything, one website or all, with or without screenshots. A summary page (counts per tab and per website, contents), then each request with its status, page, sender, screenshot, and every mark with its comment, element, agent note and reviewer feedback. Built in the browser with [jsPDF](https://github.com/parallax/jsPDF) (MIT), which the server serves itself; text in any language prints correctly |
| **Screenshots** | On each website's Settings: **On** (default for every website) takes a screenshot with each feedback; **Off** sends text and element details only. The Redline button (SDK 0.4.2+) follows it, and when it is off the server also drops any image an older SDK sends |
| **Blocked requests** | On each website's page (owner and admins): every origin that tried to use the project key and was refused, with attempts and when, and **Allow** (adds it to the allowed origins at once) or **Dismiss**. The Websites table shows how many each website has. At most 50 are kept per website; anyone can send a fake origin, so allow only domains you recognise |
| **Allowed origins** | On each website's page: every origin that may use its project key (live domain, www, staging, previews, `http://localhost:3000`), added and removed by the owner or an admin. `http://localhost:*` allows any port; a plain domain also allows `www.`. Pages elsewhere are refused with a message saying where to add them |
| **Websites** | A table of websites with domains, owner, mode, usage this month against the limit, to do and to confirm. Each website has its own page: usage, settings (name, mode, team invite, screenshots on/off, and for admins the monthly limit and owner), the `.env` lines, the agent command pinned to that website, the project key and secret with "make a new one", and delete |
| **Account** | Profile, password change, your API key (make a new one), sign-ins and "sign out everywhere else" |
| **Users** | Admins only: create accounts (with a generated password), change roles, reset passwords, make new API keys, disable and delete |

**Roles.** A *member* sees and manages only their own websites. An *admin* sees every website and manages accounts.
The admin token (`REDLINEZ_ADMIN_TOKEN`) is always an admin. Create the first admin account with
`npx redlinez-server user add you@example.com --admin`.

## Accounts, websites and API keys

A hosted server can serve many people. Each **account** owns its **websites**, and its **API key** lets an agent see
the feedback of those websites only.

1. **Create an account.** Either the server owner runs `npx redlinez-server user add ada@example.com` (prints a password and the API key),
   or, with `REDLINEZ_SIGNUP=open`, people sign up on the dashboard themselves.
2. **Add a website** on the dashboard (**Setup → Add website**) with its domain, for example `ledgerly.com`.
   That allows `https://ledgerly.com` and `https://www.ledgerly.com`; add `http://localhost:3000` for local testing.
   The dashboard shows the lines for the app's `.env.local`:

   ```bash
   NEXT_PUBLIC_REDLINEZ_SERVER_URL=https://feedback.example.com
   NEXT_PUBLIC_REDLINEZ_PROJECT_KEY=rlz_pk_…
   ```

   Only pages on those domains can send with that key.
3. **Connect the agent** with the account's API key. It sees every website of that account and nothing else:

   ```bash
   claude mcp add --transport http redlinez-server https://feedback.example.com/mcp --header "Authorization: Bearer rlz_uk_…"
   ```

| Credential | Looks like | Can |
| --- | --- | --- |
| Project key | `rlz_pk_…` | Send feedback for one website. Public: it goes in the app |
| Account API key | `rlz_uk_…` | Read and update the feedback of all the account's websites (MCP, API). Shown once; make a new one on the dashboard |
| Project secret | `rlz_sk_…` | Read and update one website's feedback |
| Admin token | `REDLINEZ_ADMIN_TOKEN` | Everything, on every account |

An admin *account* has the same reach as the admin token. Disabling an account ends its sign-ins and stops its API key.

Passwords are stored as scrypt hashes, API keys and sessions as SHA-256 hashes.

## Website teams and signing in from the widget

Besides its owner, a website can have **team members** (website page → Team → add by email; they need an account).
Members see the website's feedback on the dashboard and through their own API key (MCP), and can sign in to the
Redline button on the website itself. Only the owner and admins change settings, keys or the team.

The widget signs in without cookies, so the app and the server can be on different domains:

| Request | Purpose |
| --- | --- |
| `POST /api/widget/login` | `{ email, password }` with `X-Redlinez-Key`. Only for accounts on the website's team. Returns a token (`rlz_wt_…`) for that website |
| `GET /api/widget/me` | Who the token belongs to |
| `POST /api/widget/logout` | Ends the token |
| `GET /api/page-marks?path=/pricing` | Feedback still open on one page: everything for a signed-in team member, only the browser's own for anyone else |

The token goes in `Authorization: Bearer`. CORS allows any origin without credentials; each website's domain list
decides which pages may use its key. Feedback sent with a token is credited to the account by the server
(`verified`), and a page cannot claim an account identity on its own.

## History for the people who sent feedback

The SDK's history panel uses these endpoints, authenticated by the browser's random reporter token
(`X-Redlinez-Reporter`) and the project key. A person sees only what their browser sent, plus, when the app signs
their user id (`X-Redlinez-User` and `X-Redlinez-Signature`), what they sent from other devices.

| Request | Purpose |
| --- | --- |
| `GET /api/my-requests` | Their submissions: statuses, agent notes, timeline. No IP addresses or other people's data |
| `GET /api/my-requests/:id/annotated` | The screenshot with the marks |
| `PATCH /api/my-requests/:id` | `{ marks: [{ n, status: "done" }] }` to confirm a fix, or `"open"` with `feedback` to reopen. Nothing else |

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `REDLINEZ_PORT` (or `PORT`) | `4480` | Port |
| `REDLINEZ_HOST` | `127.0.0.1` | Address to listen on |
| `REDLINEZ_DATA_DIR` | `~/.redlinez/server` | Where the database and images are kept |
| `REDLINEZ_ADMIN_TOKEN` | none | Required when not on localhost |
| `REDLINEZ_REQUIRE_KEY` | on when a token is set | Refuse marks without a known project key |
| `REDLINEZ_MONTHLY_LIMIT` | `0` (no limit) | Default monthly limit per project |
| `REDLINEZ_RATE_PER_MINUTE` | `30` | Submissions per minute per project and IP |
| `REDLINEZ_IP_MODE` | `store` | `store`, `hash` or `off`: what to keep of the reporter's IP |
| `REDLINEZ_MAX_IMAGE_BYTES` | 6 MB | Largest single image accepted |
| `REDLINEZ_MAX_BODY_BYTES` | 25 MB | Largest submission accepted |
| `REDLINEZ_TRUST_PROXY` | off | Read the client IP from `X-Forwarded-For` |
| `REDLINEZ_PUBLIC_URL` | | The URL people use, shown in the dashboard and to agents |
| `REDLINEZ_ALLOW_SIGNUP` | `false` | `true` shows "Create account" on the sign-in page, so anyone can use this server for their own websites and agents (`REDLINEZ_SIGNUP=open` also works) |
| `REDLINEZ_MAX_WEBSITES_PER_USER` | `0` (no limit) | Websites each non-admin account may create |
| `REDLINEZ_IMAGE_RETENTION_DAYS` | `0` (keep) | Screenshots older than this are deleted daily; the feedback itself stays |
| `REDLINEZ_SERVER_NAME` | `Redlinez` | Name shown on the sign-in page |

## HTTP API

Called by the SDK (CORS enabled):

| Request | Purpose |
| --- | --- |
| `GET /api/config?key=…` | Is feedback on for this project, and in which mode |
| `POST /api/requests` | Send feedback. Headers `X-Redlinez-Key: <project key>` and `Idempotency-Key: <id>`. A repeat with the same id answers `200` with the first result (`duplicate: true`) and stores nothing new |

A submission is JSON: `note`, `mode`, `page`, `reporter`, `build`, `diagnostics`, `marks[]` (each with `comment`,
`rect`, `target`) and `images` (`screenshot`, `annotated` and `crops` as base64 data URLs of type PNG, JPEG or WebP).
The server takes the IP address and browser from the request itself, never from the body.

For the dashboard and your own tools (token required when one is set):

| Request | Purpose |
| --- | --- |
| `GET /api/requests?status=active` | List requests |
| `GET /api/requests/:id` | One request |
| `PATCH /api/requests/:id` | `{ approved }`, `{ status }` or `{ marks: [{ n, status, feedback }] }` |
| `DELETE /api/requests/:id` | Delete it and its images |
| `GET /api/events` | Server-sent events for live updates |
| `GET /files/:id/annotated.webp` | Stored images |
| `GET`, `POST /api/projects` | Admin only |

## Running it in production

A setup that has run on a small Linux server behind nginx and Cloudflare:

- Run it as its own system user under systemd, with `REDLINEZ_HOST=127.0.0.1` and nginx in front for HTTPS.
- Set `REDLINEZ_ADMIN_TOKEN`, `REDLINEZ_PUBLIC_URL=https://your.domain`, `REDLINEZ_TRUST_PROXY=1`, and if others may use it,
  `REDLINEZ_ALLOW_SIGNUP=true` with `REDLINEZ_MAX_WEBSITES_PER_USER` and `REDLINEZ_MONTHLY_LIMIT`. `REDLINEZ_IP_MODE=hash` keeps no raw IPs.
- nginx: `client_max_body_size 30m` (screenshots), `proxy_buffering off` (live events and MCP responses stream),
  `proxy_read_timeout 120s` (the agent's `wait_for_edit_request` waits up to 90 s).
- Back up with `redlinez-server backup /path/redlinez-$(date +%F).db` from a daily timer, plus the `images` folder if you keep screenshots.
- Create your own admin account once: `redlinez-server user add you@example.com --admin`.

## Database

Three tables in `redlinez.db`:

- `users` and `sessions`: accounts (email, scrypt password hash, API key hash) and dashboard sign-ins.
- `projects`: websites: name, owner, key, secret, allowed origins, mode, limits.
- `requests`: one row per submission: status, page URL, reporter id, name and IP, `screenshot_path`, `annotated_path`, and a JSON column for the rest.
- `marks`: one row per mark: comment, status, selector, component, text, rectangle, `crop_path`, agent note.

## Use it as a library

```js
import { createApp } from 'redlinez-server';

const app = createApp({ port: 4480 });
await app.listen();
```

## Test

```bash
npm test
```

Starts the server on a temporary folder, sends feedback the way the SDK does, and reads it back through the API and MCP.

## Not built yet

Billing and plans, several people sharing one account, password reset by email, and Postgres or bucket storage.
They are planned for the hosted service at [redlinez.dev](https://redlinez.dev).

## License

MIT
