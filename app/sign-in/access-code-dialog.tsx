"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FieldLabel, TextField } from "@/components/ui/input";
import { normaliseAccessCode } from "@/lib/access/access-code";
import { failureMessage, type AuthFailure } from "@/lib/auth/errors";
import { releaseKeyboard } from "@/lib/ui/keyboard-gap";

/**
 * The popup that stands in front of "Create account" (docs/access-codes.md).
 *
 * Mounted means open, so the form shows it by rendering it. It asks for the
 * early-access code and hands what was typed to `onContinue`, which asks the
 * server whether the code looks usable (POST /api/signup/check). It decides
 * nothing itself.
 *
 * It is UX, never the gate. Closing it without a code, by Escape or a click on
 * the backdrop, is `onBack`: the form goes back to sign-in mode, so there is
 * nothing to bypass into. And a person who got past it some other way still
 * meets the claim inside POST /api/signup.
 *
 * Built on the repo's `Dialog`, the native `<dialog>` opened with `showModal()`:
 * the page behind goes inert, focus stays inside, the heading names it, and
 * focus returns to what opened it. Motion is the Dialog's, which respects
 * prefers-reduced-motion.
 *
 * The iPhone keyboard (F24, lib/ui/keyboard-gap.ts). Two things keep it from
 * leaving a keyboard-sized gap. It sits near the top on a phone, so its buttons
 * are above the keyboard rather than under it. And on the way out it blurs the
 * field first, so the keyboard closes while the field is still in the page, then
 * puts the document back where it was when the popup opened. It cannot use
 * `useKeyboardGapGuard`: that resets the document to the top on every focus
 * change, which is right for the pinned athlete shell and wrong for a page that
 * scrolls.
 */

export interface AccessCodeDialogProps {
  /** What was typed last time, so "change code" starts from it. */
  initialCode: string;
  /** Why the last attempt did not get through, if it did not. */
  error: AuthFailure | null;
  /** A check is in flight. */
  checking: boolean;
  onContinue: (typed: string) => void;
  /** "I already have an account", Escape, and a click on the backdrop. */
  onBack: () => void;
}

export function AccessCodeDialog({ initialCode, error, checking, onContinue, onBack }: AccessCodeDialogProps) {
  const titleId = useId();
  const sentenceId = useId();
  const fieldId = useId();
  const errorId = useId();
  const [typed, setTyped] = useState(initialCode);
  const scrolledTo = useRef(0);

  useEffect(() => {
    scrolledTo.current = window.scrollY;
    return () => {
      releaseKeyboard();
      const back = scrolledTo.current;
      requestAnimationFrame(() => {
        if (window.scrollY !== back) window.scrollTo(0, back);
      });
    };
  }, []);

  /** "ea 4f7k2x9m" becomes "EA-4F7K2X9M" as soon as it can; anything else stays as typed. */
  function tidy(value: string) {
    const normalised = normaliseAccessCode(value);
    if (normalised) setTyped(normalised);
  }

  const invalid = error !== null;

  return (
    <Dialog labelledBy={titleId} onClose={onBack} size="sm" feel="athlete" placement="top-on-phone">
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!checking) onContinue(typed);
        }}
      >
        <h2 id={titleId} className="m-0 text-title font-semibold">
          Enter your early-access code
        </h2>
        <p id={sentenceId} className="m-0 text-body leading-snug text-muted">
          Sticks N Boulders is early access, and your coach gave you a code to get in.
        </p>

        <div className="flex flex-col gap-2">
          <FieldLabel htmlFor={fieldId}>Early access code</FieldLabel>
          <TextField
            id={fieldId}
            size="lg"
            type="text"
            inputMode="text"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onBlur={(e) => tidy(e.target.value)}
            onPaste={(e) => {
              const normalised = normaliseAccessCode(e.clipboardData.getData("text"));
              if (!normalised) return;
              e.preventDefault();
              setTyped(normalised);
            }}
            invalid={invalid}
            aria-describedby={invalid ? `${sentenceId} ${errorId}` : sentenceId}
            // Not a credential: stops password managers and the keyboard's
            // history offering somebody else's code.
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            // Shown in capitals as it is typed; the value is normalised on
            // blur and paste, and again before it is sent.
            className="uppercase"
            placeholder="EA-4F7K2X9M"
          />
          {error ? (
            <p id={errorId} role="alert" className="m-0 text-ui leading-snug text-foreground">
              {failureMessage(error)}
            </p>
          ) : null}
        </div>

        <Button type="submit" size="xl" block disabled={checking} aria-busy={checking || undefined}>
          Continue
        </Button>
        <button type="button" onClick={onBack} className="h-10 text-body font-semibold text-accent-fill">
          I already have an account
        </button>
      </form>
    </Dialog>
  );
}
