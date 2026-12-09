import { appendFile } from "node:fs/promises";
import type { Lead } from "./leads";

/**
 * The file sink: the fallback for a host with a disk and no Appwrite (the
 * forge preview, a dev machine).
 *
 * One JSON object per line in the file named by SNB_LEADS_FILE (chmod 600, on
 * the host, never in the repo). It is NOT the production store. That is the
 * Appwrite table `early_access_requests` (appwrite/documents/early-access-admin.ts,
 * docs/early-access.md), which POST /api/request-access uses whenever the
 * server has its Appwrite configuration. This is reached only without one, and
 * a request kept here sends no email and shows in no dashboard.
 *
 * Vercel has no disk that survives a request, so there the variable is unset
 * and, with no Appwrite either, the route answers 503 on purpose.
 */
export async function appendLeadToFile(lead: Lead): Promise<void> {
  const file = process.env.SNB_LEADS_FILE;
  if (!file) throw new Error("SNB_LEADS_FILE is not set");
  await appendFile(file, `${JSON.stringify(lead)}\n`, { mode: 0o600 });
}
