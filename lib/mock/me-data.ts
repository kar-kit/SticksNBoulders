/** Fake data for the throwaway Me-tab mock-up. Nothing here is real. */

export const ME_USER = {
  name: "Joey Pang",
  initials: "JP",
  email: "joey@example.com",
  sex: "Male" as "Male" | "Female",
  units: "kg" as "kg" | "lb",
};

export const ME_COACH = {
  name: "Ruairi",
  initials: "R",
  linkedSince: "14 Sep 2026",
  inviteCode: "SNB-4K7Q2M",
};

export interface MockAthlete {
  id: string;
  name: string;
  initials: string;
  meta: string;
  held: boolean;
}

export const ME_ATHLETES: MockAthlete[] = [
  { id: "a1", name: "Aisha Khan", initials: "AK", meta: "Last trained today", held: false },
  { id: "a2", name: "Dan O’Brien", initials: "DO", meta: "Last trained yesterday", held: true },
  { id: "a3", name: "Priya Shah", initials: "PS", meta: "Last trained 3 days ago", held: false },
  { id: "a4", name: "Tom Walsh", initials: "TW", meta: "Sick day marked", held: false },
];

export const ME_TOKEN = {
  masked: "snb_••••••••••••3f9a",
  created: "Created 2 Dec 2026",
  lastUsed: "Last used yesterday",
};

export const ME_DOCS = {
  terms: "Accepted 14 Sep 2026",
  privacy: "Accepted 14 Sep 2026",
  age: "Confirmed 18 or over",
};

/** The athlete-side code box on the "no coach" state. Not a real code. */
export const ME_CODE_HINT = "SNB-XXXXXX";
