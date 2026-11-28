"use client";

import { useId } from "react";
import { Button } from "@/components/ui/button";
import { ALPHA_COPY } from "./copy";

/** One screen, one button. Nothing is recorded: it is notice, not a choice. */
export function AlphaStep({ onDone }: { onDone: () => void }) {
  const headingId = useId();
  return (
    <section className="flex flex-1 flex-col gap-6" aria-labelledby={headingId}>
      <h1 id={headingId} className="m-0 text-display font-semibold">
        {ALPHA_COPY.heading}
      </h1>
      <p className="m-0 text-body">{ALPHA_COPY.body}</p>
      <Button size="xl" block className="mt-auto" onClick={onDone}>
        {ALPHA_COPY.submit}
      </Button>
    </section>
  );
}
