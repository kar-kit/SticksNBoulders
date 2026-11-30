import type { AccessCodeView, PersonView } from "../appwrite/documents/access-code-admin";
import type { AdminCore } from "./handler";

/**
 * An in-memory stand-in for the access-code core, for the browser check
 * (ui-check.mts) and nothing else. It never imports Appwrite, so it cannot
 * reach the live project however it is run.
 *
 * Its rows deliberately carry extra properties an Appwrite user has (email,
 * phone) that the real PersonView must not. The handler is supposed to drop
 * them, and the browser check asserts none of them reaches the page.
 */
export const TRAP_EMAIL = "trap.person@example.invalid";
export const TRAP_PHONE = "+447700900123";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export function createFakeCore(now: () => number = Date.now) {
  const iso = (offsetMs: number) => new Date(now() + offsetMs).toISOString();

  const coaches = [
    { coachId: "coach-ruairi", name: "Ruairi" },
    { coachId: "coach-sam", name: "Sam" },
  ];

  const person = (over: Partial<PersonView>): PersonView => ({
    userId: "u-x",
    displayName: "Someone",
    registeredAt: iso(-3 * DAY),
    lastAccessedAt: iso(-2 * HOUR),
    accountStatus: "active",
    role: "athlete",
    coachName: null,
    viaCode: null,
    // Not part of the contract; here to prove the handler strips it.
    ...({ email: TRAP_EMAIL, phone: TRAP_PHONE } as object),
    ...over,
  });

  const people: PersonView[] = [
    person({ userId: "u-1", displayName: "Maya T", viaCode: "EA-7K2M9XQD", coachName: "Ruairi", registeredAt: iso(-1 * DAY), lastAccessedAt: iso(-20 * 60_000) }),
    person({ userId: "u-2", displayName: "Dev", role: "coach", registeredAt: iso(-9 * DAY), lastAccessedAt: null, viaCode: "EA-3NVB6H2R" }),
    person({ userId: "u-3", displayName: "<img src=x onerror=alert(1)>", role: "none", accountStatus: "blocked", registeredAt: iso(-20 * DAY) }),
  ];

  const codes: AccessCodeView[] = [
    { code: "EA-7K2M9XQD", label: "Maya", status: "claimed", coachId: "coach-ruairi", coachName: "Ruairi", createdAt: iso(-4 * DAY), expiresAt: iso(10 * DAY), claimedAt: iso(-1 * DAY), claimant: people[0] },
    { code: "EA-3NVB6H2R", label: "Dev", status: "claimed", coachId: null, coachName: null, createdAt: iso(-10 * DAY), expiresAt: iso(4 * DAY), claimedAt: iso(-9 * DAY), claimant: people[1] },
    { code: "EA-9PQRW4TS", label: "Jo", status: "active", coachId: "coach-sam", coachName: "Sam", createdAt: iso(-1 * DAY), expiresAt: iso(13 * DAY), claimedAt: null, claimant: null },
    { code: "EA-2XXHJ8CK", label: null, status: "expired", coachId: null, coachName: null, createdAt: iso(-30 * DAY), expiresAt: iso(-16 * DAY), claimedAt: null, claimant: null },
    { code: "EA-6TT5MFAB", label: "Pat", status: "revoked", coachId: "coach-ruairi", coachName: "Ruairi", createdAt: iso(-6 * DAY), expiresAt: iso(8 * DAY), claimedAt: null, claimant: null },
  ];

  let counter = 0;
  const calls = { issue: [] as unknown[], revoke: [] as string[] };

  const core: AdminCore = {
    listCoaches: async () => coaches,
    listAccessCodes: async () => codes.map((c) => ({ ...c })),
    listPeople: async () => people,
    issueAccessCode: async (input) => {
      calls.issue.push(input);
      const code = `EA-NEW${String(++counter).padStart(5, "0")}`.slice(0, 11);
      const expiresAt = iso(input.expiresInDays * DAY);
      const coach = coaches.find((c) => c.coachId === input.coachId) ?? null;
      codes.unshift({
        code,
        label: input.label ?? null,
        status: "active",
        coachId: coach?.coachId ?? null,
        coachName: coach?.name ?? null,
        createdAt: iso(0),
        expiresAt,
        claimedAt: null,
        claimant: null,
      });
      return { code, expiresAt };
    },
    revokeAccessCode: async (code) => {
      calls.revoke.push(code);
      const row = codes.find((c) => c.code === code);
      if (!row) return "not-found";
      if (row.status === "claimed") return "already-claimed";
      row.status = "revoked";
      return "revoked";
    },
  };

  return { core, calls, codes };
}
