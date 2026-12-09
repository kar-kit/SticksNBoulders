# Early-access code dashboard

The tailnet-only page where Joey issues early-access codes, sees who claimed
them, and revokes the ones that should not be used. It is the admin half of the
gate; the design, the claim flow, failure modes, DSAR behaviour and the full
rollout order are in [docs/access-codes.md](access-codes.md). The public half is
the sign-up popup, `POST /api/signup/check` (read-only, so the popup can say a
code is wrong before the form is filled in) and `POST /api/signup`. The gate is
on by default; `NEXT_PUBLIC_ACCESS_CODE_GATE=off` is the emergency kill switch.

It creates, edits and deletes **no accounts**. Issue a code, copy it, send it by
hand; the person creates their own account with it.

## What it is

A standalone Node server, `admin/server.mts`, started with `npm run snb-admin`.
It is not part of the Next app and is not deployed to Vercel.

- Binds to `127.0.0.1:8788` and nothing else. The address is not configurable;
  only the port is (`SNB_ADMIN_PORT`).
- Reaches the tailnet through one `tailscale serve` mapping (below). There is no
  password: the tailnet is the authentication.
- Reads and writes only through `appwrite/documents/access-code-admin.ts` and
  `appwrite/documents/early-access-admin.ts` (the sign-up requests), so the
  write-helper guard test and the ESLint rule have nothing to object to.
- Holds the Appwrite API key for as long as it runs, unlike the nightly backup,
  which holds it for a few minutes. That is the reason it is a separate process
  on forge and not a route in the public app: the key never enters the Vercel
  environment and a bug in the public app cannot reach this surface.

`admin/handler.ts` is the request handling with no I/O (tested with fakes),
`admin/index.html` is the whole UI (one file, vanilla JS, no dependencies), and
`admin/server.mts` only wires the real Appwrite core to the handler.
`admin/leads.ts` holds the requests logic (list, resend, delete) behind an
injected store, mailer and environment, and `admin/emails.html` is the template
preview page.

## Requests and email templates

The page's first section, **Requests**, lists the people who asked for early
access through the public form (newest first, at most `SNB_ADMIN_LEAD_LIMIT`,
default 200, ceiling 500). It is the one place an address appears: the list is
its own endpoint, `GET /api/leads`, so the overview (codes and people) can still
promise it never carries one. Each row shows when, the address, athletes, which
form, and the state of the two emails (the reply to them, the note to Joey).

- **Email not sent** is flagged when either email is `failed`, or `pending` for
  more than two minutes (the server was cut off before it finished). A count
  shows above the table.
- **Resend** (`POST /api/leads/<id>/resend`) sends whichever email is not yet
  `sent`, records the outcome, and shows what was stored. It needs the Resend
  settings in *this* process's environment (`RESEND_API_KEY`,
  `EARLY_ACCESS_FROM`, `EARLY_ACCESS_NOTIFY_TO`, optionally
  `EARLY_ACCESS_REPLY_TO` and `EARLY_ACCESS_ASSET_BASE`; names only, see
  `docs/early-access.md`). Without them the list and Delete still work, and the
  page names what is missing.
- **Delete** (`POST /api/leads/<id>/delete`) removes the row after a
  confirmation naming the address. It is also how an erasure request is done.

**Email templates** is at `/emails` (the button at the top right; through
`tailscale serve` it is `https://<serve-host>:8448/emails`). It renders the real
templates with sample data: the auto-reply (dark only, like the product) and the
notification (light and dark), at desktop or phone width, as the email or its
plain-text part, with the subject and inbox preview line shown. "Replay
animation" reloads the frame to play the hero and fade-up again; "Open in its
own tab" is `/emails/frame/<template>/<light|dark>`. The preview serves the hero
and fonts from the dashboard itself (a closed list under `/emails/assets/`), so
looking at it fetches nothing from the public site. **It has no send button and
no route that sends**; a test fails if the page gains a form or a POST.

The rendered email is framed under its own CSP (inline style, same-origin
images and fonts, no script), in an iframe sandboxed to `allow-same-origin`
with no scripts.

## What it checks on every request

In order, before any route runs:

1. **Host header** must be loopback or `*.ts.net` (or a name in
   `SNB_ADMIN_HOSTS`). This is what stops DNS rebinding: a page on another
   domain that resolves to `127.0.0.1` still sends its own Host. A foreign
   `X-Forwarded-Host` is refused too.
