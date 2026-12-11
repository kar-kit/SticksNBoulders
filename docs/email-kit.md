# Email kit

The shared base for transactional emails (the ones the app sends to athletes
and coaches, and the two early-access ones). A template is one file. The
layout, light and dark designs, footer, plain-text part, dashboard preview and
the generic tests come from the kit.

Nothing here sends anything. Wiring a template to a trigger and to Resend is a
separate step (`lib/marketing/email/deliver.ts` and `send.ts` are the sender for
the early-access pair). Previewing is read only: no send button, no network.

## Where things are

| What | Where |
| :-- | :-- |
| Blocks, layout, helpers (import from here only) | `lib/marketing/email/kit/index.ts` |
| One template per file | `lib/marketing/email/templates/<id>.ts` |
| The list of templates | `lib/marketing/email/registry.ts` |
| Every block on one page, with invented data | `templates/kit-gallery.ts` (id `kit-gallery`) |
| Checks every template gets for free | `lib/marketing/email/registry.test.ts` |
| Dashboard preview (Tailscale only) | `admin/emails.html`, `admin/email-previews.ts`, route `/emails` |
| Offline renders and screenshots | `npx tsx scripts/email-assets/render-previews.mts [outDir]` |
| Preview-only pictures (a clip poster) | `admin/email-fixtures/`, served as `/emails/assets/fixtures/<name>` |

## Add a template

1. Write `lib/marketing/email/templates/<id>.ts` and export one definition
   (below). The id is lowercase letters, digits and hyphens: it is part of a
   dashboard URL.
2. Add its import and its entry to `registry.ts`. Put both in file-name order,
   at their own place in the list, not at the end. Two people adding templates
   then touch different lines and git merges them. If it does conflict, keep
   both lines.
3. Write `templates/<id>.test.ts` for what is particular to it: its escaping,
   its subject, the facts its text part states. Use `HOSTILE` and `TEST_CTX`
   from `kit/testing.ts`.
