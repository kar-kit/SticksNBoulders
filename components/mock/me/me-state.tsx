"use client";

import { useSearchParams } from "next/navigation";

/**
 * Preview states for the mock-up. The state lives in `?state=` so a view can
 * be linked, and every link inside the Me tree carries it forward.
 */
export type MeState = "coach" | "athlete" | "no-coach" | "loading";

export const ME_STATES: readonly { key: MeState; label: string; note: string }[] = [
  { key: "coach", label: "Coach", note: "Has athletes. Coach mode chip shown. The default." },
  { key: "athlete", label: "Athlete with a coach", note: "Linked to Ruairi. No chip, no invite code, no athletes." },
  { key: "no-coach", label: "Athlete with no coach", note: "Coach row says “Link a coach” and asks for an invite code." },
  { key: "loading", label: "Loading", note: "Skeleton rows while data arrives." },
];

const KEYS = new Set<string>(ME_STATES.map((s) => s.key));

export function useMeState(): { state: MeState; withState: (path: string) => string } {
  const params = useSearchParams();
  const raw = params.get("state") ?? "";
  const state: MeState = KEYS.has(raw) ? (raw as MeState) : "coach";
  const withState = (path: string) => {
    if (!path.startsWith("/mock/me") || state === "coach") return path;
    return `${path}${path.includes("?") ? "&" : "?"}state=${state}`;
  };
  return { state, withState };
}
