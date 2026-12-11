# Early-access requests and their two emails

The public page's sign-up (`POST /api/request-access`) stores each request in the
app's own Appwrite database, sends the person a confirmation, tells Joey, and
shows the request in the tailnet-only dashboard. This page is the operator's
view: how it works, what to set, how to switch it on, how to switch it off.

Status on 2026-12-09: built and tested against in-memory fakes. **Nothing here
has run against the live Appwrite project or against Resend.** The schema is not
applied, no Resend domain has been verified for this, and no email has been sent.
Everything under "Unverified" below is exactly what the runbook's checks settle.

## How it works

1. The form posts `{ email, athletes?, source?, website? }`. The route checks the
   origin, size and shape, drops a filled honeypot silently, applies the
   per-caller limit (5 in 10 minutes, in memory), then the **hourly cap**
   (default 60, counted in the database, `EARLY_ACCESS_HOURLY_CAP` to change).
   The in-memory limiter only holds inside one server instance, and Vercel runs
   several, so the database count is what actually bounds a flood. [Inference:
   from how serverless instances isolate memory; not measured.]
2. The request becomes one row in `early_access_requests`. The row id is derived
   from the address (`ea_` plus a SHA-256 prefix), so a second request from the
   same address hits a conflict: no second row, and no second email. The reply
   is identical for a new and a repeated address, in body and in timing, so the
   form cannot be used to ask whether someone is on the list.
3. After the response (`after()` from `next/server`), two emails go out through
   Resend's REST API: a confirmation to the person (`lib/marketing/email/auto-reply.ts`)
   and a notification to `EARLY_ACCESS_NOTIFY_TO` (`notification.ts`). The person
   is never kept waiting on the provider and is never shown a provider message.
4. Each email's outcome is written back to the row: `pending`, `sent` or `failed`,
   when, a short failure class (never a provider message, which can quote the
   address) and the attempt count. A failed or stuck send is flagged **email not
   sent** in the dashboard with a **Resend** button. A lead is never lost to an
   email failure.
5. The dashboard (`npm run snb-admin`, see `docs/access-code-dashboard.md`) lists
   requests, flags unsent emails, resends, deletes, and previews both templates.

What is stored per request: the address (trimmed, lower-cased), the optional
athlete band, which form sent it, when, the consent wording version and the exact
words the form showed, and the email state above. **Not stored: IP address, user
agent, referrer, name.** What is never sent: a tracking pixel, a per-recipient
link, or anything a person typed other than the address (the notification
escapes every field; `lib/marketing/email/escape.ts`). That rule is for these two
emails. The notification emails built later (`docs/email-notifications.md`) relax
it for one thing only: a signed, per-recipient one-click unsubscribe address
(RFC 8058). It is not a tracking address: nothing is written per email, nothing
redirects, and the only write it can cause is the unsubscribe itself.

Where a request goes if there is no Appwrite configuration (a preview or a dev
machine): the file named by `SNB_LEADS_FILE`, with no email, because there is no
row to carry an email state. With neither, the route answers 503 on purpose, so a
deploy without a store fails loudly instead of swallowing sign-ups, and the form
turns that into an email-us fallback.

## Environment variables (names only)

| Name | Where | Required | What it is |
| :---- | :---- | :---- | :---- |
| `RESEND_API_KEY` | Vercel env (app) **and** the dashboard process env | for any email | A Resend **send-only** key. Server only, never `NEXT_PUBLIC_`. Use a separate key from the one Appwrite's SMTP uses, so each can be rotated alone. |
| `EARLY_ACCESS_FROM` | same | for any email | `Sticks N Boulders <hello@your-verified-domain>` or a bare address. Its domain must be verified in Resend. |
| `EARLY_ACCESS_NOTIFY_TO` | same | for any email | Where the notification to Joey goes. |
| `EARLY_ACCESS_REPLY_TO` | same | no | Where replies to the confirmation go. Defaults to `CONTACT_EMAIL` in `lib/marketing/config.ts`. |
| `EARLY_ACCESS_ASSET_BASE` | same | no | The https origin the hero and fonts are fetched from by the reader's mail client. Defaults to `SITE_URL`, so `<origin>/email/hero.gif`. |
| `EARLY_ACCESS_HOURLY_CAP` | Vercel env | no | Requests per hour across all instances. Default 60, 1 to 10000. |
| `SNB_LEADS_FILE` | dev or preview only | no | The file fallback. Leave unset on Vercel. |
| `SNB_ADMIN_LEAD_LIMIT` | dashboard process | no | Newest N requests listed. Default 200, at most 500. |