2. **`Tailscale-User-Login`**, always: it must equal `SNB_ADMIN_LOGIN`
   (case-insensitive) or the answer is 403. The variable is mandatory: the
   process exits non-zero with a message if it is unset or empty, and the
   handler refuses to be built without it, so there is no configuration that
   skips the check.

Then, for `POST` only (issue and revoke):

3. `X-SNB-Admin: 1` header (forces a CORS preflight the server never answers).
4. `Content-Type: application/json` (the CSRF-simple types are refused).
5. Same origin: `Origin` must be present and match `Host` (or
   `X-Forwarded-Host`), and `Sec-Fetch-Site`, if sent, must be `same-origin`.
6. Body of at most 4 KB.

Responses never carry an email, phone, preferences, sex, units, avatar,
training data, user id or coach id. The one deliberate exception is
`/api/leads`, which carries the address a person gave the sign-up form, and
nothing else about them (no IP, no user agent: neither is stored). The issue form's coach dropdown is keyed
by an opaque per-process digest of the id, not the id; the server maps the
posted key back through the coaches as they are now, and a key it does not
recognise (a page left open across a restart) is refused as "unknown coach".
Every field is copied by name in
`personOut` / `codeOut`, so a field added to `PersonView` later does not leak
until someone adds it on purpose. A display name that looks like an email
address is replaced with "(name hidden)". Backend errors become a generic 502,
and the log records the error class and Appwrite code, never the message.
Logged codes are masked (`EA-4F******`).

The page is served with a Content-Security-Policy that allows its one inline
script and one inline style by SHA-256 hash and nothing else. A test fails if
the page gains a second script, an event-handler attribute, an `innerHTML` or an
external URL.

### Issue rules

Coach: one of the coaches the page lists, or none. Label: optional, at most 64
characters, no control characters, and no `@` (guidance is a first name or
initials; the row lives in the backups). Expiry: a whole number of days from 1
to 90, default 14.

## One-time Appwrite console step

The gate works by closing public sign-up and creating users from the server with
the API key. Appwrite's "Limit users" cap refuses public account creation and
OAuth sign-up once reached; admin `Users.create` ignores it.

> Appwrite console > the SticksNBoulders project > **Auth** > **Settings** >
> **Limit users** = **1**.

Use 1, never 0: in Appwrite 0 means unlimited, which would leave sign-up wide
open. As of 2026-11-30 the console shows 10 with 4 live users. Set it to 1
(4 would only hold while the cap equals the user count; one account erasure
would then open a public slot).

Consequences to know before flipping it:

- With the cap at 1 and the kill switch **set** (`NEXT_PUBLIC_ACCESS_CODE_GATE=off`),
  nobody can sign up at all (the browser `account.create` is refused). The kill
  switch and the cap do not go together; use the kill switch only after
  restoring the cap.
- Existing accounts are unaffected, including Google and Apple sign-in for them.
  A brand-new Google or Apple user is refused by the cap, which is the intended
  email-and-password-only rule for new accounts.

### Order of switching on

The authoritative list is "Rollout order" in `docs/access-codes.md`. In short:
the gate is on by default, so a deploy turns it on. Apply schema v29 live
**first** (deploying before it makes sign-up fail closed: nobody can create an
account), start this dashboard and issue a test code, run the e2e once, set
Limit users to 1, then deploy with `NEXT_PUBLIC_ACCESS_CODE_GATE` unset.

## Run it by hand

On forge, from a checkout that has the code and a `node_modules`:

```bash
source ~/.nvm/nvm.sh
SNB_ADMIN_LOGIN="your-login@example.com" \
SNB_REASON="issue early-access codes" \
  ~/personal/snb-ops/with-snb-env.sh \
  env NEXT_PUBLIC_APPWRITE_ENDPOINT=http://127.0.0.1:85/v1 npm run snb-admin
```

`with-snb-env.sh` decrypts the API key into this process's environment and logs
the use to `admin-access.log`; the dashboard never prints it. `SNB_ADMIN_LOGIN`
is your Tailscale login (the one `tailscale whois` shows for your device); the
process will not start without it. `with-snb-env.sh` ends in `exec "$@"`
and logs only the command line, so the variable reaches the process and is not
written to `admin-access.log` [Fact: read from `snb-ops/with-snb-env.sh`]. Opening `http://127.0.0.1:8788/` directly through an SSH tunnel gets
a 403, because no `Tailscale-User-Login` header is sent there; use the serve
mapping below.

## systemd unit

Modelled on `snb-backup.service`. Written here, **not installed**. Use a
dedicated checkout rather than a feature worktree so a branch switch cannot
change what the service runs, the same reason `snb-wt/backup-run` exists:

