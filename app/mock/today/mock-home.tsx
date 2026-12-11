"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FeedbackIcon, ProgramIcon, ScaleIcon } from "@/components/mock/shell/mock-icons";
import { BODYWEIGHT, COACH_NOTE, SESSION_LABEL, TODAY_SESSION, UNREAD_FEEDBACK } from "@/lib/mock/data";
import { BestLifts } from "./best-lifts";
import { BodyweightSheet } from "./bodyweight-sheet";

const SQUARE =
  "athlete:tap flex aspect-square min-h-[44px] flex-col items-center justify-center gap-2 rounded-card border border-border bg-surface p-3 text-center";

/**
 * Home, the old Today. The session and its Start button come first, then a row
 * of square shortcuts, then the best-lifts stats. "Mark a day as not training"
 * is gone from here; it lives in Me.
 */
export function MockHome() {
  const [weight, setWeight] = useState<{ kg: number; when: string }>({
    kg: BODYWEIGHT[0].kg,
    when: "yesterday",
  });
  const [sheet, setSheet] = useState(false);

  return (
    <div className="flex flex-1 flex-col gap-5 pt-3 pb-6">
      <header className="flex flex-col gap-1">
        <h1 className="m-0 text-display font-semibold">Fri 11 Dec</h1>
        <p className="m-0 text-body text-muted">{SESSION_LABEL}</p>
      </header>

      <section aria-label="Today's session" className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {TODAY_SESSION.map((lift) => (
            <li key={lift.name} className="flex flex-col gap-0.5">
              <span className="text-body font-semibold">{lift.name}</span>
              {lift.lines.map((line) => (
                <span key={line} className="text-ui text-muted">
                  {line}
                </span>
              ))}
            </li>
          ))}
        </ul>
        <p className="m-0 border-t border-border pt-3 text-ui" aria-label="Coach's note">
          {COACH_NOTE}
        </p>
      </section>

      <div className="flex flex-col gap-3">
        <Button size="xl" block>
          Start today&apos;s session
        </Button>
        <Button variant="secondary" block>
          Log something else
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Link href="/mock/today" className={SQUARE}>
          <ProgramIcon width={28} height={28} className="text-accent-fill" />
          <span className="text-body font-semibold">My program</span>
          <span className="text-ui text-muted-2">View</span>
        </Link>
        <Link href="/mock/today" className={SQUARE}>
          <FeedbackIcon width={28} height={28} className="text-accent-fill" />
          <span className="text-body font-semibold">Coach feedback</span>
          <span className="flex items-center gap-2 text-ui font-semibold text-accent-fill">
            <span aria-hidden className="size-2 rounded-full bg-accent-fill" />
            {UNREAD_FEEDBACK} new
          </span>
        </Link>
        <button type="button" onClick={() => setSheet(true)} className={SQUARE}>
          <ScaleIcon width={28} height={28} className="text-accent-fill" />
          <span className="text-body font-semibold">Bodyweight</span>
          <span className="text-ui text-muted-2 tabular-nums">
            {weight.kg} kg · {weight.when}
          </span>
        </button>
      </div>

      <BestLifts />

      {sheet ? (
        <BodyweightSheet
          lastKg={weight.kg}
          lastWhen={weight.when}
          onClose={() => setSheet(false)}
          onSave={(kg) => {
            setWeight({ kg, when: "just now" });
            setSheet(false);
          }}
        />
      ) : null}
    </div>
  );
}