The route reads the first five on every request, so a bad value is a log line
naming the variable (never its value) and requests are still stored without
emails. The dashboard reads the same names from its own process environment,
which is separate from Vercel's: **Resend from the dashboard needs the first
three set there too.** Without them the list and Delete still work and Resend
says which are missing. How they reach that process (the Appwrite key comes
through `~/personal/snb-ops/with-snb-env.sh`; whether the Resend key should do the
same or live in a root-owned `EnvironmentFile`) is Joey's call and is not
decided here. [Unverified: what `with-snb-env.sh` can carry.]

## Resend prerequisites

1. **A verified sending domain.** Resend's shared test sender only delivers to
   the Resend account's own address (`docs/appwrite-smtp.md` section 1 has the
   same warning and the same steps). Add the domain in Resend, publish the SPF,
   DKIM and return-path records it shows, and wait for it to go green. Without
   this the confirmation silently reaches nobody while the dashboard shows a
   send. [Unverified: whether the domain `docs/appwrite-smtp.md` set up is
   verified, and whether it is the one `EARLY_ACCESS_FROM` will use. Check
   Resend, Domains.]
2. **DMARC** on that domain, at least `p=none` with a reporting address, so a
   mailbox provider has a policy to read. [Inference: bulk-sender rules at
   Gmail and Yahoo expect it; a one-off confirmation is lower risk but costs
   nothing to cover. SME to confirm if this domain will ever send volume.]
3. **Tracking off.** The templates carry no pixel and no wrapped links, but Resend
   can add its own open and click tracking per domain. Confirm both are off in
   Resend, Domains, for this domain. [Unverified: the default for this account.]
4. **A send-only API key**, named for this use (see the table).
5. **Resend's plan limits.** [Unverified: the daily and monthly sending limit on
   the current plan. At the 60 an hour cap the app can ask for two emails per
   request, so 120 an hour at worst.]
6. **Resend as a processor and where it keeps data.** [Inference] Resend keeps a
   log of what it sent, including the recipient. That is a copy of an address outside our
   database; erasure of a request does not remove it. See
   `docs/early-access-privacy-wording.md`. [Unverified: Resend's log retention
   on this plan and whether it can be shortened.]

## Runbook: turn it on

Do these in order. None has been done.

1. **Resend.** Verify the domain, add DMARC, confirm tracking is off, create the
   send-only key (above).
2. **Schema.** From a machine with the Appwrite env (forge, through the ops
   wrapper), read the plan first:
   `npm run appwrite:setup -- --dry-run`. It should propose one new table,
   `early_access_requests`, at schema version 32, and change nothing existing. If it
   proposes anything else, stop. Then apply: `npm run appwrite:setup`. Then
   `npm run appwrite:audit`, which must pass with the new table covered.
   [Unverified: the dry run and the apply against the live project. Everything
   here is tested against an in-memory fake, not Appwrite itself.]
3. **App env.** In Vercel (preview first), set the first five names in the table.
   `NEXT_PUBLIC_PUBLIC_SITE=on` is a separate decision (`docs/marketing-page.md`);
   with it unset the route answers 404, which is safe.
4. **Redeploy** the environment you changed.
5. **Try it on a preview** with an address you own: submit the form. Expect the
   page to say it is stored, the confirmation in your inbox within a minute, the
   notification in `EARLY_ACCESS_NOTIFY_TO`, and one row in the dashboard showing
   both `sent`. Submit the same address again: no second email, no second row,
   same message on the page. View the real email in the clients you care about
   (below).
6. **Dashboard.** Set the Resend names in the dashboard's environment, restart
   `snb-admin`, open the dashboard and check the Requests section. Use Email
   templates to look at both emails, desktop and phone.
7. **Failure drill.** On the preview, unset `RESEND_API_KEY`, submit a new
   address, and confirm the dashboard flags it **email not sent**. Restore the
   key and press Resend; both emails should arrive and the flag should clear.
8. **Production.** Repeat 3 and 4 for production when the site goes on.

Do not send a test through the dashboard's preview: it has no send route, on
purpose. The only real sends are the public form and Resend.

## Retention and erasure

The draft privacy policy says the waiting list is kept until founding places have
opened and the person has been invited, or 12 months, whichever is first
(`app/privacy/page.tsx`, with a Gap: automatic deletion is not built). So:

- **Erasure or "take me off the list":** the dashboard's **Delete** removes the
  row. The same address then also sits in three other places that Delete does not
  reach: Joey's mailbox (the notification), the person's own reply thread, and
  Resend's send log. Clear the first on request and check the third.
- **12 months:** nothing deletes automatically. Until that is built, review the
  list by hand; the dashboard shows when each request arrived.
