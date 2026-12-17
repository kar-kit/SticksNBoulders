import { qaBuildLabel } from "@/lib/qa/flag";

/**
 * A thin strip fixed to the top of every screen of a QA build, so a QA tab or
 * home-screen app cannot be mistaken for the real one. It does not take clicks
 * and takes no layout space, so it changes nothing underneath it.
 *
 * Only app/layout.tsx renders it, and only when NEXT_PUBLIC_SNB_QA is "1".
 */
export function QaBanner({ buildId }: { buildId: string | undefined }) {
  return (
    <div
      role="status"
      data-qa-banner
      className="pointer-events-none fixed left-0 right-0 z-[100] flex h-4 items-center justify-center bg-amber-400 font-mono text-[10px] font-medium uppercase leading-none tracking-wider text-black"
      style={{ top: "env(safe-area-inset-top, 0px)" }}
    >
      QA build {qaBuildLabel(buildId)}
    </div>
  );
}
