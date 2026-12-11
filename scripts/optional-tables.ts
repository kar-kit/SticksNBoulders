/**
 * Tables that exist in the schema-as-code before they exist on an instance.
 *
 * Schema v30 (`health_holds`, B1) is applied by hand, after a dry run, and not
 * by the PR that adds it. (v34, `email_prefs` and `email_outbox`, is applied in
 * production and `appwrite:audit` passes its checks live, so they are no longer
 * listed: a missing email table is an error again.) Until then every script that visits each table in
 * `schema.tables` (the backup, the DSAR export and erasure, the orphan sweep,
 * the e2e purge) would stop on a table that is not there. For the tables
 * listed here, and only these, a missing table is read as "no rows": there
 * cannot be any. Any other table going missing is still an error.
 *
 * Remove an entry once its schema version is live everywhere.
 */
export const NOT_YET_APPLIED_TABLES: readonly string[] = ["health_holds"];

/** Appwrite's answer for a table (or, on older versions, a collection) it does not have. */
export function isMissingTable(error: unknown): boolean {
  const e = error as { code?: unknown; type?: unknown; message?: unknown } | null;
  if (!e || e.code !== 404) return false;
  const type = typeof e.type === "string" ? e.type : "";
  const message = typeof e.message === "string" ? e.message : "";
  return /(table|collection)_not_found/.test(type) || /^(Table|Collection) with the requested ID/i.test(message);
}

/** True when `error` is a missing table that is allowed to be missing. */
export function isToleratedMissingTable(tableId: string, error: unknown): boolean {
  return NOT_YET_APPLIED_TABLES.includes(tableId) && isMissingTable(error);
}