- **Backups:** [Inference] the table is in the nightly backup like the others
  (`docs/backups.md`; not checked), so a deleted row survives there until the
  backup ages out.
  `scripts/dsar/scope.ts` and `appwrite/audit` know the table so the access and
  erasure tooling does not silently miss it. [Unverified: neither has been run
  with a real row in this table.]

## Rollback

1. Stop emails without losing requests: unset `RESEND_API_KEY` in Vercel and
   redeploy. Requests still store; each new one is flagged *email not sent* and
   can be resent later.
2. Stop the form: `NEXT_PUBLIC_PUBLIC_SITE` unset and redeploy. The route answers
   404.
3. Remove the table: in the Appwrite console, and only after exporting the rows
   you want, because it holds people's addresses. The table is additive and
   nothing else reads it, so leaving it in place costs nothing.

## What each client shows (auto-reply)

Support facts are from caniemail.com's public data (last updated 2026-09-16, read
2026-12-09). The reading of them is an [Inference]; none of it has been tried in a
real client. [Unverified: send the auto-reply to an Apple Mail, a Gmail and an
Outlook for Windows account. The preview folder's Chromium renders show the best
case only.]

| Client | What they get | Basis |
| :---- | :---- | :---- |
| Apple Mail (macOS, iOS), Samsung Email, Thunderbird | The animated hero, the Archivo and IBM Plex Mono web fonts, and the fade-up of the text blocks (off under reduced motion) | [Fact] GIF, `@font-face`, `@keyframes` and `prefers-reduced-motion` all supported |
| Gmail (web, apps), Outlook.com and new Outlook, Outlook for Mac, iOS, Android | The animated hero in fallback fonts (Helvetica or Arial), no fade-up | [Fact] GIF supported; `@font-face` and `@keyframes` not. [Inference] hero only |
| Yahoo and AOL, desktop web | The fade-up as well, in fallback fonts | [Inference] `@keyframes` listed as supported there, from 2021 data |
| Yahoo and AOL, mobile apps | Hero only | [Fact] `@keyframes` not supported |
| Outlook for Windows (classic) | The finished first frame, held still; Arial; square corners; 600px held by a table. With a Microsoft 365 account the GIF may play three times, then stop | [Fact] GIF partial (no animation, or three plays), `border-radius` not supported. [Inference] frame 0 is the finished scene, so nothing is lost |
| Images off, screen readers, plain-text only | Live-text heading, body and button; alt text on the hero; a full plain-text part | [Fact] the template and its tests; [Unverified] in a real client |

The brand lettering (wordmark, the 233 kg figure) is drawn inside the GIF in the
brand typefaces, so it is correct in every client that shows the image, whatever
the text fonts do. Colour is dark only, like the product: the notification is the
one email that follows the reader's light or dark setting. Gmail and Yahoo do not
read `prefers-color-scheme`, so they show its light version. [Fact] caniemail.

## The hero and the fonts

- `public/email/hero.gif` is built by
  `npx tsx scripts/email-assets/build-hero.mts` (needs Playwright's Chromium and
  ImageMagick `convert`; installs nothing). Frame 0 is the finished scene.
  Rebuild after changing the scene in `scripts/email-assets/hero-scene.ts`; its
  test pins the frame timing and the final state.
- `public/email/fonts/` holds Archivo (variable) and IBM Plex Mono 500 as WOFF2,
  served from our own domain, so no font service sees the reader. They are the
  families the app already loads through `next/font/google`, both published under
  the SIL Open Font Licence 1.1, which permits redistributing the files. [Unverified:
  the exact files' provenance and licence text were not recorded when they were
  added; check them against the upstream releases and add the licence file next to
  them if you want it in the repo.]
- `npx tsx scripts/email-assets/render-previews.mts [dir]` writes both emails, the
  plain-text parts, desktop and phone screenshots (light and dark where the
  template has both), the hero's first frame and a frame strip, and an
  approximation of Outlook for Windows, to `dir` (default
  `~/personal/snb-live-notes/w7-previews`). It sends nothing.

## Decisions waiting on Joey

- **Single or double opt-in.** The sign-up sends a confirmation but does not
  require a click to confirm the address, so anyone can enter someone else's
  address and that person gets one email (never a second: the row blocks it). That
  is the standard single opt-in with a removal route in the email. Double opt-in
  (a confirm link) is stricter and costs a per-recipient link and a second state.
  Recommendation: keep single, because the email is one message that asks nothing.
- **Voice.** The auto-reply is signed "Joey" and written in the first person
  singular in places and "we" in others, to match the form's wording. Pick one.
- **The 60 an hour cap** and the **12 month retention**.
- **The privacy wording** in `docs/early-access-privacy-wording.md`, which is a
  proposal for Mr. Mackey and not applied anywhere.
