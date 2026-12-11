# Email media

Product pictures for the emails. Every picture but the drawn clip poster is the real app rendered from invented fixture data, so no real athlete, coach, clip or figure appears. Dynamic facts (counts, PR names, week totals) are live HTML text in the email; the pictures sit next to them and are captioned as an example, so no figure reads as the recipient's own.

## The set

The folder holds 13 real-app stills, the drawn clip poster and one animation: 28 PNGs (each still and the poster at 1x and 2x), 1 GIF, and `manifest.json`.

`public/email/app/`, served from `https://www.sticksnboulders.co.uk/email/app/`. `manifest.json` lists each file with its size, pixels, display width, suggested alt text, which of the eight templates it suits and whether it shows fixture figures. It is generated, not edited. Each still has a 1x and a 2x (`name.png`, `name@2x.png`); give the `<img>` the manifest's `displayWidth`. Stills stay under 80 KB, the animation under 400 KB, and `scripts/email-assets/app-assets.test.ts` fails if a manifest entry is missing, oversize, or a file sits in the folder unlisted.

Outlook for Windows shows only an animation's first frame, so `app-clips-ready.gif` opens on the whole queue.

## Where the pictures are used

Joey's review (2026-12-11): only `coach-athlete-joined` carries an example screenshot (with its caption). Every other email dropped it, and `lib/marketing/email/media.test.ts` fails if another template renders an `appScreenshot` or the example caption. `clips-ready` keeps its generic poster card (a `clipCard` poster, not an `appScreenshot`). The rest of the set stays on disk, with its manifest, for later.

## Using a picture in a template

One block: `appScreenshot({ name: "app-today", href })` from `lib/marketing/email/kit`, `name` being the manifest `name` with no density or extension. The kit reads `manifest.json` itself (`kit/app-images.ts`), so the alt text, the display size and the 2x file are the manifest's and nothing is declared twice. The address is `${ctx.assetDir}/app/<file>`, that is `https://www.sticksnboulders.co.uk/email/app/<file>` when sent; `href` (optional) makes the picture a link to the template's own button address.

What the block does for you, and what a template must not undo:

- A picture with `showsFigures: true` (every one but the poster) always prints "Example from the app, with invented data." under it. Do not put a fixture figure in a template's own words.
- One large picture an email. A poster-backed clip card counts as one.
- Optional slot: `ctx.appImages: false` leaves it out and nothing else changes. The plain-text part never carries it.
- Dark: the app has one theme, so the picture is the same in both. A 1px border in the palette's border slot sets it off from the card in light and dark.
- Coach screens are desktop captures (up to 600 wide). On a phone they shrink to the column, so their small print is small; use them for the coach's desktop emails, not as a way to read a table.

The manifest's `emails` names are the capture script's, not template ids. Where they go:

| Manifest `emails` | Template ids |
| :-- | :-- |
| `access-code-welcome` | `athlete-welcome`, `coach-athlete-joined` |
| `program-updated` | `program-updated` |
| `workout-summary` | `workout-completed` |
| `weekly-summary` | `weekly-summary` |
| `clips-ready` | `clips-ready` |
| `comment` | `coach-commented`, `athlete-replied` |

`lib/marketing/email/media.test.ts` holds every template and sample to the rules above (alt, caption, address, file on disk, one picture, a render that is complete without it). `kit/app-screenshot.test.ts` holds the block. The byte budgets stay in `scripts/email-assets/app-assets.test.ts`.

## Regenerate

```
# on forge, in a worktree, with the dummy values below (nothing real)
NEXT_PUBLIC_APPWRITE_ENDPOINT=https://appwrite.fixture.invalid/v1 \
NEXT_PUBLIC_APPWRITE_PROJECT_ID=snb-fixture NEXT_PUBLIC_APPWRITE_DATABASE_ID=sticksnboulders \
VIDEO_TICKET_SECRET=<any 32+ characters> npx next build
# same variables:  npx next start -p 3201
SNB_BASE=http://127.0.0.1:3201 SNB_APPWRITE_HOST=appwrite.fixture.invalid \
  npx tsx scripts/email-assets/capture-app.mts [shotName ...]
```

New asset: add it to `EMAIL_ASSET_META` in `scripts/email-assets/app-assets.ts` (alt, emails, display width) and a crop in `capture-app.mts`. The script fails on a file with no metadata.

Dark only: the app has one theme. Coach screens are desktop captures, because the coach side is not built for a phone.

## Clip thumbnails

Never a real frame. An inline frame needs a per-clip, per-recipient, unauthenticated image URL, which breaks the no-tracking and no-per-recipient-URL rules and puts health-gated video outside the consent gate. Use `app-clip-poster` and a live-text count, linking into the app. Reasoning and the open legal point: `~/personal/snb-live-notes/w10-media.md` on forge.
