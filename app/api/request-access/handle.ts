import type { StoreOutcome, NewEarlyAccessRequest } from "@/appwrite/documents/early-access-admin";
import type { RateLimitResult } from "@/lib/auth/rate-limit";
import { MAX_AUTO_ATTEMPTS, deliverLeadEmails, pendingEmails, type DeliverDeps, type DeliverableLead } from "@/lib/marketing/email/deliver";
import type { EmailConfig } from "@/lib/marketing/email/config";
import type { Mailer } from "@/lib/marketing/email/send";
import { EARLY_ACCESS_CONSENT, parseLead, type Lead } from "@/lib/marketing/leads";

/**
 * POST /api/request-access, with every decision in it and no I/O of its own.
 *
 * The route wires the real store, mailer and clock into this; the tests wire
 * fakes. Same split as app/api/signup/signup.ts.
 *
 * The order is deliberate, cheapest refusal first and nothing stored until the
 * request has earned it:
 *
 *   1. Same-origin: a browser form post from another site is refused. (A script
 *      with no Origin header gets through this and meets the rest.)
 *   2. Size and shape: over 4 KB, not JSON, not an object, not an address.
 *      Garbage never spends rate-limit budget.
 *   3. The honeypot: a filled hidden field is answered like a success and stored
 *      as nothing, so a script learns nothing.
 *   4. Per-caller limit: five in ten minutes. In memory, so it holds for one
 *      server instance and not across the several a serverless host may run.
 *   5. The hourly cap, counted in the database, which every instance shares. It
 *      is what still holds when step 4 does not. Past it, requests are refused
 *      before anything is stored or sent, so a flood cannot fill the table or
 *      make the confirmation email a way to mail strangers.
 *   6. Store. One address is one row, so a second request is the same row, not a
 *      second one, and a second email never goes to an address that already got one.
 *   7. Emails, after the response (`defer`). The person is told "stored" and is
 *      never kept waiting on, or told about, a mail provider. A failure is a flag
 *      on the row for the dashboard, never a lost lead.
 *
 * The answer to a new address and a repeated one is identical, in body and in
 * time (the emails are deferred in both cases), so the form is not a way to ask
 * whether someone is already on the list.
 */

export const MAX_BODY_CHARS = 4096;
export const DEFAULT_HOURLY_CAP = 60;
const HOUR_MS = 60 * 60_000;

export interface TableSink {
  record(input: NewEarlyAccessRequest): Promise<StoreOutcome>;
  countSince(iso: string): Promise<number>;
  recordEmail: (id: string, patch: Parameters<DeliverDeps["record"]>[0]) => Promise<void>;
}

export interface RequestAccessDeps {
  limiter: { check(key: string): RateLimitResult };
  /** The Appwrite table, or null on a host that has none. */
  table: TableSink | null;
  /** The old file sink, for a preview or a dev machine with no Appwrite. Sends no email. */
  file: ((lead: Lead) => Promise<void>) | null;
  email: { config: EmailConfig | null; mailer: Mailer | null };
  /** Runs work after the response. In tests, collects it so the test can await it. */
  defer(task: () => Promise<void>): void;
  now(): Date;
  hourlyCap: number;
  log(line: string): void;
}

export interface RequestAccessInput {
  /** The raw body text. Not parsed by the route: the size is checked here, on the characters actually received. */
  raw: string;
  caller: string;
  origin: string | null;
  /** What the browser addressed: the Host header, or X-Forwarded-Host behind a proxy. */
  host: string | null;
}

export interface RequestAccessOutput {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

const ok = (): RequestAccessOutput => ({ status: 200, body: { ok: true } });
const refuse = (status: number, error: string, headers?: Record<string, string>): RequestAccessOutput => ({
  status,
  body: { error },
  ...(headers ? { headers } : {}),
});

function sameOrigin(origin: string | null, host: string | null): boolean {
  if (origin === null) return true;
  if (host === null) return false;
  try {
    return new URL(origin).host.toLowerCase() === host.trim().toLowerCase();
  } catch {
    return false;
  }
}

/** The error's class and Appwrite's code, never its message: that can quote an address or a filter. */
function describe(error: unknown): string {
  const e = error as { name?: string; code?: number | string; type?: string };
  return `${e?.name ?? "Error"} code=${e?.code ?? "-"} type=${e?.type ?? "-"}`;
}

export async function processRequestAccess(input: RequestAccessInput, deps: RequestAccessDeps): Promise<RequestAccessOutput> {
  if (!sameOrigin(input.origin, input.host)) return refuse(403, "forbidden");

  if (input.raw.length > MAX_BODY_CHARS) return refuse(413, "too-large");
  let body: unknown;
  try {
    body = JSON.parse(input.raw);
  } catch {
    return refuse(400, "invalid");
  }

  const parsed = parseLead(body, deps.now());
  if (parsed.kind === "invalid") return refuse(400, parsed.field);
  // Looks like a success to the script, costs it nothing, stores nothing.
  if (parsed.kind === "bot") return ok();

  const limit = deps.limiter.check(input.caller);
  if (!limit.allowed) return refuse(429, "rate-limited", { "Retry-After": String(limit.retryAfterSeconds) });

  const { lead } = parsed;

  if (deps.table === null) {
    if (deps.file === null) return refuse(503, "unavailable");
    try {
      await deps.file(lead);
      return ok();
    } catch (error) {
      deps.log(`request-access: could not store a lead (${describe(error)})`);
      return refuse(503, "unavailable");
    }
  }

  const table = deps.table;
  let outcome: StoreOutcome;
  try {
    const since = new Date(deps.now().getTime() - HOUR_MS).toISOString();
    if ((await table.countSince(since)) >= deps.hourlyCap) {
      deps.log("request-access: hourly cap reached, request refused");
      return refuse(429, "rate-limited", { "Retry-After": "900" });
    }
    outcome = await table.record({
      email: lead.email,
      athletes: lead.athletes,
      source: lead.source,
      consentVersion: EARLY_ACCESS_CONSENT.version,
      consentText: EARLY_ACCESS_CONSENT.text,
    });
  } catch (error) {
    deps.log(`request-access: could not store a lead (${describe(error)})`);
    return refuse(503, "unavailable");
  }

  const record = outcome.record;
  const which = pendingEmails(record);
  // A repeat request retries a failed send a few times and then stops: the
  // dashboard's Resend button is the way past that.
  const wanted = outcome.created || record.attempts < MAX_AUTO_ATTEMPTS ? which : { reply: false, notify: false };
  if (wanted.reply || wanted.notify) {
    const deliverable: DeliverableLead = {
      id: record.id,
      email: record.email,
      athletes: record.athletes,
      source: record.source,
      createdAt: record.createdAt,
      consentVersion: record.consentVersion,
      replyStatus: record.replyStatus,
      notifyStatus: record.notifyStatus,
      attempts: record.attempts,
    };
    deps.defer(async () => {
      await deliverLeadEmails(deliverable, wanted, {
        config: deps.email.config,
        mailer: deps.email.mailer,
        record: (patch) => table.recordEmail(record.id, patch),
        log: deps.log,
      });
    });
  }
  return ok();
}
