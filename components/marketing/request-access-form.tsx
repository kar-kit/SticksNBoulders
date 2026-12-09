"use client";

import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { ATHLETE_BANDS, EARLY_ACCESS_CONSENT } from "@/lib/marketing/leads";
import { REQUEST_ACCESS_HREF } from "@/lib/marketing/config";

/**
 * The sign-up. One field is required (email); the athlete count is optional
 * because asking for more than that costs sign-ups, and it is the one thing
 * that sizes video storage.
 *
 * The line under the form is the offer, in the same words wherever the form
 * appears, and it names every use the address is put to: a confirmation now and
 * a message when places open (their consent to those is the sign-up itself).
 * The words are EARLY_ACCESS_CONSENT, which the server stores with the request,
 * so what the person read and what the record says cannot drift apart.
 *
 * Three ways it can end, each said plainly: stored, a typo in the address, or
 * the server could not keep it, in which case the person is handed the email
 * route instead of a dead end.
 */

type Phase = "idle" | "sending" | "done" | "invalid" | "failed";

const FIELD =
  "h-14 w-full rounded-control border border-border bg-surface px-4 text-action text-foreground " +
  "placeholder:text-muted-2 focus-visible:border-accent-line focus-visible:outline-2 " +
  "focus-visible:outline-offset-2 focus-visible:outline-accent-line";

export function RequestAccessForm({ source, className = "" }: { source: string; className?: string }) {
  const id = useId();
  const [phase, setPhase] = useState<Phase>("idle");
  const [sentTo, setSentTo] = useState("");

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (phase === "sending") return;
    const data = new FormData(event.currentTarget);
    const email = String(data.get("email") ?? "").trim();
    setPhase("sending");
    try {
      const res = await fetch("/api/request-access", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email,
          athletes: data.get("athletes") || undefined,
          website: data.get("website") || undefined,
          source,
        }),
      });
      if (res.ok) {
        setSentTo(email);
        setPhase("done");
      } else {
        setPhase(res.status === 400 ? "invalid" : "failed");
      }
    } catch {
      setPhase("failed");
    }
  }

  if (phase === "done") {
    return (
      <div
        className={`rounded-card border border-success/50 bg-success/10 p-5 ${className}`}
        role="status"
      >
        <p className="m-0 text-title font-semibold">You are on the list.</p>
        <p className="m-0 mt-1 text-ui text-muted">
          We will email {sentTo} when founding places open, and reply if you write to us. No newsletter, nothing else.
        </p>
      </div>
    );
  }

  const sending = phase === "sending";
  return (
    <form onSubmit={onSubmit} noValidate className={className} aria-describedby={`${id}-note`}>
      <div className="flex flex-col gap-3 sm:flex-row">
        <label htmlFor={`${id}-email`} className="sr-only">
          Email address
        </label>
        <input
          id={`${id}-email`}
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          required
          placeholder="you@yourgym.com"
          aria-invalid={phase === "invalid"}
          className={`${FIELD} sm:flex-1`}
        />
        {/* Humans never see this. Scripts that fill every input do. */}
        <div className="absolute -left-[9999px]" aria-hidden>
          <label>
            Website
            <input name="website" type="text" tabIndex={-1} autoComplete="off" />
          </label>
        </div>
        <button
          type="submit"
          disabled={sending}
          className="inline-flex h-14 shrink-0 items-center justify-center whitespace-nowrap rounded-control bg-accent-fill px-6 text-title font-bold text-on-accent transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line disabled:bg-surface-2 disabled:text-muted-2"
        >
          {sending ? "Sending" : "Request access"}
        </button>
      </div>

      <div className="mt-3 flex items-center gap-3">
        <label htmlFor={`${id}-athletes`} className="font-mono text-meta uppercase tracking-[0.1em] text-muted-2">
          Athletes you coach
        </label>
        <select
          id={`${id}-athletes`}
          name="athletes"
          defaultValue=""
          className="h-11 rounded-control border border-border bg-surface px-3 text-ui text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
        >
          <option value="">Optional</option>
          {ATHLETE_BANDS.map((band) => (
            <option key={band} value={band}>
              {band}
            </option>
          ))}
        </select>
      </div>

      <p id={`${id}-note`} className="m-0 mt-3 text-note text-muted" aria-live="polite">
        {phase === "invalid" && <span className="text-foreground">That email does not look right. Check it and try again. </span>}
        {phase === "failed" && (
          <span className="text-foreground">
            We could not save that just now.{" "}
            <a href={REQUEST_ACCESS_HREF} className="text-accent-fill underline underline-offset-2">
              Email us instead
            </a>
            .{" "}
          </span>
        )}
        {EARLY_ACCESS_CONSENT.text}{" "}
        <Link href="/privacy" className="underline underline-offset-2 hover:text-foreground">
          Privacy Policy
        </Link>
        .
      </p>
    </form>
  );
}
