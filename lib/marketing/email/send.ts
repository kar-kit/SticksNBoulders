import { hasLineBreak } from "./escape";

/**
 * Sending through Resend's REST API with fetch. No SDK: one POST, so a
 * dependency would add a supply-chain surface and a bundle for nothing.
 *
 * Contract with the rest of the code:
 *
 *   - It never throws. A failure is a value, so a failed email can never fail
 *     the request that stored the lead.
 *   - A failure is reported as a short CLASS ("http-422", "timeout", "network"),
 *     never Resend's message and never the body it returned: those can quote the
 *     recipient's address, and the class is what gets logged and stored.
 *   - A time limit on every call, so a hung provider cannot hold a function open.
 *   - An Idempotency-Key, so a retry of the same attempt cannot send twice.
 *   - No tracking. Nothing here sets open or click tracking, and nothing adds a
 *     pixel or rewrites a link. (Resend tracks per domain in its dashboard;
 *     docs/early-access.md says to leave both off.)
 */

export interface OutgoingEmail {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  /** Extra headers. Names and values are checked here. */
  headers?: Record<string, string>;
  /** Stable for one email: the same key is reused after an ambiguous failure, so a send that did land is answered with the first result, and changed only after a definitive refusal. */
  idempotencyKey: string;
}

/**
 * `detail` is the provider's error NAME for an HTTP failure (for example `invalid_idempotent_request`), a short
 * lowercase identifier and nothing else: never the message, which can quote an address.
 */
export type SendResult = { ok: true; id: string | null } | { ok: false; error: string; detail?: string };

export type Mailer = (email: OutgoingEmail) => Promise<SendResult>;

export const RESEND_ENDPOINT = "https://api.resend.com/emails";
export const SEND_TIMEOUT_MS = 6000;
const USER_AGENT = "snb-early-access/1";

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface MailerOptions {
  apiKey: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export function createResendMailer({ apiKey, fetchImpl = fetch, timeoutMs = SEND_TIMEOUT_MS }: MailerOptions): Mailer {
  return async (email) => {
    // The values are validated upstream; this is the last line before the wire.
    const lines = [email.from, email.to, email.subject, email.replyTo ?? "", email.idempotencyKey];
    for (const [name, value] of Object.entries(email.headers ?? {})) lines.push(name, value);
    if (lines.some(hasLineBreak)) return { ok: false, error: "bad-header" };

    try {
      const response = await fetchImpl(RESEND_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "User-Agent": USER_AGENT,
          "Idempotency-Key": email.idempotencyKey,
        },
        body: JSON.stringify({
          from: email.from,
          to: [email.to],
          subject: email.subject,
          html: email.html,
          text: email.text,
          ...(email.replyTo ? { reply_to: email.replyTo } : {}),
          ...(email.headers ? { headers: email.headers } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
        // A response the server redirects is not one we sent the key to again.
        redirect: "error",
        cache: "no-store",
      });
      if (!response.ok) {
        let detail: string | undefined;
        try {
          const name = ((await response.json()) as { name?: unknown }).name;
          if (typeof name === "string" && /^[a-z_]{1,60}$/.test(name)) detail = name;
        } catch {
          // No readable body: the status alone is the answer.
        }
        return { ok: false, error: `http-${response.status}`, ...(detail ? { detail } : {}) };
      }
      let id: string | null = null;
      try {
        const body = (await response.json()) as { id?: unknown };
        id = typeof body.id === "string" ? body.id : null;
      } catch {
        // An accepted send with an unreadable body is still sent.
      }
      return { ok: true, id };
    } catch (error) {
      const name = (error as { name?: string })?.name;
      return { ok: false, error: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network" };
    }
  };
}
