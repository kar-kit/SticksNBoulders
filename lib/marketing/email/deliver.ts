import { renderAutoReply } from "./auto-reply";
import { AUTO_REPLY } from "./copy";
import type { EmailConfig } from "./config";
import { renderNotification } from "./notification";
import type { Mailer, SendResult } from "./send";

/**
 * Sends the two emails for one stored request and says where each got to.
 *
 * Both the public route and the dashboard's Resend button come through here, so
 * there is one place that decides what is sent, to whom, and what is written
 * down afterwards. It is handed everything it touches (the mailer, the config,
 * the recorder, the log), so a test exercises it with fakes and nothing here
 * can reach the network by accident.
 *
 * The request is already stored before this is called. Nothing in here may
 * throw into the caller: a failed send is a status on the row, flagged in the
 * dashboard as "email not sent", never a lost lead.
 */

export type EmailStatus = "pending" | "sent" | "failed";

export interface DeliverableLead {
  id: string;
  email: string;
  athletes: string | null;
  source: string;
  createdAt: string;
  consentVersion: string;
  replyStatus: EmailStatus;
  notifyStatus: EmailStatus;
  attempts: number;
}

export interface DeliverDeps {
  /** Null when the environment is not set up: every requested email then fails as "not-configured". */
  config: EmailConfig | null;
  mailer: Mailer | null;
  /** Writes the outcome onto the row. Allowed to fail; the failure is logged and swallowed. */
  record(patch: { reply?: EmailStatus; notify?: EmailStatus; error?: string | null; attempts?: number }): Promise<void>;
  /** A line for the log. Never given an address or a provider message. */
  log(line: string): void;
}

export interface DeliverResult {
  reply: EmailStatus;
  notify: EmailStatus;
  error: string | null;
}

/** After this many attempts a re-submit of the form no longer retries a failed send. The dashboard's button still can. */
export const MAX_AUTO_ATTEMPTS = 3;

export type Which = { reply: boolean; notify: boolean };

/** What still needs sending: anything not yet "sent". */
export function pendingEmails(lead: Pick<DeliverableLead, "replyStatus" | "notifyStatus">): Which {
  return { reply: lead.replyStatus !== "sent", notify: lead.notifyStatus !== "sent" };
}

export async function deliverLeadEmails(lead: DeliverableLead, which: Which, deps: DeliverDeps): Promise<DeliverResult> {
  const result: DeliverResult = { reply: lead.replyStatus, notify: lead.notifyStatus, error: null };
  if (!which.reply && !which.notify) return result;

  const attempt = lead.attempts + 1;
  const { config, mailer } = deps;

  if (config === null || mailer === null) {
    if (which.reply) result.reply = "failed";
    if (which.notify) result.notify = "failed";
    result.error = "not-configured";
    deps.log("early-access: email is not configured, request kept without emails");
  } else {
    const jobs: Array<Promise<void>> = [];
    const failures: string[] = [];
    // The mailer is built not to throw; this is for one that does anyway.
    const send = async (email: Parameters<Mailer>[0]): Promise<SendResult> => {
      try {
        return await mailer(email);
      } catch {
        return { ok: false, error: "network" };
      }
    };

    if (which.reply) {
      const mail = renderAutoReply({ assetDir: `${config.assetBase}/email`, replyTo: config.replyTo });
      jobs.push(
        send({
          from: config.from,
          to: lead.email,
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
          replyTo: config.replyTo,
          headers: {
            "List-Unsubscribe": `<mailto:${config.replyTo}?subject=${encodeURIComponent(AUTO_REPLY.removeSubject)}>`,
          },
          idempotencyKey: `ea-reply-${lead.id}-${attempt}`,
        }).then((sent) => {
          result.reply = sent.ok ? "sent" : "failed";
          if (!sent.ok) {
            failures.push(sent.error);
            deps.log(`early-access: auto-reply not sent (${sent.error}), attempt ${attempt}`);
          }
        }),
      );
    }

    if (which.notify) {
      const mail = renderNotification(lead);
      jobs.push(
        send({
          from: config.from,
          to: config.notifyTo,
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
          // Replying to the notification writes to the person who asked.
          replyTo: lead.email,
          idempotencyKey: `ea-notify-${lead.id}-${attempt}`,
        }).then((sent) => {
          result.notify = sent.ok ? "sent" : "failed";
          if (!sent.ok) {
            failures.push(sent.error);
            deps.log(`early-access: notification not sent (${sent.error}), attempt ${attempt}`);
          }
        }),
      );
    }

    await Promise.all(jobs);
    result.error = failures[0] ?? null;
  }

  try {
    await deps.record({
      ...(which.reply ? { reply: result.reply } : {}),
      ...(which.notify ? { notify: result.notify } : {}),
      error: result.error,
      attempts: attempt,
    });
  } catch (error) {
    const e = error as { name?: string; code?: number | string };
    deps.log(`early-access: could not record email state (${e?.name ?? "Error"} ${e?.code ?? "-"})`);
  }
  return result;
}
