import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Every back control outside Me is a 44px target (the accessibility floor).
 * `Button size="sm"` is 36px (`h-9`), so each of these adds `min-h-11`, which
 * wins over the fixed height. A source check rather than a render: four of
 * these screens need a session, a sync queue and a clock to mount. When the
 * shared back button (components/ui/back-button.tsx) replaces them, this list
 * goes with them.
 */
const BACK_CONTROLS: Array<{ file: string; control: RegExp }> = [
  { file: "app/(athlete)/today/feedback/feedback-screen.tsx", control: /<Button[^<]*aria-label="Back"/ },
  { file: "app/(athlete)/lift/[exerciseId]/lift-screen.tsx", control: /<Button[^<]*aria-label="Back"/ },
  {
    file: "app/(athlete)/history/[sessionId]/session-detail.tsx",
    control: /<Button[^<]*aria-label="Back to History"/,
  },
  { file: "app/(athlete)/history/clips/[setId]/clip-detail.tsx", control: /<Button[^<]*aria-label="Back to Clips"/ },
  { file: "app/(athlete)/today/program/program-screen.tsx", control: /<Link href="\/today"[^<]*/ },
];

describe("back controls outside Me", () => {
  it.each(BACK_CONTROLS)("$file is at least 44px tall", ({ file, control }) => {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    const match = source.match(control);
    expect(match, `no back control found in ${file}`).not.toBeNull();
    expect(match![0]).toContain("min-h-11");
  });
});
