# Email producers (notify Function)

The half of the email design that PLANS emails from database events: finished workouts (3), clips ready (5), a coach's comment (6, 7b) and an athlete's reply (7a). It sends nothing. It writes `email_outbox` rows (ids and timings, see `docs/email-notifications.md`) and the flusher does the rest.

## Where it lives

| Piece | File |
| :-- | :-- |
| Which events can become an email (pure) | `lib/push/email-event.ts`, `classifyEmailEvent`, beside `classifyEvent` |
| The B2 consent table (pure) | `lib/email/consent-policy.ts` (`b2Rule`, `consentState`, `decide`), shared with the flusher, not copied |
| The producer | `lib/email/producers/produce.ts`, `produceEmails` |
| The write | `lib/email/producers/enqueue.ts` over `createEmailOutboxRow` |
| The wiring | `functions/notify/src/main.ts`, `appwrite/functions/index.ts` |

## Off by default

`EMAIL_PRODUCERS=on` in the deploying shell turns it on, as `HEALTH_CONSENT_GATE=on` does for the gate. `npm run appwrite:functions` then does two things: it writes the variable, and it adds the one new subscription, a session being UPDATED, in both spellings. Unset, nothing changes: no sessions subscription, no variable, no outbox read or write. `off` writes the variable as `off` and drops the subscription again.

The Function needs no new scope and no secret. It reads no address and holds no Resend key. Push and email are independent inside one execution: push being unconfigured, or either failing, leaves the other running, and neither can fail the execution (a failed execution takes validate-row down, `docs/appwrite-events.md`). A missing outbox table (v34 not applied yet) is logged and answered 200.

`NOTIFY_DRY_RUN=true` plans and writes nothing, for email as for push.

## What each event does

| Event | Recipient | Batching | Consent at enqueue |
| :-- | :-- | :-- | :-- |
| Session updated with `finished_at` set (3) | each active coach | one row per session per coach, ever (`seq` 1, due in 10 minutes). Later updates to the session are a 409 | none: it degrades at flush, it is not dropped |
| Set gains a clip (5) | each active coach | one window per workout per coach, due 10 minutes after the first clip | withheld stops it; unknown or an undeclared gate is planned and the flusher decides |
| Coach comments (6, 7b) | the athlete | one window per set thread per recipient, due 15 minutes after the first comment | an opening comment (6) degrades, so none: the flusher drops the text when consent is not open. A coach's reply (7b) is gated like 7a: withheld stops it; unknown or an undeclared gate is planned and the flusher decides |
| Athlete replies (7a) | each active coach | as above | withheld stops it; unknown or an undeclared gate is planned and the flusher decides |

A window is the newest `email_outbox` row for (kind, subject, recipient). If it is `pending` the window is open and nothing is written. Otherwise the next item opens `seq + 1`, whose `since` is the previous window's `cutoff` (so an item sits in exactly one window), or one millisecond before the item when there is none. The flusher reads a window as `(since, cutoff]`, so the opener must sit inside it.

## Guards, in the order they run

- Forged rows: `isAuthentic` on the session, set or comment, as `classifyEvent` does. validate-row deletes a forged row within seconds and an email must not go first.
- A session finished more than 24 hours ago is not a finish. Every later update to a finished session fires the same event (a rename, a History edit, totals recomputed), so without a limit the first edit after this ships would email a coach about an old workout. [Inference] 24 hours covers a session finished offline and synced the next day; the design is silent, so this is a proposal.
- A comment must be on a set that exists and belongs to the `athlete_id` it names. validate-row checks who wrote a comment, not whose set it claims to be on.
- A coach's comment needs an ACTIVE link between that author and that athlete, read now, so a revoked coach's late comment sends nothing.
- A recipient is never the author, whatever the link table says. A self-coached athlete is linked to themselves and `recipientsFor` drops them.
- Consent (5 and 7a), through the flusher's own `decide` in `lib/email/consent-policy.ts`. Only a WITHHELD athlete stops a row, since a row is ids and timings with nothing to leak. An unreadable answer or an undeclared gate is planned, and the flusher defers it and sends nothing unless the read comes good, so a transient failure loses no email and sends none it should not.

## What the flusher still owns

It re-checks everything at send time: preferences (`wants`), the link, and consent through `decide`, which for a withdrawal inside a window is the check that matters. The producer's consent step is an early stop, not the decision. Comment text, the clip list and the clip count for email 3 are fetched by the flusher's content port when it builds.

Window bounds: the flusher reads a thread or clip window as `(since, cutoff]`. The producer sets `since` to the previous window's `cutoff`, else one millisecond before the opener. The content port should write `cutoff` in the same update as the claim, or clamp a new window's `since` to the previous window's `cutoff`, so a comment landing between the two cannot appear in two emails.
