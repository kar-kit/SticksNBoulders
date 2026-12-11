/**
 * Email preferences (schema v34, docs/email-notifications.md): the pure half.
 *
 * Which emails a person has switched off, as the settings screen, the API
 * route, the unsubscribe link and the flusher all need to read it. No client,
 * no clock, no network: one table of kinds, the column each one lives in, the
 * defaults, and `wants`.
 *
 * A missing row means every switch is on, so nothing is written at signup and
 * no backfill exists. A row exists only once somebody changed a switch. An
 * unreadable value reads as on, matching the schema default, except through
 * `wants` where the master switch beats everything.
 *
 * The thank-you email (outbox kind `welcome`) has no switch and no entry here:
 * it goes out once, before settings exist, and says which emails will follow
 * and how to turn them off (design E1, G5).
 */

/** The kinds a person can switch. Order is the order Me shows them in each group. */
export const PREF_KINDS = [
  "access_redeemed",
  "workout_completed",
  "clips_ready",
  "program_updated",
  "weekly_summary",
  "comment",
  "thread_reply",
] as const;

export type PrefKind = (typeof PREF_KINDS)[number];

/** Which kinds an unsubscribe link may name: one kind, or everything. */
export type PrefTarget = PrefKind | "all";

export interface EmailPrefs {
  /** The master switch. false stops every kind below. */
  on: boolean;
  kinds: Record<PrefKind, boolean>;
}

/** The column a kind lives in, and the master switch's. Matches appwrite/schema/index.ts v34. */
export const MASTER_COLUMN = "email_on";
export const KIND_COLUMN: Readonly<Record<PrefKind, string>> = {
  access_redeemed: "em_access_redeemed",
  workout_completed: "em_workout_completed",
  clips_ready: "em_clips_ready",
  program_updated: "em_program_updated",
  weekly_summary: "em_weekly_summary",
  comment: "em_comment",
  thread_reply: "em_thread_reply",
};

export const EMAIL_PREFS_TABLE = "email_prefs";

/** Every switch on. Weekly summary included: design G4, decided by Manager 4 on Joey's behalf, 2026-12-11. */
export function defaultEmailPrefs(): EmailPrefs {
  return {
    on: true,
    kinds: Object.fromEntries(PREF_KINDS.map((kind) => [kind, true])) as Record<PrefKind, boolean>,
  };
}

/** Prefs off a stored row, or the defaults for no row. A missing or non-false value reads as on. */
export function emailPrefsOf(row: Record<string, unknown> | null | undefined): EmailPrefs {
  if (!row) return defaultEmailPrefs();
  const kinds = Object.fromEntries(PREF_KINDS.map((kind) => [kind, row[KIND_COLUMN[kind]] !== false])) as Record<PrefKind, boolean>;
  return { on: row[MASTER_COLUMN] !== false, kinds };
}

/** Whether to send `kind` to somebody with these prefs: the master switch, then the kind's own. */
export function wants(prefs: EmailPrefs, kind: PrefKind): boolean {
  return prefs.on && prefs.kinds[kind];
}

/** A change to the switches: any subset, merged over what is stored. */
export interface EmailPrefsPatch {
  on?: boolean;
  kinds?: Partial<Record<PrefKind, boolean>>;
}

export function mergeEmailPrefs(current: EmailPrefs, patch: EmailPrefsPatch): EmailPrefs {
  const kinds = { ...current.kinds };
  for (const kind of PREF_KINDS) {
    const value = patch.kinds?.[kind];
    if (typeof value === "boolean") kinds[kind] = value;
  }
  return { on: typeof patch.on === "boolean" ? patch.on : current.on, kinds };
}

/** The column values for a row: every switch written explicitly, so the stored row never leans on a default. */
export function emailPrefsColumns(prefs: EmailPrefs): Record<string, boolean> {
  const columns: Record<string, boolean> = { [MASTER_COLUMN]: prefs.on };
  for (const kind of PREF_KINDS) columns[KIND_COLUMN[kind]] = prefs.kinds[kind];
  return columns;
}

export function isPrefKind(value: unknown): value is PrefKind {
  return typeof value === "string" && (PREF_KINDS as readonly string[]).includes(value);
}

export function isPrefTarget(value: unknown): value is PrefTarget {
  return value === "all" || isPrefKind(value);
}

/** The patch an unsubscribe for `target` makes: one kind off, or the master switch off. */
export function patchForTarget(target: PrefTarget): EmailPrefsPatch {
  return target === "all" ? { on: false } : { kinds: { [target]: false } };
}

/** Who a switch is for, so Me can show an athlete the athlete types and a coach theirs as well. */
export type PrefAudience = "athlete" | "coach" | "both";

export interface PrefGroup {
  kind: PrefKind;
  audience: PrefAudience;
  /** Short, plain, what the person would call it. */
  label: string;
  /** One line saying exactly when the email comes. No promise about what it carries beyond that. */
  hint: string;
}

/** The switches as Me lists them. Wording is the product's voice: plain, British, no dashes. */
export const PREF_GROUPS: readonly PrefGroup[] = [
  { kind: "program_updated", audience: "athlete", label: "Program changes", hint: "Your coach publishes a week or edits one you can already see." },
  { kind: "comment", audience: "athlete", label: "Coach comments", hint: "Your coach comments on one of your clips." },
  { kind: "weekly_summary", audience: "athlete", label: "Weekly summary", hint: "Sunday evening, only for a week you finished a session in." },
  { kind: "thread_reply", audience: "both", label: "Replies in a clip thread", hint: "Someone answers in a thread you are part of." },
  { kind: "access_redeemed", audience: "coach", label: "An athlete joins", hint: "An athlete signs up with a code made for you." },
  { kind: "workout_completed", audience: "coach", label: "Finished sessions", hint: "An athlete you coach finishes a session." },
  { kind: "clips_ready", audience: "coach", label: "Clips to review", hint: "An athlete's clips from a session are ready to watch." },
];

/** The groups to show: the athlete ones and the shared one always, the coach ones only for a coach. */
export function visibleGroups(isCoach: boolean): readonly PrefGroup[] {
  return PREF_GROUPS.filter((group) => group.audience !== "coach" || isCoach);
}

/** How the unsubscribe page names what it will stop: "Stop <phrase>". Plain words, not the switch's label. */
export const TARGET_PHRASE: Readonly<Record<PrefTarget, string>> = {
  access_redeemed: "emails when an athlete joins with your code",
  workout_completed: "emails when an athlete finishes a session",
  clips_ready: "emails when clips are ready to review",
  program_updated: "emails about changes to your program",
  weekly_summary: "the weekly summary email",
  comment: "emails about your coach's comments on your clips",
  thread_reply: "emails about replies in a clip thread",
  all: "all notification emails",
};
