"use client";

import { Query } from "appwrite";
import { browserAppwrite } from "@/appwrite/browser-client";
import { authenticRows } from "@/appwrite/documents";

/**
 * What a waiting clip's set looks like on the server: which exercise, which
 * set of that exercise, and what day. A pending entry cannot say this itself
 * (the camera does not pass a `setLabel`), so the parked card, the waiting
 * popup and the removal notice look it up when they are drawn.
 *
 * Reads only: the exercise id, the set's place in its session and its day. The
 * query selects those columns and no others, so no load, notes or coach name
 * comes down or is kept (Mr. Mackey, finding 7). Offline,
 * or when the set is gone, a set is simply absent from the answer and the
 * caller falls back to a plain "A clip".
 */

export interface SetFacts {
  exerciseId: string;
  /** Position among this exercise's sets in that session, from 1. Null when it could not be worked out. */
  setNumber: number | null;
  /** Epoch ms the set was logged. */
  loggedAt: number | null;
}

const cache = new Map<string, SetFacts>();

/** Forgets what was looked up. For tests and for sign-out in a later slice. */
export function resetSetFacts(): void {
  cache.clear();
}

type Row = { $id: string; [column: string]: unknown };

async function listSets(queries: string[]): Promise<Row[]> {
  const { tables, databaseId } = browserAppwrite();
  const page = await tables.listRows({ databaseId, tableId: "sets", queries });
  return authenticRows("sets", page.rows as Row[]);
}

/** The only columns asked for. */
const COLUMNS = ["athlete_id", "exercise_id", "session_id", "set_index", "logged_at"];

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * Facts for these sets, by set id, for this athlete's own sets only. Never
 * throws: a failed read leaves the set out. Sets already looked up are not
 * asked for again.
 */
export async function fetchSetFacts(athleteId: string, setIds: readonly string[]): Promise<Map<string, SetFacts>> {
  const wanted = [...new Set(setIds)].filter((id) => id !== "");
  const missing = wanted.filter((id) => !cache.has(id));
  if (athleteId && missing.length > 0) {
    try {
      const rows = (await listSets([
        Query.equal("$id", missing),
        Query.equal("athlete_id", athleteId),
        Query.limit(missing.length),
        Query.select(COLUMNS),
      ])).filter((row) => text(row.athlete_id) === athleteId);
      for (const row of rows) {
        const logged = Date.parse(text(row.logged_at));
        const exerciseId = text(row.exercise_id);
        let setNumber: number | null = null;
        try {
          // The set's number is its place among that exercise's sets in the
          // session, which is what the athlete counts, not the row's index.
          const indexes = (
            await listSets([
              Query.equal("session_id", text(row.session_id)),
              Query.equal("exercise_id", exerciseId),
              Query.equal("athlete_id", athleteId),
              Query.limit(100),
              Query.select(COLUMNS),
            ])
          )
            .map((sibling) => Number(sibling.set_index))
            .filter((index) => Number.isFinite(index))
            .sort((a, b) => a - b);
          const place = indexes.indexOf(Number(row.set_index));
          setNumber = place < 0 ? null : place + 1;
        } catch {
          setNumber = null;
        }
        cache.set(row.$id, { exerciseId, setNumber, loggedAt: Number.isFinite(logged) ? logged : null });
      }
    } catch {
      // Offline or refused: the rows fall back to "A clip".
    }
  }
  const found = new Map<string, SetFacts>();
  for (const id of wanted) {
    const facts = cache.get(id);
    if (facts) found.set(id, facts);
  }
  return found;
}
