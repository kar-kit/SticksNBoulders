import type { Metadata } from "next";
import { MockShell } from "@/components/mock/shell/mock-shell";

/**
 * THROWAWAY UI mock-up (branch `ui-mockup`). Static, fake data, no auth, no
 * Appwrite. Never merged, never deployed.
 */
export const metadata: Metadata = {
  title: "SnB mock-up",
  robots: { index: false, follow: false },
};

export default function MockLayout({ children }: { children: React.ReactNode }) {
  return <MockShell>{children}</MockShell>;
}
