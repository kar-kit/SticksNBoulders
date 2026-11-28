import { appendFile } from "node:fs/promises";
import type { Lead } from "./leads";

/**
 * Where a request for access is kept.
 *
 * One JSON object per line in the file named by SNB_LEADS_FILE (chmod 600, on
 * the host, never in the repo). That is right for the self-hosted box and for a
 * preview. It is NOT right for Vercel, which has no disk that survives a
 * request: with the variable unset this reports "unconfigured" and the route
 * answers 503, so a public deploy fails loudly instead of swallowing sign-ups.
 * The production sink is an Appwrite table (a schema change), which is a
 * separate decision; see docs/marketing-page.md.
 */

export type SinkResult = "stored" | "unconfigured";

export async function storeLead(lead: Lead): Promise<SinkResult> {
  const file = process.env.SNB_LEADS_FILE;
  if (!file) return "unconfigured";
  await appendFile(file, `${JSON.stringify(lead)}\n`, { mode: 0o600 });
  return "stored";
}
