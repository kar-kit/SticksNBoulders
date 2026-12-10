# Email media

Product pictures for the emails. Every one is the real app rendered from invented fixture data, so no real athlete, coach, clip or figure appears. Dynamic facts (counts, PR names, week totals) are live HTML text in the email; the pictures sit next to them and say nothing a recipient could contradict.

## The set

`public/email/app/`, served from `https://www.sticksnboulders.co.uk/email/app/`. `manifest.json` lists each file with its size, pixels, display width, suggested alt text, which of the six emails it suits and whether it shows fixture figures. It is generated, not edited. Each still has a 1x and a 2x (`name.png`, `name@2x.png`); give the `<img>` the manifest's `displayWidth`. Stills stay under 80 KB, the animation under 400 KB, and `scripts/email-assets/app-assets.test.ts` fails if a manifest entry is missing, oversize, or a file sits in the folder unlisted.

Outlook for Windows shows only an animation's first frame, so `app-clips-ready.gif` opens on the whole queue.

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
