# Consent evidence (UK GDPR)

Behind `NEXT_PUBLIC_CONSENT_FLOW`. With it unset, which is how production runs, nothing on this page exists for anyone: `/welcome`, the athlete and coach shells and Me render exactly what dev did, `POST /api/consent` answers 404, and the service worker precaches the same assets (measured below).

## Joey's decisions (28 Nov 2026)

- SNB is run by a sole trader.
- The service is **18+ only**. A tick, **no date of birth** collected anywhere.
- Consent to health data is a **separate, unticked, withdrawable** choice, never bundled with the Terms. Since 11 Dec 2026 it is also a **required tick at sign-up** (new accounts only); existing accounts are never blocked on it, and withdrawal on Me is unchanged. It is a condition of creating the account, not of keeping it: after a withdrawal the account keeps working and only the health features switch off (`docs/health-consent-gate.md`).

## What is recorded

`lib/legal/versions.ts` holds the current version of each document (an ISO date) and the four kinds:

| Kind | Means | Version | Withdrawable in the app |
|---|---|---|---|
| `terms` | Accepted the Terms | `TERMS_VERSION` | no: closing the account ends it |
| `privacy` | Has read the Privacy Policy | `PRIVACY_VERSION` | no |
| `age18` | Says they are 18 or over | follows `TERMS_VERSION`: the age limit is a term | no |
| `health` | Explicit consent to health data (Art. 9(2)(a)) | `HEALTH_CONSENT_VERSION` | yes, on Me |

`privacy` is notice rather than a consent the lawful basis rests on; it is recorded beside `terms` because both are one tick, and having the date someone was shown the policy is useful evidence. [Inference] The lawful basis for the Terms themselves is contract, not consent. [SME to confirm] with whoever reviews the legal pages (`LEGAL_REVIEWED` in `lib/marketing/config.ts`).

## The table: `consents` (schema v28)

