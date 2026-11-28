import { MePanel } from "./me-panel";
import { LegalLinks } from "@/components/legal/legal-links";
import { legalPagesOn } from "@/lib/marketing/flag";

export const metadata = { title: "Me — Sticks N Boulders" };

export default function MePage() {
  // With both legal flags unset this is exactly `<MePanel />`, as before: no
  // wrapper, no `null` sibling, so the precached page does not change.
  if (!legalPagesOn()) return <MePanel />;
  return (
    <>
      <MePanel />
      <LegalLinks className="pb-6" />
    </>
  );
}