4. Run `npx vitest run lib/marketing/email admin`. The registry test already
   checks your template in every sample and scheme (see "What is checked for
   free"). Open `/emails` on the dashboard, or run the render script, and look
   at light, dark, desktop and phone.

The dashboard, the render script and the registry test all read `registry.ts`.
Nothing else needs to know the template exists.

### The usual shape

```ts
import { button, defineBlockEmail, firstName, headline, paragraph } from "../kit";

interface Data { athleteName: string }

export const myTemplate = defineBlockEmail<Data>({
  id: "my-template",
  title: "My template",
  audience: "athlete",              // "athlete" | "coach" | "prospect" | "owner": groups the dashboard list
  sentTo: "An athlete who ...",     // in words, for the dashboard
  note: "What is particular about it.",
  samples: [
    { id: "default", label: "Default", data: { athleteName: "Sam Example" } },
    { id: "long-name", label: "Long name", data: { athleteName: "Alexandria-Josephine" } },
  ],
  subject: () => "A fixed subject",
  preheader: (d) => `${firstName(d.athleteName, "there")}, the inbox line.`,
  reason: () => "You are getting this because ...",   // first line of the footer
  blocks: (d, ctx) => [
    headline(`Hi ${firstName(d.athleteName, "there")}`),
    paragraph("Body."),
    button({ label: "Open the app", href: `${ctx.appUrl}/today` }),
  ],
});
```

`schemes` defaults to `["light", "dark"]`: the design adapts to the reader's
setting. `["dark"]` is the product's own look, dark only. The manage line is on
kit-wide (see below); `manage: false` leaves it out of one template, for an email
that is not a notification.

A template that needs a layout the kit does not have writes its own `render` and
calls `defineEmail` directly. `templates/auto-reply.ts` and
`templates/notification.ts` do this: they predate the kit and keep their own
layouts, so those files only register them.

## The definition

| Field | Meaning |
| :-- | :-- |
| `id`, `title` | URL-safe id; the button label on the dashboard |
| `audience` | Dashboard group. Order is in `AUDIENCES` (`kit/types.ts`) |
| `sentTo`, `note` | Words for the dashboard: who gets it; what is special |
| `schemes` | `["light","dark"]` (adaptive) or `["dark"]` |
| `samples` | At least one. The first is the dashboard default. A second one makes the "Sample data" switch appear |
| `subject(data)`, `preheader(data)` | See "Subjects and preheaders" |
| `render(data, ctx)` | Returns `{ subject, html, text }`. `defineBlockEmail` builds it from `blocks` |

`ctx` is `{ assetDir, appUrl, appImages?, animations? }`: where fonts and shared images are served from,
the app origin for buttons, an optional switch that leaves the app pictures out, and an optional
switch that drops every animation (`animations: false`, see "Motion"). All come from configuration, never from a
person. In the preview `assetDir` is `/emails/assets` (served by the dashboard)
and `appUrl` is the site.

## Blocks

Each returns a `Block`: one table row and its plain-text twin. A template is a
list of blocks, so it cannot forget the text part. Everything a person typed is
escaped by the block; no block takes HTML.

| Block | Call | Text part |
| :-- | :-- | :-- |
| headline | `headline(text)` | the text |
| paragraph | `paragraph(text, tone?)`, tone `"normal"` (default), `"muted"`, `"small"`. Line breaks kept | the text |
| link paragraph | `linkParagraph({ before, label, href, after? }, tone?)`. A sentence with one inline link | the sentence, with the address spelled out (a mailto shows its label) |
| signoff | `signoff(name, role?)` | name and role |
| button | `button({ label, href })`. Bulletproof table button, square in Outlook | `Label: url` |
| stat tiles | `statTiles([{ label, value, note? }])`, one to four. Four stack on a phone | `Label: value (note)` per line |
| PR badges | `prBadges([{ lift, result, note? }])`. `result` carries its unit | `PR: Squat, 180 kg (note)` |
| summary card | `summaryCard([{ label, value }])` | `Label: value` per line |
| steps | `steps([{ title, body? }])`. Numbered | `1. Title` and indented body |
| clip card | `clipCard({ title, meta?, href, poster? })`. Play badge over a poster; plain dark tile with the badge when there is none | title, meta, `Watch: url` |
| comment bubble | `commentBubble({ author, text, when?, maxLength? })`. Clipped at 400 characters by default | `Author, when:` then quoted lines |
| comment bubbles | `commentBubbles({ author, texts, maxShown?, maxLength? })`. A batch, oldest first: the latest 3 as bubbles, each clipped at 280 characters, then "and N more in the app". Blank entries dropped; an empty batch gives no blocks | as the bubble, per comment |
| week chart | `weekChart({ title?, days: [{ label, value, display?, highlight? }], image? })`, two to seven days. Bars are table cells; `image` swaps in a rendered picture | `Mon 5.4t, Tue 0, ...` |
| image | `image({ src, alt, width, height })`. `alt` is required | `[alt]` |
| app picture | `appScreenshot({ name, href? })`. A real-app capture from `public/email/app` by its manifest name (`"app-today"`). Alt, size and the 2x file come from the manifest; a picture with fixture figures always gets the fixed example caption; `ctx.appImages === false` leaves it out | nothing |
| divider, spacer | `divider()`, `spacer(px?)` | nothing |

An `ImageRef` is `{ asset: "path/under/assetDir.png" }` or `{ url: "https://..." }`.
Addresses go through `safeUrl`: https or mailto, no credentials, no quotes or
spaces. A bad one throws at render, because it is a bug in the template that its
test should catch.

Helpers (same import): `firstName(name, fallback)`, `subjectLine(text)`,
`ukDate(iso)`, `ukTime(iso)`, `safeUrl(url)`, `renderEmail(options)` for a
hand-built block list, `controllerLine()`.

### What the layout adds

A preheader, the brand header (below), your blocks, and a footer with: the `reason`
sentence and the controller line built from `LEGAL` in `lib/marketing/config.ts`,
the same constant the legal pages print. The plain text ends with the same footer
after a `--` line.

**The manage line is live.** The layout renders "You can change which emails you
get in the app. Manage email notifications" in the footer of every kit email, in
the page and the text. `MANAGE_NOTIFICATIONS_LIVE` in `kit/layout.ts` is `true`
since schema v34's preferences landed (PR 1, then PR 2): the Email section in Me,
`email_prefs`, `/api/email-prefs`, and a signed one-click unsubscribe for the
notification kinds. `MANAGE_PATH` is `/me/email`, a page that sends the visitor to
the Email section of Me, Notifications (`/me/notifications#email`; the fragment
cannot be in the email itself: the registry test forbids one in any address. The
older `/me#email` is still sent on to the same place by the Me page, and
`/me#best-lifts` to `/me/stats`, `lib/ui/me-routes.ts`). It is the same address for every recipient, so
the footer link carries no token. A signed-out visitor goes through sign-in first.
Setting the constant to `false` hides the line from every email at once; a
template opts out with `manage: false`. The two early-access emails predate the
kit, keep their own footer and have no manage line. No template's `reason`,
subject or preheader may claim a control (`registry.test.ts`): only the footer
does, once, the same way everywhere.

**The unsubscribe headers.** A notification email also carries RFC 8058
`List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
(`kit/headers.ts`, built from a signed address by `lib/email/unsubscribe-token.ts`).
`UNSUBSCRIBE_TARGET` maps each template to the one switch its link turns off; a
test fails when a notification template is missing from it or a switch has no
template. `athlete-welcome` has no switch of its own, so its target is `all`
(the master switch): it carries the footer link, a one-line disclosure of which
emails come and how to stop them (design G5), and the one-click header, so every
notification email has one.

### Brand header

Every kit email opens with the app's own logo, top left, above the content: the mark
from `public/mark-transparent.png` (the file the marketing site header draws), with the
name "Sticks N Boulders" in live text beside it. The mark is **not redrawn**:
`scripts/email-assets/build-brand.mts` only resizes it into `public/email/brand/snb-mark.png`
(38 by 36) and `snb-mark@2x.png`, and writes `public/email/brand/manifest.json` (size, bytes,
a 20 KB budget each, alt "Sticks N Boulders"). Its background is transparent, so the one file
serves the light and the dark design; the name beside it recolours through the kit's `k-text`
class like any other text. The mark links to the site root (`${ctx.appUrl}/`, https, no query,
the same for everyone). Its alt text says the name, so the live text beside it is marked
`aria-hidden`. The plain-text part starts with the line `Sticks N Boulders`.

It comes from `layout.ts`, so a template does nothing to get it. The two early-access
emails (`templates/auto-reply.ts`, `templates/notification.ts`) predate the kit and keep their
own layouts: the auto-reply carries the mark and name inside its hero GIF, not as a separate
image; the notification to Joey has no picture. Template tests that count the pictures or
addresses a template adds use `withoutLogo(html)` from `kit/testing.ts`, so the header does not count.

## Motion

Each kit email can open with one animated header band, directly under the logo and above the
headline: `motion({ name: "athlete-welcome" })` as the first block. The name is the template's own
id. Eight bands exist (athlete-welcome, coach-athlete-joined, program-updated, weekly-summary,
workout-completed, clips-ready, coach-commented, athlete-replied), drawn by
`scripts/email-assets/motion-scene.ts` and built by `npx tsx scripts/email-assets/build-motion.mts`
(Chromium and ImageMagick, the same pipeline as the early-access hero) into
`public/email/motion/<name>.gif`, `<name>-still.png` and `manifest.json`.

All eight templates wire their band as the first block (`motion({ name: "<template id>" })`).
Two overlap in meaning with a picture further down and are worth a second look: `clips-ready`
(the band's play button, then a poster-backed clip card) and `coach-athlete-joined` (a roster
animation, then the real roster screenshot).

The rules every band keeps, and the tests hold:

- **Generic, shapes only.** No text, no recipient data, no figure. Nothing in a band can
  state a name, a number or a result, so nothing can disagree with the live words under it.
  (The workout band ends on a gold tick, not a "PR" badge: a session need not have a PR. The
  weekly band's bars are decoration with no axis or label.)
- **Frame 1 is the finished scene**, a complete design, because Outlook for Windows shows only
  the first frame. The last frame is pixel-identical to it, so the GIF loops twice more
  (`MOTION_LOOPS`, a finite count) and rests on that frame.
- **528 by 176 CSS pixels** (the card's content width), drawn at 2x so it stays sharp on a phone,
  under the 400 KB animation budget (`ANIMATION_BUDGET_BYTES`; each is far smaller, see the manifest).
  Alt text comes from the manifest.
- **A barbell is loaded the right way round.** Largest plate inside, against the sleeve shoulder, stepping
  down going out, collar outermost, mirrored; and loaded biggest first. `scripts/email-assets/barbell.ts`
  draws every barbell (the athlete-welcome band, the clip poster in `capture-app.mts`, the dashboard's
  `admin/email-fixtures/poster.jpg` via `build-fixture-poster.mts`), and `barbell.test.ts` holds the order in
  every frame.
- **Dark-mode safe.** The band has its own dark ground and a 1px border in the scheme's border
  colour, so it sits on the light and the dark card alike.
- **One animation an email.** The kit allows one large picture, and a band is the animation.
- `ctx.animations === false` sends `<name>-still.png` (frame 1) instead of the GIF: the design
  stays, nothing moves. It is for a send that must not animate. Nothing in the plain-text part.

`npx tsx scripts/email-assets/render-motion-previews.mts [outDir]` renders every band inside
the real layout: frame 1, frame strips, the resting frame, desktop and phone, light and dark.

## The rules

These are the early-access emails' principles (header of `auto-reply.ts`), kept.

- **Worst client first.** Nested tables, inline styles, `bgcolor`, a ghost table
  so Outlook for Windows gets 600px, a fluid max-width elsewhere. No flex, grid,
  float or positioning. The light design works with the `<style>` block dropped.
- **Light and dark.** Light colours are inline. Dark is a class override in a
  `<style>` block (`prefers-color-scheme: dark`, plus `[data-ogsc]`/`[data-ogsb]`
  for Outlook.com). Gmail and Yahoo ignore both and show light. Dark-only
  templates have the dark colours inline. A block colours itself only through
  palette slots (`kit/theme.ts`) and their classes; `kit.test.ts` checks it.
- **No tracking.** No pixel, no script, no per-recipient URL. An address in an
  email is the same for everyone, with one exception: a button never carries a
  per-recipient token or an email address, but a stable athlete id in a
  coach-side path (`/coach/athletes/<id>`, design row 3) is allowed. It is an id
  the coach already sees in the app, not a token, and a test pins that the link
  has no query string or fragment. The one-clip link in `clips-ready` (design D2,
  `coachClipPath`) is the other: the same athlete id plus the set id in a `?clip=`
  query, the same address for every coach of that athlete, and the only query a
  test allows. The web fonts are not the only asset requests: the app
  pictures and animations (`public/email/app`) are fetched too, each from one address
  for all recipients. [Inference] Joey should confirm this rule when he
  answers G5, which relaxes the same principle for the signed unsubscribe link.
- **Images are slots with alt text.** A clip poster is decoration (the title
  carries the meaning) and must be a stable, public address with no token. With
  none, the tile still shows.
- **App pictures** (`appScreenshot`, from `public/email/app`, see
  `docs/email-media.md`): **only `coach-athlete-joined` uses one** (Joey's review, 2026-12-11: the other emails dropped the "Example from the app" picture and caption; `media.test.ts` fails if any other template renders an app picture or that caption). The kit block and manifest stay for it. the real UI over invented data, never a real athlete,
  coach or clip frame. One large picture an email, counting a poster-backed clip
  card. The picture is declared by its manifest name only: the alt text, the size
  and the 2x file are read from `manifest.json` (`kit/app-images.ts`), so a template
  cannot mistype them. Any picture with `showsFigures` gets the fixed caption
  "Example from the app, with invented data." that no template can change, because a
  fixture figure beside live text must never read as the recipient's own result. The
  address is `${ctx.assetDir}/app/<file>`: https, the same for everyone, no query or
  token. The picture is an optional slot: set `ctx.appImages` to false (a send before
  the files are deployed) and every email renders without it, with an identical
  plain-text part, which never carries a picture. `media.test.ts` runs these checks
  on every template and sample.
- **Escape everything a person typed.** The blocks do. A name in a subject or
  preheader goes through `firstName` and `subjectLine`.
- **Words.** British spelling, plain direct voice, no em or en dashes anywhere
  (use a comma, colon or full stop; "to" for ranges), none of the banned words
  (the list is in `registry.test.ts`). Athlete and coach screens say "Not
  training", never "Sick".

### Subjects and preheaders

Fixed words and, at most, a first name. **Never** put a comment, a sick-day (not
training) note, a bodyweight or any health value in a subject or preheader: they
show on lock screens, banners and shared devices. The same goes for the first
line of the body that a client may use as a preview. `subjectLine` keeps a
subject to one line of at most 100 characters without angle brackets or control
characters; it cannot know what you put in it.

### The two comment emails show the text

**G1 decided by Joey 2026-12-11: comment text IS shown in both comment emails (coach comment to athlete, athlete reply to coach); subjects and preheaders stay text-free. Gates before any send: privacy page and consent wording must say comment text goes to Resend (Mackey), producer sends 7a only when consent held or gate off.**

`coach-commented` takes `comments: string[]` and `athlete-replied` takes `replies: string[]`: the batch's new texts from the other person, oldest first, one to n. The count in the headline and subject is derived from the array, so a producer passes the whole batch (the 15-minute window keeps it small), not a capped slice. Both show the latest three in quoted bubbles (`commentBubbles`), each clipped at 280 characters with an ellipsis (three full stops), then "and N more in the app". Line breaks are kept; the text is escaped and never turned into a link. The old `snippet` option and its sample are gone: the text is the default.

**Reply text is the athlete's health-gated data (design B2 row 7a), and the `athlete-replied` template CANNOT check consent.** It renders whatever `replies` it is given. The future producer must supply `replies` only when consent is held or the gate is off, and send nothing at all otherwise. An empty array is not a way to withhold: the email would still announce a reply. The same sentence is in the template's header comment and its dashboard note, and a test pins both.

The subject, the preheader and the hidden preview line stay fixed words plus a first name. Tests feed a sentinel and a hostile string through both and check they never appear there.

## What is checked for free

`registry.test.ts` runs for every template, sample and scheme it declares:
a one-line subject of at most 100 characters; the declared preheader in the page;
`prefers-color-scheme` present exactly when light and dark are both declared; no
script, form, link tag, import, pixel or `track`; every address https or mailto,
on our asset directory or app origin, with no personal query key; every image on
our own origins; a font on every paragraph and heading; no em or en dash, banned
word, American spelling or "Sick" in the page, text, subject and preheader; a
plain-text part with no markup and no line of words over 72 characters (a long
address on its own line is kept whole); and a clean render
through the preview.

`kit/brand-motion.test.ts` covers the brand header (the logo is the first picture, linked
to the site root, plain text starts with the name) in every kit template and sample, and the
motion bands (files exist and sit in budget, a finite loop count, alt text, no token in any
address, `animations: false` sends the still, at most one band, under the logo and above the
headline). `scripts/email-assets/motion-scene.test.ts` checks the scenes draw without bad
numbers and carry no text.

`kit.test.ts` covers the kit itself: contrast of both palettes, escaping in every
block, the palette-class rule, the layout's meta tags, footer and text.

Add your own tests for: your fields under `HOSTILE` (the output must have the
same tags as for a harmless value), the exact subject, and the facts in the text
part.

## Previews

- Dashboard (tailnet only): `/emails`. Templates are grouped by audience. Colour,
  width (desktop 760, phone 375), plain-text view, and a sample switch when a
  template has more than one sample. The URLs are
  `/emails/frame/<id>/<light|dark>[/<sample>]` and `/emails/text/<id>[/<sample>]`.
- Offline: `npx tsx scripts/email-assets/render-previews.mts [outDir]` writes the
  HTML, text, desktop and phone screenshots (light and dark where declared) and
  an Outlook-for-Windows approximation for every template and sample, plus an
  `index.html`. Needs Playwright's Chromium and ImageMagick; installs nothing.
- Browser check of the dashboard page: `npx tsx admin/ui-check.mts`.

## Gates before wiring or sending

None of these is done on this branch. The templates are renderers and nothing
more.

- **The support address is a placeholder.** The welcome prints `CONTACT_EMAIL`
  from `lib/marketing/config.ts`, which is Joey's personal address and carries a
  `TODO(Joey)` to swap in a project address. **Pre-send gate:** create a monitored
  project-domain address and change the constant once, so the footer, the legal
  pages and the welcome move together. Until then no template may be sent to a
  real recipient (Mackey 6, Kyle Tier C 13). Left untouched here on purpose.
- **Manage notifications** is on (above), backed by the Email page and `/unsubscribe`.
  Both depend on schema v34, which is not applied: until it is, `/unsubscribe` and
  saving a switch answer 503 and nothing sends (the flusher's live switch is off).
- **Comment text in email (G1).** The privacy page and the consent wording must say comment text goes to Resend (Mackey) before any comment email is sent. The 7a producer sends only when consent is held or the gate is off.
- **Consent.** A pure send, degrade or skip function and a consent-cleared input
  type for the gated kinds belong in the wiring PR (Mackey 3).
- **Resend, the privacy page, a verified sender domain, Reply-To, and Resend's own
  open and click tracking** are all open (see the PR descriptions and the council
  reports). [Unverified: Resend open and click tracking is not checked in the
  console]. No email makes a "no tracking" claim to a recipient before then.

## Not verified

None of this has been opened in a real mail client. Chromium renders the
previews, and it reads every feature used. [Unverified] until a test message is
opened in Apple Mail, Gmail (web and app) and Outlook for Windows. That includes
the animated bands: GIF support differs by client (Outlook for Windows shows frame 1 only, and
some clients ignore the loop count). The clip
card's poster is a background image, so Outlook for Windows shows the dark tile
and the play badge without the picture; that is by design.

## The access-code sign-up emails: what the system knows

Two templates exist for early-access sign-up, **not wired to anything**:
`athlete-welcome` (to the athlete) and `coach-athlete-joined` (to the coach the
code was issued under). Where the trigger belongs, and what it has in hand:

- **The trigger.** `performSignup` in `app/api/signup/signup.ts`, after the
  result is `created`. At that moment the route has, in memory: the normalised
  code, the athlete's email address (as typed, normalised), the display name they
  chose (required, NFKC-folded, no `@`), the new user id, the claimed code's
  `coachId` (or null), and whether linking worked (`linked`, `linkStatus`).
  Sending must not fail the sign-up: the account and the claim are already real,
  so a send error is logged and swallowed, never turned into a 500.
- **The `access_codes` row** (`appwrite/documents/access-code-admin.ts`) holds:
  `coach_id` (null if the code links nobody), `label` (the issuer's note, a first
  name or initials, never an email), `created_at`, `expires_at`, `status`
  (`active` or `revoked`), `uses`, `claimed_by` (user id) and `claimed_at`. There
  is no "issued by" column: Joey is the only issuer, from the dashboard.
- **Not stored on the code:** the athlete's email and name (they live on the
  Appwrite account and profile), and the coach's name and email (the account
  and profile of `coach_id`; the dashboard already resolves a coach name).
- **"Codes left"** is not a stored quota. It is derivable: the number of rows
  with this `coach_id` that `deriveAccessStatus` calls active (unclaimed,
  unexpired, not revoked). [Inference] it counts codes Joey has issued under the
  coach, not an allowance the coach has. **The coach email no longer shows it**
  (council review, Wendy 8). Reinstating it would mean wording it "Unused codes
  under your name: N" and a decision by Joey.
- **Privacy.** The `label` is Joey's note and can name someone other than the
  person who redeemed it. No coach can read access codes today (`permissions: []`),
  so showing the label in the coach's email would be a new disclosure of Joey's own
  note. **The coach email no longer shows it** (Mackey 2). Reinstating it needs
  Mackey's conditions: Joey decides labels are written for the coach's eyes, the
  dashboard field is relabelled, and the email copy goes in the DSAR note.
  [SME to confirm]
- **Only a linked athlete is announced.** Design row 1a sends the coach email only
  when the link status is `linked`. `linked-not-visible` (the coach sees nothing yet)
  and any failed link send nothing, so the template has no "link did not complete"
  variant. Joey learns of a failed link from the signup log. [Unverified: whether he
  wants an alert to himself when a code redeems without a link; that is a note to
  him, not an email to the coach.]
- **The welcome's coach line.** "You are linked to <coach>, so they can see the
  sessions you log" is true only for `linked` and `already-linked`, so the template
  takes the link status and shows it for those two. The same goes for "Today shows
  what is planned for you", which needs a coach.
- **Sending needs** the coach's email address, which is on the coach's account
  (admin `Users.get`), not on anything the route holds. The athlete's address is
  in hand. Sending uses `deliver.ts` and Resend, which this branch does not touch.