```bash
cd ~/personal/SticksNBoulders
git worktree add --detach ~/personal/snb-wt/admin-run <merged-commit>
ln -s ~/personal/SticksNBoulders/node_modules ~/personal/snb-wt/admin-run/node_modules
```

`/etc/systemd/system/snb-admin.service`:

```ini
[Unit]
Description=SNB early-access dashboard (127.0.0.1:8788, reached through tailscale serve on 8448)
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
User=websprint-server
WorkingDirectory=/home/websprint-server/personal/snb-wt/admin-run
Environment=PATH=/home/websprint-server/.nvm/versions/node/v26.5.1/bin:/usr/local/bin:/usr/bin:/bin
Environment=SNB_REASON=access-code-dashboard-systemd
Environment=SNB_ADMIN_PORT=8788
# Joey's Tailscale login. Required: the service exits at start without it.
Environment=SNB_ADMIN_LOGIN=your-login@example.com
ExecStart=/home/websprint-server/personal/snb-ops/with-snb-env.sh env NEXT_PUBLIC_APPWRITE_ENDPOINT=http://127.0.0.1:85/v1 npm run snb-admin
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

The node path is the one `snb-backup.service` uses today; update both if node is
upgraded. The endpoint override points at the local Appwrite on forge instead of
going out through the public hostname, as the backup does.

To install (when Joey says so): `sudo systemctl daemon-reload`, then
`sudo systemctl enable --now snb-admin`, then `journalctl -u snb-admin -n 20`
should show `snb-admin listening on http://127.0.0.1:8788`.

## tailscale serve

Port 8448 is free (8443 to 8447 and 10000 are taken; check with
`tailscale serve status` first). Written here, **not run**:

```bash
sudo tailscale serve --bg --https=8448 http://127.0.0.1:8788
```

The page is then at `https://websprint-server.tail295dd.ts.net:8448/`, tailnet
only. Drop `sudo` if the operator is set. Confirm it is `(tailnet only)` and not
`(Funnel on)` in `tailscale serve status`; never `tailscale funnel` this port.

## Checking it works

Replace the `your-login@example.com` placeholder with the real login in the
unit before starting it. If the page loads through the serve URL, the header is
being injected and matches. A 403 there means either serve is
not injecting it or the value differs: compare with `tailscale whois <your
tailnet IP>`.

Locally, without Appwrite: `npx tsx admin/ui-check.mts` drives the real pages
(requests, templates, codes) in headless Chromium against an in-memory fake and
writes screenshots to `/tmp/snb-admin-shots`. Its fake mailer records instead of
sending, so it cannot email anyone. The handler tests run with the rest of `npm test`
(`npx vitest run admin/` for just these).

## Unverified

- That `tailscale serve` injects `Tailscale-User-Login` for this mapping. It is
  documented behaviour for tailnet users but has not been observed on forge.
  The check above settles it. The header is defence in depth, not
  authentication: any local process on forge can call the loopback port and
  send whatever header it likes, so the real boundary is who can log in to forge.
- Whether serve rewrites `Host` to the upstream. The handler accepts either
  (`Host` or `X-Forwarded-Host`) for the origin check, so both shapes work; if
  issuing returns 403 through serve but works through an SSH tunnel, add the
  serve hostname to `SNB_ADMIN_HOSTS` and look at the request headers.
- `NoNewPrivileges` with `with-snb-env.sh`'s `docker exec`: expected to work
  because the user is in the `docker` group and no sudo is involved. Drop it if
  the key decrypt fails under systemd.

## Rollback

The dashboard holds no state; rolling it back is removing the way in.

```bash
sudo systemctl disable --now snb-admin
sudo tailscale serve --https=8448 off
sudo rm /etc/systemd/system/snb-admin.service && sudo systemctl daemon-reload
```

Issued codes stay in `access_codes` and expire on their own; nothing needs
cleaning up. Revoke any you do not want live before stopping the service.

To switch the gate off as a whole (the emergency kill switch), in this order:

1. Console: Auth > Settings > **Limit users** back to what it was (10 on
   2026-11-30). 0 means unlimited.
2. Vercel: set `NEXT_PUBLIC_ACCESS_CODE_GATE=off` (exactly that string; any
   other value leaves the gate on) and redeploy.

Cap first, then the kill switch. The other order leaves the old direct sign-up
route refused by the cap while the form has already switched back to using it.
Accounts created through the gate are ordinary accounts and stay.
