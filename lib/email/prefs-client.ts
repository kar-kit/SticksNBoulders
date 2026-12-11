"use client";

import { browserAppwrite } from "@/appwrite/browser-client";
import { defaultEmailPrefs, emailPrefsOf, type EmailPrefs, type EmailPrefsPatch } from "./prefs";

/**
 * The browser half of the email switches: /api/email-prefs behind a JWT.
 *
 * Both directions go through the route. The table is server-only, so there is
 * no direct read to prefer, and one path means Me and the route can never
 * disagree about what a missing row means.
 */

async function call(method: "GET" | "PUT", body?: unknown): Promise<Record<string, unknown>> {
  const { account } = browserAppwrite();
  const { jwt } = await account.createJWT();
  const response = await fetch("/api/email-prefs", {
    method,
    headers: { authorization: `Bearer ${jwt}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    cache: "no-store",
  });
  if (!response.ok) {
    const error = new Error(`${method} /api/email-prefs: ${response.status}`) as Error & { code: number };
    error.code = response.status;
    throw error;
  }
  return (await response.json()) as Record<string, unknown>;
}

function prefsFrom(body: Record<string, unknown>): EmailPrefs {
  const prefs = body.prefs as { on?: unknown; kinds?: Record<string, unknown> } | undefined;
  if (!prefs) return defaultEmailPrefs();
  // Re-read through emailPrefsOf so a field the server left out is on, as everywhere else.
  const kinds = prefs.kinds ?? {};
  return emailPrefsOf({
    email_on: prefs.on,
    em_access_redeemed: kinds.access_redeemed,
    em_workout_completed: kinds.workout_completed,
    em_clips_ready: kinds.clips_ready,
    em_program_updated: kinds.program_updated,
    em_weekly_summary: kinds.weekly_summary,
    em_comment: kinds.comment,
    em_thread_reply: kinds.thread_reply,
  });
}

export async function readEmailPrefsClient(): Promise<EmailPrefs> {
  return prefsFrom(await call("GET"));
}

/** Sends only what changed; the server merges it over what is stored. Answers the whole state. */
export async function saveEmailPrefsClient(patch: EmailPrefsPatch): Promise<EmailPrefs> {
  return prefsFrom(await call("PUT", patch));
}
