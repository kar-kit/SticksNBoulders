import { CODE_ALPHABET, normaliseCodeBody, randomCodeBody, type RandomBytes } from "@/lib/coach/invite-code";

/**
 * The shape of an early-access code.
 *
 * Pure, and the same kind of thing as lib/coach/invite-code.ts, which it
 * borrows from rather than copies: the alphabet that leaves out I, L, O, U, 0
 * and 1, the unbiased byte-to-character rule, and the forgiving normaliser all
 * live there once. What differs is the job. An invite code is shared by a
 * coach with an athlete they already know; an access code is the only thing
 * standing between a stranger and an account, so it is longer and the
 * signup route rate limits against it.
 *
 * Eight characters: 30^8 is about 6.6 * 10^11. At a handful of live codes, a
 * blind guess lands about once in 10^11 attempts, which the per-IP limit on
 * POST /api/signup turns from "unlikely" into "not a thing that can be done".
 * (An invite code is five characters because linking to a coach is the whole
 * of what it grants and the athlete confirms the coach's name first.)
 *
 * The prefix is "EA-", which no invite code starts with, so a code pasted into
 * the wrong box is refused as malformed rather than looked up in the wrong
 * table.
 */

export const ACCESS_PREFIX = "EA-";
export const ACCESS_BODY_LENGTH = 8;

/** 30^8, stated so the rate limit on the signup route has a number to be judged against. */
export const ACCESS_KEYSPACE = CODE_ALPHABET.length ** ACCESS_BODY_LENGTH;

/**
 * A fresh code. Random, from a CSPRNG unless a test injects bytes.
 *
 * Never derived from anything: not the coach's id, not the label, not the
 * time. A code you can work out is a code anyone can.
 */
export function generateAccessCode(random?: RandomBytes): string {
  return ACCESS_PREFIX + randomCodeBody(ACCESS_BODY_LENGTH, random);
}

/**
 * What a typed code means, or null when it cannot mean anything.
 *
 * "ea 4f7k2x9m", "EA-4F7K2X9M" and a bare "4f7k2x9m" are the same code. A
 * character outside the alphabet is not forgiven: the alphabet exists so that
 * a transcription error is visible here, before a lookup, rather than
 * resolving to somebody else's code.
 */
export function normaliseAccessCode(typed: string): string | null {
  if (typeof typed !== "string") return null;
  const body = normaliseCodeBody(typed, "EA", ACCESS_BODY_LENGTH);
  return body === null ? null : ACCESS_PREFIX + body;
}

/** Whether a string is already a well-formed, normalised code. */
export const isAccessCode = (value: string): boolean => normaliseAccessCode(value) === value;
