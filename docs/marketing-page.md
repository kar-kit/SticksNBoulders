# The public page (`/`)

What a stranger sees at the root. Signed-in users and the installed app never see it: `app/root-gate.tsx` redirects them with the table in `lib/auth/mode.ts`.

## Parts

| Piece | File | Notes |
| --- | --- | --- |
| Page | `components/marketing/marketing-page.tsx` | Sections and copy. Claims are limited to shipped features. |
| Hero | `components/marketing/hero.tsx` | Full-viewport first screen with the sign-up form. |
| Motion graphic | `components/marketing/hero-progression.tsx` | Pure SVG and CSS, generated from constants so line, boulder and counter stay in step. The base styles are the finished frame; animation only runs under `prefers-reduced-motion: no-preference`. |
| Device frames | `components/marketing/device-frames.tsx` | Laptop (16:10) and phone (390:844) bodies around real screenshots. |
| Screenshots | `public/marketing/*.webp` | Real screens, invented data. Regenerate with `scripts/marketing-shots` (below). |
| Contact, VAT line, reviewed counts | `lib/marketing/config.ts` | Decisions, not code. No price or athlete cap lives here (see the 2026-12-09 decisions below). |

## Sign-up

`POST /api/request-access` takes `{ email, athletes?, source?, website? }`. `website` is a honeypot: filled means a bot, answered as a success and stored as nothing. Invalid email is 400, over five requests per caller per ten minutes is 429, and no sink configured is 503. The form turns a 503 into an email fallback, so nobody hits a dead end.

**Where leads go.** `POST /api/request-access` stores each request as a row in the server-only Appwrite table `early_access_requests` (schema v32, `permissions: []`, written with the API key), sends the person a confirmation and Joey a notification through Resend, and shows the request in the tailnet-only dashboard. How it works, the env vars, the Resend prerequisites, the runbook to turn it on and the rollback are in `docs/early-access.md`. None of it has run against the live project yet. Without Appwrite configuration the route falls back to the file named by `SNB_LEADS_FILE` (a preview or dev machine, no email), and with neither it answers 503 on purpose, so a public deploy fails loudly instead of losing sign-ups.

Privacy: the form promises the address is used only to reply about access. A privacy policy and a data processing position still need to exist before other coaches use the product (Build Plan section 14).

## Screenshots

`node scripts/marketing-shots/capture.mjs [name...]` on forge, against a running build at `http://127.0.0.1:3101` (override with `SNB_BASE`). Every Appwrite request is answered from `fixtures.mjs`; the script fails if any request is unaccounted for. Coach shots are 1440x900 at 2x, athlete shots 390x844 at 3x. Re-run it when a screen changes, or the page shows an old app.

## Pages (added 2026-11-27)

| Route | File | Purpose |
| --- | --- | --- |
| `/` | `components/marketing/marketing-page.tsx` | Hero, real screens, spreadsheet-vs-here comparison, program/log/review, progression animation, FAQ, sign-up |
| `/about` | `app/about/page.tsx` | Founder and coach story, principles, what is built and what is not |
| `/pricing` | `app/pricing/page.tsx` | Flat price, included, not included, billing state, full FAQ (also FAQPage JSON-LD) |
| `/contact` | `app/contact/page.tsx` | Email, reasons to write, sign-up |
| `/terms`, `/privacy` | `app/terms`, `app/privacy` | DRAFT. Open facts render as `[To confirm: ...]` marks and a banner |

Shared: `page-shell.tsx` (header, footer, phone sticky CTA), `blocks.tsx`, `legal.tsx`, `lib/marketing/{config,faq,nav,seo}.ts`. Photos live in `public/marketing/photos/` (cropped from Joey's Summer Slam shots; the coach photo is a phone snap, replace it). `public/marketing/og.jpg` is the share image (1200x630 JPEG: the dark text panel on the left, a photo on the right in a 579x630 slot after a 5px tan strip). `OG_IMAGE` in `lib/marketing/seo.ts` carries a `?v=` query so social platforms, which cache by URL, refetch it: bump the number whenever the picture changes, then re-scrape on LinkedIn (Post Inspector) and Facebook (Sharing Debugger) if a stale preview matters. v2 (December 2026, Joey's pick) swapped the squat photo for a tight crop of `good-lift.webp` (source crop x175 y140 740x805: raised hands, face and belt; the crew member bottom-left is out, the right-hand person is back-on and cut off at the belt). Standing rule from Joey: no squat photo in any share or SEO role without his say-so; `seo.test.ts` enforces it. The same path is the only image in page metadata; the Organization JSON-LD carries only the icon logo.

