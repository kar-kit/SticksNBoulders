import { Client, Query, TablesDB } from "node-appwrite";
import { z } from "zod";
import {
  EMAIL_PREFS_TABLE,
  PREF_KINDS,
  emailPrefsOf,
  mergeEmailPrefs,
  type EmailPrefs,
  type EmailPrefsPatch,
} from "@/lib/email/prefs";
import type { RowWriter } from "./row-writer";
import { createEmailPrefs, updateEmailPrefs, type EmailPrefsVia, type WriteDeps } from "./write";

/**
 * /api/email-prefs, server side (schema v34, docs/email-notifications.md).
 *
 * The caller is whoever the JWT says (or, for the unsubscribe route, whoever a
 * verified token names). A body carries switches, never a user. The table is
 * server-only (policy.ts emailPrefsPermissions), so this module is the only way
 * a session's switches reach it.
 *
 * A missing row means every switch is on. Reading one that is not there is not
 * an error, and the first change creates it.
 */

export interface EmailPrefsTables {
  listRows(params: { databaseId: string; tableId: string; queries: string[] }): Promise<{ rows: Array<Record<string, unknown>> }>;
  writer: RowWriter;
}

export function adminEmailPrefsTables(client: Client): EmailPrefsTables {
  const db = new TablesDB(client);
  return {
    listRows: (params) => db.listRows(params) as unknown as Promise<{ rows: Array<Record<string, unknown>> }>,
    writer: {
      createRow: (params) => db.createRow(params),
      updateRow: (params) => db.updateRow(params),
      deleteRow: (params) => db.deleteRow(params),
    },
  };
}

type Ctx = { tables: EmailPrefsTables; databaseId: string; now: () => Date };

const writeDeps = (ctx: Ctx): WriteDeps => ({ writer: ctx.tables.writer, databaseId: ctx.databaseId, newId: () => "", now: ctx.now });

const kindShape = Object.fromEntries(PREF_KINDS.map((kind) => [kind, z.boolean().optional()]));

/** The body of PUT /api/email-prefs. Strict: an unknown switch is a bug in the caller, not something to ignore. */
export const EmailPrefsBody = z
  .object({ on: z.boolean().optional(), kinds: z.object(kindShape).strict().optional() })
  .strict()
  .refine((body) => body.on !== undefined || (body.kinds !== undefined && Object.keys(body.kinds).length > 0), "nothing to change");

/** The stored row for a user, or null when they have never changed a switch. */
export async function readEmailPrefsRow(ctx: Ctx, userId: string): Promise<Record<string, unknown> | null> {
  const page = await ctx.tables.listRows({
    databaseId: ctx.databaseId,
    tableId: EMAIL_PREFS_TABLE,
    queries: [Query.equal("$id", userId), Query.limit(1)],
  });
  // The row id is the user id, and the row must say so too: a row at this id
  // for somebody else is not this user's switches.
  const row = page.rows.find((r) => r.$id === userId);
  return row && row.user_id === userId ? row : null;
}

export async function readEmailPrefs(ctx: Ctx, userId: string): Promise<EmailPrefs> {
  return emailPrefsOf(await readEmailPrefsRow(ctx, userId));
}

/**
 * Applies a patch over what is stored and writes the result. Create when there
 * is no row, update when there is. Two requests racing to create the first row
 * resolve through the 409: the loser re-reads and updates, so the second
 * change is merged over the first and neither is lost.
 */
export async function applyEmailPrefsPatch(
  ctx: Ctx,
  userId: string,
  patch: EmailPrefsPatch,
  via: EmailPrefsVia,
): Promise<EmailPrefs> {
  const deps = writeDeps(ctx);
  const actor = { userId };
  const existing = await readEmailPrefsRow(ctx, userId);
  const next = mergeEmailPrefs(emailPrefsOf(existing), patch);
  if (existing) {
    await updateEmailPrefs(deps, actor, { prefs: next, via });
    return next;
  }
  try {
    await createEmailPrefs(deps, actor, { prefs: next, via });
    return next;
  } catch (error) {
    if ((error as { code?: unknown })?.code !== 409) throw error;
    const merged = mergeEmailPrefs(await readEmailPrefs(ctx, userId), patch);
    await updateEmailPrefs(deps, actor, { prefs: merged, via });
    return merged;
  }
}

/** Appwrite's answer for a table that has not been applied yet (schema v34 before `appwrite:setup`). */
export function isMissingPrefsTable(error: unknown): boolean {
  const e = error as { code?: unknown; type?: unknown; message?: unknown } | null;
  if (!e || e.code !== 404) return false;
  const type = typeof e.type === "string" ? e.type : "";
  const message = typeof e.message === "string" ? e.message : "";
  return /(table|collection)_not_found/.test(type) || /^(Table|Collection) with the requested ID/i.test(message);
}
