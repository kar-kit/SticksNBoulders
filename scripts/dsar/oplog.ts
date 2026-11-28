/**
 * The operator log: one JSON line per export or erasure, appended to the file
 * named by SNB_DSAR_LOG.
 *
 * It is the record that a request was honoured and when, so it has to outlive
 * the data it describes. It therefore holds no personal data: never the raw
 * user id, never an email, never an error message (those can quote ids). The
 * subject is a sha256 of the id, which matches a known id when someone has
 * one (a restore that brings an erased account back, a follow-up request) and
 * says nothing to anyone who does not.
 */
import { createHash } from "node:crypto";
import { appendFile } from "node:fs/promises";

export const DSAR_LOG_ENV = "SNB_DSAR_LOG";

/** Domain-separated so the hash is not reusable as a plain sha256 of the id elsewhere. */
export function subjectHash(userId: string): string {
  return `sha256:${createHash("sha256").update(`snb-dsar:${userId}`).digest("hex")}`;
}

export interface LogLine {
  at: string;
  action: "export" | "delete";
  subject: string;
  outcome: "complete" | "partial" | "nothing-to-do";
  counts: Record<string, number | boolean>;
  flags: string[];
  errors: number;
}

/** Throws on anything that looks like it carries an id or an address. */
export function assertNoPersonalData(line: LogLine, userId: string): void {
  const text = JSON.stringify(line);
  if (text.includes(userId)) throw new Error("Refusing to write the raw user id to the operator log.");
  if (/@/.test(text)) throw new Error("Refusing to write anything resembling an email to the operator log.");
}

export async function appendLogLine(path: string, line: LogLine, userId: string): Promise<void> {
  assertNoPersonalData(line, userId);
  // "a": append-only from this side; 600 because even counts say who is a coach.
  await appendFile(path, `${JSON.stringify(line)}\n`, { flag: "a", mode: 0o600 });
}
