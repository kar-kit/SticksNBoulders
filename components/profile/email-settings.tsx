"use client";

import { useEffect, useState } from "react";
import { readEmailPrefsClient, saveEmailPrefsClient } from "@/lib/email/prefs-client";
import { Group, SwitchRow } from "./settings-list";
import { MailIcon } from "@/components/ui/settings-icons";
import { defaultEmailPrefs, visibleGroups, type EmailPrefs, type PrefKind } from "@/lib/email/prefs";

/**
 * EMAIL, everyone: which emails Sticks N Boulders may send, one switch per
 * kind, and a master switch above them.
 *
 * Shown to every account, because the athlete switches matter to athletes and
 * a coach is usually also an athlete. The coach switches appear only for
 * someone who coaches, so a pure athlete is not shown switches for emails they
 * can never get. Role is a relationship, not an account type
 * (lib/auth/mode.ts), so `isCoach` is "has athletes linked, or chose coach".
 *
 * The master switch stops everything below it but leaves each switch where it
 * was, so turning it back on restores the person's earlier choices. The
 * per-kind switches are disabled, not hidden, while it is off, so it is clear
 * why they do nothing.
 *
 * Saving is optimistic and sends only the switch that changed, so two quick
 * taps never overwrite each other. A failed save puts the switch back and
 * says so. The section carries id="email": the footer link in every email
 * points here (lib/marketing/email/kit/layout.ts MANAGE_PATH).
 */

type Load = "loading" | "ready" | "failed";

export function EmailSettings({ email, isCoach }: { email: string; isCoach: boolean }) {
  const [load, setLoad] = useState<Load>("loading");
  const [prefs, setPrefs] = useState<EmailPrefs>(defaultEmailPrefs);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void readEmailPrefsClient()
      .then((found) => {
        if (cancelled) return;
        setPrefs(found);
        setLoad("ready");
      })
      .catch(() => {
        if (!cancelled) setLoad("failed");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const change = async (apply: (current: EmailPrefs) => EmailPrefs, send: () => Promise<EmailPrefs>) => {
    const previous = prefs;
    setPrefs(apply(prefs));
    setNote(null);
    try {
      await send();
    } catch {
      // Back to what it was, and say so: a switch that looks saved and is not
      // is the worst outcome this section can have.
      setPrefs(previous);
      setNote("Couldn’t save that. Try again.");
    }
  };

  const toggleMaster = () => {
    const on = !prefs.on;
    return change((p) => ({ ...p, on }), () => saveEmailPrefsClient({ on }));
  };

  const toggleKind = (kind: PrefKind) => {
    const value = !prefs.kinds[kind];
    return change(
      (p) => ({ ...p, kinds: { ...p.kinds, [kind]: value } }),
      () => saveEmailPrefsClient({ kinds: { [kind]: value } }),
    );
  };

  return (
    // Group renders the <section id="email">: the footer link of every email
    // lands here (/me/email redirects to /me/notifications#email), and the
    // notifications screen scrolls this element into view.
    <Group
      id="email"
      label="Email"
      note={
        <>
          Choose which emails Sticks N Boulders sends to {email}. Password resets and account messages always
          send.
        </>
      }
    >
      {load === "loading" ? (
        <p className="m-0 px-3.5 py-3 text-body text-muted" aria-busy>
          Loading your email settings…
        </p>
      ) : load === "failed" ? (
        <p role="alert" className="m-0 px-3.5 py-3 text-body text-muted">
          Couldn’t load your email settings. Reload the page to try again.
        </p>
      ) : (
        <>
          <SwitchRow
            icon={<MailIcon />}
            label="Email notifications"
            hint={prefs.on ? "Turn this off to stop every email below." : "Off. Nothing below is sent to you."}
            checked={prefs.on}
            onChange={toggleMaster}
          />
          {visibleGroups(isCoach).map((group) => (
            <SwitchRow
              key={group.kind}
              label={group.label}
              hint={group.hint}
              checked={prefs.kinds[group.kind]}
              disabled={!prefs.on}
              onChange={() => toggleKind(group.kind)}
            />
          ))}
        </>
      )}
      {note ? (
        <p role="status" className="m-0 px-3.5 py-3 text-ui text-muted">
          {note}
        </p>
      ) : null}
    </Group>
  );
}