Server-only and **append-only** (`consents`; the health gate adds `health_holds`, see `docs/health-consent-gate.md`): `user_id`, `kind` (enum), `version`, `granted` (false = withdrawal), `source` (`welcome` | `reconsent` | `settings`), `accepted_at` (the server's clock). Index on `user_id`. Each row is stamped `read("user:<user_id>")` and nothing else (`consentPermissions` in `appwrite/documents/policy.ts`): the owner reads their own history straight from Appwrite; no coach ever reads it; no session creates, updates or deletes, the owner included. Nothing updates or deletes a row at all, so the table is the history.

**Current state is the latest row per kind** (`lib/legal/consent.ts`). The route stamps each row at least a millisecond after the user's previous one, so two rows of one kind can never tie on `accepted_at`.

A version bump re-prompts on its own: a grant to an older version no longer `holds`. Bump `TERMS_VERSION` and every account is asked for `terms` and `age18` again; bump `PRIVACY_VERSION` and only `privacy`. A typo fix is not a bump.

## `POST /api/consent`

```
{ source: "welcome" | "reconsent" | "settings",
  consents: [{ kind, version, granted }, ...] }   // 1 to 4, each kind once
```

- The user comes from the JWT (`Authorization: Bearer`), never the body. A `user_id` or `accepted_at` in the body is ignored.
- `version` must equal today's version for that kind, or 400 `stale-version` (the screen tells a stale tab to reload).
- Only `health` may be `granted: false` (400 `not-withdrawable`).
- A `terms` or `privacy` grant without an `age18` grant **in the same request** is 400 `age-required`. Rows are written age first, so a request that dies halfway never leaves a Terms acceptance without the age confirmation.
- A repeated identical grant (same kind, version and answer as the latest row) writes nothing and answers `written: 0`.
- Rate limited: 20 per user per 10 minutes, 60 per address per minute.
- Answers `{ status: "saved", written, state }`, the state being the latest record per kind.

The read helper is `consentStateFor` in `appwrite/documents/consent-admin.ts` for the server and `readMyConsents` in `lib/legal/consent-store.ts` for the browser (one `listRows` on the user's own rows, memoised per page load and keyed by user).

## The screens

All lazy-loaded, behind an inline `process.env.NEXT_PUBLIC_CONSENT_FLOW === "on"` that the bundler folds, so a flag-off build never follows the `import()`. `next.config.ts` defines the variable as `""` when unset; without that Next leaves it undefined, cannot fold it, and the chunks would be built.

**`/welcome`, new accounts** (`components/consent/welcome-consent.tsx`), before coach or athlete:

1. "I am 18 or over" and "I accept the Terms and have read the Privacy Policy", both unticked, both required. Links open in a new tab so the screen survives reading them. One request, `source: welcome`.
2. Health information, on its own screen, unticked: *"Bodyweight, training notes, sick-day notes, your replies on clips, injury or pain you write, and video can reveal health information."* / *"I agree to SNB storing and showing it to my linked coach."* **Required for a new account (Joey, 11 Dec 2026):** there is no Skip, Continue with the box empty shows "Tick the box to create your account." and records nothing, and the hint under the tick (`HEALTH_COPY.required`) says it is required to create an account, why, and that it can be taken back on Me with the rest of the app still working. Only a tick writes a row. This is enforced by the screen only: `POST /api/consent` and the schema are unchanged, so the server cannot tell a new sign-up from an existing account and does not refuse an account that skipped. The re-consent popup below keeps its optional, skippable version of the same step (`HealthStep` without `required`), so no existing account is blocked.
3. *"SNB is in private alpha. Nothing is guaranteed, including backups: export your log if you need your own copy. Your coach sees what you log."* Notice only, nothing recorded.

A reload halfway reads what is recorded and does not ask for it again.

**Re-consent, existing accounts** (`components/consent/consent-gate.tsx`), mounted by `app/(athlete)/providers.tsx` and `app/(coach)/coach-layout-shell.tsx` **beside** the page, not instead of it. Shown once when the user lacks current `terms`, `privacy` and `age18`. Same words as step 1.

- **Never offline.** It shows only while `navigator.onLine` and after the read of the user's own rows succeeded. Going offline with it showing takes it away, so a set can be logged; the `online` event asks again.
- **Cold start and push-tap deep links.** The page underneath is the one that was opened, already mounted with its state. Accepting closes the screen and nothing navigates, so the person stays on the deep-linked route.
- **Never in front of** sign-in, `/welcome`, `/offline` or the legal pages: none of them are inside either layout.
- **The health question, once, after the required step (2026-12-09).** An account that has never answered the health question is offered it on the same dialog once the terms are saved: `components/consent/health-step.tsx` with the `/welcome` wording (`HEALTH_COPY`, no new string, so no version bump), unticked, **Skip** or Continue with the box empty records nothing, a tick writes one `health` row with `source: reconsent`. It is only ever offered in the session in which the terms are being accepted: the gate decides while the terms step is up (`healthStatus` is `never`, not `withdrawn`, `outdated` or `granted`) and holds the decision until the step is answered, because saving the terms would otherwise close the dialog under it. A user who already holds current terms is not shown it by this popup on any later load, and a reload on the health step ends the offer (Me, Privacy and the existing cards remain the route). Someone who withdrew, or whose grant is only to older wording after a `HEALTH_CONSENT` bump, gets today's behaviour: the required step, nothing about health. Going offline on the health step takes the dialog away like any other and it returns once online. A later `TERMS_VERSION` bump re-asks an account that never answered health, as `/welcome` would. The two steps are separate requests, so the Terms are never bundled with the health consent (Art. 7(4)).
- **Fails open** when the read fails (for example before v28 is applied). [Inference] Blocking the log on a read error is worse than asking on the next good connection. Open decision below. To the person, a failed read looks like the app opening as it does with the flag off: no dialog, nothing said. It asks again on the next app open, or the next time the phone goes offline and returns. [Fact] The gate is the app's own: the server does not check consent on a read or a write with the user's own session, so it keeps honest users informed and does not stop a client that skips it (`app/consent-routes.test.tsx` pins what the gate does cover).
- A native `<dialog>` opened with `showModal()`, so the page behind is inert and focus stays inside; Escape does not close it.

**Me, Privacy** (`components/consent/privacy-settings.tsx`): when the Terms and Privacy Policy were accepted, whether 18+ is confirmed, and a switch for health. Withdrawing is one tap with no confirm (Art. 7(3): as easy as giving it), written as a new row with `source: settings`. A grant to older wording shows the switch off with a line saying so.

**The health switch gates bodyweight, notes (including sick-day notes), the athlete's own replies on clips and video (B1).** Off, they cannot be added and the coach cannot see any already stored; the call-in itself (that the athlete called in sick, and the dates) and a coach's own comments are not part of the switch. Nothing is deleted at that moment: after a withdrawal it is held for 90 days and then deleted, or sooner if the athlete chooses "Delete what's held now". For someone who never agreed, or whose consent is outdated, nothing is auto-deleted: it stays hidden from the coach. Joey's plan (2026-12-09), stated to athletes as a plan on the privacy page, the consent screen and the switch copy: for someone who never agreed, delete what is hidden 12 months after it was first hidden, with an email 30 days before; the job is not built (after go-live, before October 2027). The design, what is and is not gated, and the runbook are in `docs/health-consent-gate.md`. It needs schema v30 and `HEALTH_CONSENT_GATE=on` on the Functions as well as this flag; without them the switch records evidence and does nothing else, as it did before.

## Turning it on (runbook)

With the health gate (B1) the order in `docs/health-consent-gate.md` applies instead; the steps below turn on the consent screens alone. That order includes a legal-pages step (5a) that the steps below also need: do not skip it.

1. `npm run appwrite:setup -- --dry-run`, then `npm run appwrite:setup` (adds v28; additive, rewrites nothing).
2. `npm run appwrite:audit` and `npm run appwrite:probe`. Both now cover `consents`.
3. The legal pages must answer at `/terms` and `/privacy` before step 5: set `NEXT_PUBLIC_LEGAL_PAGES=on` on the Vercel project, redeploy, and check both return 200 on the production URL (they show the draft banner while `LEGAL_REVIEWED` is false). Without it the consent screen links to two 404s (`docs/health-consent-gate.md`, step 5a).
4. Build with `NEXT_PUBLIC_CONSENT_FLOW=on`, then `E2E_BASE_URL=... npm run e2e:consent`.
5. Set `NEXT_PUBLIC_CONSENT_FLOW=on` on the Vercel project and redeploy.

Every existing account sees the re-consent screen once, on its next online open.

## Measured: the flag off changes nothing for current users

`next build --webpack`, `SNB_BUILD_ID=measure`, against plain `dev` (8245a2c) built the same way, using the worker's own extraction (`scripts/sw-precache.ts`), 28 Nov 2026:

- `/` HTML 12,249 B and 15 assets on both; every other shell page byte-identical; 41 unique precached assets on both, no new chunk (34 JS chunk files on both).
- What differs: the shared stylesheet +524 B (Tailwind collects the new components' classes), and +35 B of JS (`"consents"` in `SERVER_ONLY_TABLES`, an unused `react` import and a `null` child left by the folded branches). Three shared chunks change hash at the same size.
- Flag on: still 41 precached assets; the screens are three async chunks, never precached.

## Files

| File | What it holds |
|---|---|
| `lib/legal/versions.ts` | Versions, kinds, sources, which kinds are required and withdrawable |
| `lib/legal/consent.ts` | Pure: latest per kind, `holds`, `missingRequired`, `healthStatus`, `changesState` |
| `lib/legal/consent-store.ts` | Browser: read own rows, save through the route, per-load memo |
| `lib/legal/flag.ts` | `consentFlowOn()`, and why the lazy imports read the env inline |
| `appwrite/documents/consent-admin.ts` | Server: validation, idempotency, ordered writes, `consentStateFor` |
| `appwrite/documents/write.ts` | `recordConsent`, the one function that writes the table |
| `app/api/consent/route.ts` | The route |
| `components/consent/` | The three welcome steps, the gate, Me's row, the copy |
| `lib/legal/health-gate.ts`, `health-gate-client.ts`, `health-gate-copy.ts` | B1: what is gated, the browser's check and hook, the words |
| `appwrite/documents/health-sync.ts`, `health-verdict.ts`, `health-gate-fn.ts` | B1: the withdrawal sync, the Function's verdicts |
| `app/api/consent/sync/route.ts` | B1: finish or re-check the sync |
| `scripts/e2e-consent.mts` | The browser round trip (`npm run e2e:consent`) |
