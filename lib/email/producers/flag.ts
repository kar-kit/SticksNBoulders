/**
 * Whether the producers write outbox rows at all.
 *
 * Off by default. With it off the signup and program routes behave exactly as
 * they did before email existed: no table is touched, so a production database
 * that has not had schema v34 applied sees no failed write and no log line.
 * It is a separate switch from EMAIL_NOTIFICATIONS_LIVE, which gates the
 * flusher's real sends: rows may be enqueued (and inspected in a dry run) long
 * before any email can go out.
 *
 * Server environment only, never NEXT_PUBLIC_. Turn it on only once v34 is
 * applied.
 */
export function emailProducersOn(env: Record<string, string | undefined> = process.env): boolean {
  return env.EMAIL_OUTBOX_PRODUCERS === "on";
}