### Before the legal pages go live

`LEGAL_REVIEWED` in `lib/marketing/config.ts` is `false`: both pages carry a draft banner and `noindex`, and stay out of the sitemap. Flip it only after a solicitor has read them and every `Gap` is filled; `app/marketing-pages.test.tsx` fails if it is `true` while any `Gap` still renders. The same test fails if copy promises a backup, a full export, encryption at rest, or deletion on demand, because the 2026-11-27 data audit found none of those true. Facts it flagged that need a product decision first: no scheduled database backup and nothing offsite, no in-app account deletion, CSV covers sets and sessions only, billing and the 30-athlete cap are not built.

Decided 2026-11-28 (Joey) and written into the drafts: sole trader (`LEGAL.entityName`), 18 and over confirmed by a tick at sign-up with no date of birth (true once that branch merges), no standing AI-tool access to athlete data with developer debugging access logged (not built: the access log ships before alpha, CODE-17, so the clause carries a `Gap`), and retention of clips 90 days, inactive accounts 24 months, waiting list 12 months, audit logs as now. None of the three deletions is built, so each carries a `Gap` saying enforcement ships after the alpha. Still open: postal address, ICO number, controller/processor split, special category status, transfer mechanisms, server location and Cloud region, the health-data consent record, backups.

## Live screenshots and page rhythm (2026-11-28)

The home page's screenshots move. `components/marketing/live-shots.tsx` draws a layer of overlays (cursor, tap, ring, toast, bar path, rest timer) over each real capture, in the capture's own coordinate space, and `live.tsx` (`Live`) switches the motion on only while the block is on screen.

