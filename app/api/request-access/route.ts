import { NextResponse, after } from "next/server";
import { serverAppwriteConfig } from "@/appwrite/env";
import { createServerClient } from "@/appwrite/server-client";
// By path, not through the barrel: this constructs the server SDK.
import {
  adminEarlyAccessTables,
  countEarlyAccessSince,
  recordEarlyAccessRequest,
  recordEmailState,
} from "@/appwrite/documents/early-access-admin";
import { createRateLimiter } from "@/lib/auth/rate-limit";
import { emailConfigFromEnv } from "@/lib/marketing/email/config";
import { createResendMailer } from "@/lib/marketing/email/send";
import { publicSiteOn } from "@/lib/marketing/flag";
import { appendLeadToFile } from "@/lib/marketing/lead-sink";
import { callerKey } from "../signup/caller-key";
import { DEFAULT_HOURLY_CAP, processRequestAccess, type RequestAccessDeps, type TableSink } from "./handle";

/**
 * POST /api/request-access: the public page's sign-up.
 *
 * Unauthenticated by design, so it is stingy: same-origin, size-capped,
 * validated before it spends any rate-limit budget, limited per caller and per
 * hour, a hidden field that traps scripts, and it never echoes what it stored.
 * handle.ts holds the whole order and the reasons; this file only wires the
 * real parts into it. docs/early-access.md has the operator's view.
 *
 * Where a request is kept: the Appwrite table `early_access_requests` when the
 * server has its Appwrite configuration (the normal case, and the only one on
 * Vercel). With none, the file named by SNB_LEADS_FILE, for a preview or a dev
 * machine, which sends no email. With neither, 503 on purpose, so a deploy
 * without a store fails loudly instead of swallowing sign-ups.
 */

export const runtime = "nodejs";

const byIp = createRateLimiter({ limit: 5, windowMs: 10 * 60_000 });

function tableSink(): TableSink | null {
  let config;
  try {
    config = serverAppwriteConfig();
  } catch {
    return null;
  }
  const tables = adminEarlyAccessTables(createServerClient(config));
  const { databaseId } = config;
  return {
    record: (input) => recordEarlyAccessRequest(tables, databaseId, input),
    countSince: (iso) => countEarlyAccessSince(tables, databaseId, iso),
    recordEmail: (id, patch) => recordEmailState(tables, databaseId, id, patch),
  };
}

function hourlyCap(): number {
  const value = Number(process.env.EARLY_ACCESS_HOURLY_CAP);
  return Number.isInteger(value) && value >= 1 && value <= 10_000 ? value : DEFAULT_HOURLY_CAP;
}

function emailDeps(log: (line: string) => void): RequestAccessDeps["email"] {
  const result = emailConfigFromEnv();
  if (!result.ok) {
    log(`early-access: email is not set up, missing or invalid: ${result.missing.join(", ")}`);
    return { config: null, mailer: null };
  }
  return { config: result.config, mailer: createResendMailer({ apiKey: result.config.apiKey }) };
}

export async function POST(request: Request) {
  if (!publicSiteOn()) return new NextResponse(null, { status: 404 });

  const log = (line: string) => console.error(line);
  const table = tableSink();
  const result = await processRequestAccess(
    {
      raw: await request.text().catch(() => ""),
      caller: callerKey(request),
      origin: request.headers.get("origin"),
      host: request.headers.get("x-forwarded-host") ?? request.headers.get("host"),
    },
    {
      limiter: byIp,
      table,
      file: process.env.SNB_LEADS_FILE ? (lead) => appendLeadToFile(lead) : null,
      // Only read when there is a table to record against: with the file sink
      // there is no row to carry an email status, so no email is sent.
      email: table ? emailDeps(log) : { config: null, mailer: null },
      defer: (task) => after(task),
      now: () => new Date(),
      hourlyCap: hourlyCap(),
      log,
    },
  );
  return NextResponse.json(result.body, { status: result.status, headers: result.headers });
}
