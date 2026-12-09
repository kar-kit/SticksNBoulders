import type { LeadRecord } from "../appwrite/documents/early-access-admin";
import type { EarlyAccessEmailPatch } from "../appwrite/documents/write";
import { deliverLeadEmails, pendingEmails } from "../lib/marketing/email/deliver";
import type { EmailConfigResult } from "../lib/marketing/email/config";
import type { Mailer } from "../lib/marketing/email/send";

/**
 * The early-access requests as the dashboard sees them, with every outside
 * thing injected: the table, the environment, the mailer. server.mts supplies
 * the real ones; the tests supply fakes, so nothing here can reach Appwrite or
 * Resend however it is run.
 */

export type ResendOutcome =
  | { status: "not-found" }
  /** The dashboard process has no Resend settings. Names only, never values. */
  | { status: "not-configured"; missing: string[] }
  | { status: "done"; lead: LeadRecord };

export interface LeadsCore {
  listLeads(): Promise<{ leads: LeadRecord[]; total: number }>;
  /** Sends whichever of the two emails is not yet "sent", then reports the row as it now is. */
  resendLeadEmails(id: string): Promise<ResendOutcome>;
  deleteLead(id: string): Promise<"deleted" | "not-found">;
  /** Whether a resend could work from this process. Names of what is missing, never values. */
  emailSetup(): { configured: true } | { configured: false; missing: string[] };
}

export interface LeadsCoreDeps {
  store: {
    list(): Promise<{ leads: LeadRecord[]; total: number }>;
    get(id: string): Promise<LeadRecord | null>;
    remove(id: string): Promise<"deleted" | "not-found">;
    record(id: string, patch: EarlyAccessEmailPatch): Promise<void>;
  };
  emailConfig(): EmailConfigResult;
  mailerFor(apiKey: string): Mailer;
  log(line: string): void;
}

export function createLeadsCore(deps: LeadsCoreDeps): LeadsCore {
  const { store } = deps;

  return {
    listLeads: () => store.list(),

    emailSetup() {
      const result = deps.emailConfig();
      return result.ok ? { configured: true } : { configured: false, missing: result.missing };
    },

    async resendLeadEmails(id) {
      const lead = await store.get(id);
      if (!lead) return { status: "not-found" };

      const setup = deps.emailConfig();
      if (!setup.ok) return { status: "not-configured", missing: setup.missing };

      await deliverLeadEmails(lead, pendingEmails(lead), {
        config: setup.config,
        mailer: deps.mailerFor(setup.config.apiKey),
        // deliverLeadEmails already puts the attempt count in the patch. If this
        // write fails the row still says what it said before and the button stays.
        record: (patch) => store.record(id, patch),
        log: deps.log,
      });

      // Read it back rather than trust the delivery result: the page should show what is stored.
      const after = await store.get(id);
      return after ? { status: "done", lead: after } : { status: "not-found" };
    },

    deleteLead: (id) => store.remove(id),
  };
}