- Stories: roster (cursor reads down the table, a toast arrives), program (cursor to an RPE cell, then a percent cell that resolves to kg), review (bar path draws as the clip plays, reply sent), athlete phone (Today, tap Start, the logger slides in, a set is logged, a Rep PR lands, the rest timer restarts). The hero and the Log card run the logger story alone.
- Everything is decoration (`aria-hidden`) and sits behind `prefers-reduced-motion: no-preference`. With motion off, or without script, the page is the plain screenshots. A test enforces both.
- Overlay coordinates are capture pixels converted to percentages (laptop 1100x687.5, phone 924x2000). If a screenshot is re-captured with a different layout, re-check the rectangles in `live-shots.tsx` (the roster rows, the program load cells, the review video box, the logger's set 4 row and rest bar).
- The page body is a feature grid (`Features` in `marketing-page.tsx`) instead of four stacked sections: screens bleed off card edges, the comparison is a two-column panel, pricing and FAQ share a row. There is no ticker strip: it read as filler and was removed (2026-11-28).
- `product-frames.tsx` (hand-drawn sample frames) was deleted: nothing used it once the real captures carried the page.

## Hero proof clips (2026-11-28)

The hero's right column is `components/marketing/clip-ramp.tsx`: three real clips from the 16 Nov 2026 squat session (140, 130, 120 kg, week 2; heaviest plays first), each with the coach's comment from `set_comments` word for word and, on the 120, the athlete's own set note. Quotes keep their typos on purpose.

- Source rows: sets `st-6afab1e0003d6b4d4550` (120), `st-6afab49c000f8d1a4cf0` (130), `st-6afab49d0001fe9cd930` (140). Files came from the `set_video_proxies` bucket, trimmed to one rep, 720x1280, H.264, audio stripped (nothing said in a gym ships), in `public/marketing/clips/` with a poster each. About 1 MB per clip.
- Plays muted, one clip at a time, advances on `ended`, pauses off-screen, always has a pause button, and stays still under reduced motion until the visitor presses play. Without script it is the first poster and its comment.
- `REVIEWED` and `REVIEWED_AS_OF` in `lib/marketing/config.ts` are a snapshot of Ruairi's comment count (30, as of 28 November 2026), and the hero prints the date beside the number. Refresh both together from `set_comments` where `author_id` is his profile.
- Needs Ruairi's consent before it goes live: his name, his photo, and these comments. Background gym-goers are small and unidentifiable in the frames used; re-check if the trim points change.
- "Made by a lifter who competes" now uses `squat-bottom.webp` (the founder's meet squat) in a split layout. `squat-wide.webp` and `squat-rack.webp` are unused.

- The founder avatar in the hero proof block is `joey-avatar.webp`, a square crop of the headphones photo (275,950 420px of the 1333x2000 original).

## About page infographics (2026-11-28)

The About page no longer has the four-photo strip. The same photos sit beside the information they match (lockout with the coach's list, bench with the roles diagram, chalk with the build status, pull beside the sign-up), and the paragraphs they replaced are diagrams in `components/marketing/infographics.tsx`:

- `BriefList`: what Ruairi said slows him down, each struck through and answered (three built, "totals and openers before a meet" shown as not built).
- `RoleDiagram`: a sequence diagram. Program goes out, clip and set come back, reply goes out; the software is the middle lifeline; "an AI that writes the program" is struck out.
- `PrincipleCards`: one small scene per principle.
- `StatusBoard`: built versus not built.

Same motion rules as the app screenshots: `Live` starts them when seen, everything animated is behind `prefers-reduced-motion: no-preference`, hidden-until-seen applies only before first view (`data-seen`), and the server markup is the finished still. Keep the diagrams in step with the copy: if a feature ships, move it in `BUILT`/`NOT_YET` and `BRIEF`. `JoinBlock` takes an optional `aside` photo. The founder card on the same page uses `joey-portrait.webp`, a 4:5 crop of the headphones photo.

## Shipping dark: NEXT_PUBLIC_PUBLIC_SITE (2026-11-28)

Production is promoted by fast-forwarding `prod` to `dev`, so everything merged to `dev` goes live on the next promotion. The public site therefore ships behind `NEXT_PUBLIC_PUBLIC_SITE` (`lib/marketing/flag.ts`):

- **Unset (production's setting):** `app/page.tsx` is untouched, so `/` is the old `Landing`. `/about`, `/pricing`, `/contact`, `/terms`, `/privacy`, `/public-home` and `POST /api/request-access` answer 404 (`/terms` and `/privacy` are served if `NEXT_PUBLIC_LEGAL_PAGES` is on; see below). The sitemap is empty and robots.txt carries no rules; those two return 200 with those empty bodies where they used to 404.
- **`on`:** a rewrite in `next.config.ts` serves `/` from `app/public-home/page.tsx` (the public page plus `RootGate`, which still sends anyone with an account, or the installed app, where they belong), and everything above is live.

Why the home page is its own route and not a branch in `app/page.tsx`: `/` is precached by the service worker for every installed athlete, and Next lists every client component reachable from a route in that route's chunks, even behind a dynamic import. A branch (tried first, with a lazy import) hid the page but still added two chunks, about 14 KB gzipped, to `/` for everyone. The rewrite leaves `/` exactly as it was. Measured against plain `dev` built the same way: same root HTML bytes, same 14 assets, +3.8 KB gzipped overall, which is Tailwind's shared stylesheet picking up the marketing classes.

The flag is read at build time (`NEXT_PUBLIC_`, and `rewrites()` runs at build), so turning it on is an env change on the Vercel project plus a redeploy. Do that only when the go-live list is done:

- the leads table and the Resend setup (`docs/early-access.md`; without a table the route returns 503 on Vercel);
- Ruairi's consent for his name, photo and comments;
- the legal fields and the solicitor review (`LEGAL_REVIEWED`);
- a decision on PR #125, an older landing page;
- a check of the installed-PWA cold start and a push tap to `/` with the flag on (`root-gate.test.tsx` covers the redirect rules; nobody has run it on a real device).

The forge preview is built with it on. `app/public-site-flag.test.tsx` holds the "off" half of the promise.

### The legal pages on their own: NEXT_PUBLIC_LEGAL_PAGES (2026-11-28)

The Terms and the Privacy Policy can go live before the marketing site, so the app can link to them from sign-in and Me. `legalPagesOn()` in `lib/marketing/flag.ts` is true when either flag is `on`. Both flags are build-time, like the first.

| | Both unset (production today) | `NEXT_PUBLIC_LEGAL_PAGES=on` only | `NEXT_PUBLIC_PUBLIC_SITE=on` (either way) |
| --- | --- | --- | --- |
| `/` | `app/page.tsx`, the old `Landing` | same | rewritten to `/public-home` |
| `/about`, `/pricing`, `/contact`, `/public-home`, `POST /api/request-access` | 404 | 404 | live |
| `/terms`, `/privacy` | 404 (`notFound`) | live, in `LegalShell` | live, in the marketing `PageShell` |
| Terms · Privacy links on `/sign-in` and `/me` | absent, tree unchanged | shown | shown |
| Legal pages `noindex` | n/a | yes while `LEGAL_REVIEWED` is false | same |
| Sitemap | empty | empty while unreviewed, then the two legal pages | marketing pages, plus the legal pages once reviewed |
| robots.txt | no rules | no rules | full rules |

`LegalShell` (`components/marketing/legal-shell.tsx`) is the wordmark, a "Back to the app" link to `/` (the app's entry, which sends a signed-out visitor to sign-in), and a footer with the two documents. It links to nothing else, because with the public site off every other marketing page 404s; a test fails if a legal-only page links anywhere but `/`, the two documents, its own anchors or mail.

The app-side links are `components/legal/legal-links.tsx`: a server component with plain anchors, so no client chunk. `app/sign-in/page.tsx` and `app/(athlete)/me/page.tsx` branch on the flag at the page level and return their previous tree untouched when it is off, because both pages are in the service worker's precache. Measured on 2026-11-28 against plain `dev` (8245a2c), both built from `git archive` copies at equal-length paths with `next build --webpack` and `SNB_BUILD_ID=measure`, flags unset: `/` 12,242 bytes, `/sign-in` 17,465, `/me` 19,633 on both, and byte-identical once content hashes are masked; the worker's own extraction finds 15 assets on `/` and `check:sw` 41 across the shell pages on both. The root page and layout chunks keep their sizes; the one real change is Tailwind's shared stylesheet, +47 bytes (+5 gzipped). With only the legal flag on, `/` is unchanged, `/sign-in` is 18,149 and `/me` 20,060, and `check:sw` is still 41. On `/me` the links arrive in the RSC payload and render with the panel after hydration, not in the prerendered HTML.

Build at an equal-length path when comparing: building the same commit in a different directory reshuffled chunk splitting enough that the worker's URL extraction cut a stylesheet URL in two at an RSC push boundary and `check:sw` failed (`/log`, `.../css/<hash>` with no `.css`). That is a latent bug in `assetsIn` in `public/sw.js`, not something this change causes, and it can surface on any build.

Turning on the legal pages alone needs: the sign-up tick for 18 and over merged (the text says it exists), the postal address decision, and Joey's read of the drafts. The draft banner and `noindex` stay until `LEGAL_REVIEWED`.

## VAT and the coach testimonial (2026-11-29)

- `VAT_NOTE` in `lib/marketing/config.ts` ("No VAT is added: I am not VAT registered.") is the one source. It renders under the pricing cards (home and `/pricing`), under the hero price strip, in the `/pricing` billing note, in the "Do my athletes pay?" FAQ answer (so in the FAQPage JSON-LD too) and in the About page's closing lead. Meta descriptions are unchanged: the price they quote is the price paid. `app/terms` and `app/privacy` are untouched (legal council). If Joey registers for VAT, change the sentence and the prices together.
- `TESTIMONIAL` in the same file holds Ruairi's quote verbatim ("would of" is his), his attribution and one line stating the connection (he is Joey's coach). Source: his WhatsApp message of 28 Nov 2026; Joey keeps the screenshot. It renders once on the home page (own section after "Made by a lifter who competes") and once on About ("The people"), via `Testimonial` in `blocks.tsx`. `app/marketing-pages.test.tsx` checks the exact text, the quotation marks, the attribution and that it appears once per page.

## Decisions of 2026-12-09 (Joey, relayed by Manager 3)

- **Pricing stays hidden until the public launch.** The real founding offer is not £29 / £39 / 30 athletes. The Terms (Fees) therefore name no price, no founding-price lock and no athlete cap (`app/terms/page.tsx`; a test fails if a figure comes back). The marketing pages and config carry none either (branch `hide-pricing`): they say one price per coach, told in writing before the first charge, you can leave before then at no cost, and athletes never pay. `FOUNDING_PRICE`, `LIST_PRICE` and `ATHLETE_CAP` are gone from config; tests in `app/marketing-pages.test.tsx` and `lib/marketing/copy-claims.test.ts` fail if a pound amount (the Terms' own liability cap excepted, on the Terms only) or an athlete cap comes back. "Founding places" stays only as the waiting-list label. The FAQ no longer says video is included in the price; it points to the Privacy Policy for how long clips are kept (the policy's 90-day deletion is marked not built yet).
- **"Push notification on every clip" stays** (`components/marketing/marketing-page.tsx`). The Terms cover that the notification depends on the athlete's consent.
- **The About page text was approved by Ruairi in person.** [Unverified] beyond Joey's word; no written record yet.

None of the marketing pages was edited for these decisions.
