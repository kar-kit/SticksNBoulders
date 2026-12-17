import { fetchSetFacts, resetSetFacts } from "./set-facts";

const appwrite = vi.hoisted(() => ({ listRows: vi.fn() }));
vi.mock("@/appwrite/browser-client", () => ({
  browserAppwrite: () => ({ tables: { listRows: appwrite.listRows }, databaseId: "db" }),
}));

const stamp = (athleteId: string) => [`read("user:${athleteId}")`, `update("user:${athleteId}")`, `delete("user:${athleteId}")`];
const row = (id: string, over: Record<string, unknown> = {}) => ({
  $id: id,
  $permissions: stamp("joey"),
  athlete_id: "joey",
  exercise_id: "squat",
  session_id: "s1",
  set_index: 4,
  logged_at: "2026-12-12T09:00:00.000Z",
  ...over,
});

/** The first query is the set itself; the next are its siblings in the session. */
const answer = (sets: unknown[], siblings: unknown[]) =>
  appwrite.listRows.mockImplementation(async ({ queries }: { queries: string[] }) =>
    queries.some((query) => query.includes('"attribute":"session_id"')) ? { rows: siblings } : { rows: sets },
  );

beforeEach(() => {
  vi.clearAllMocks();
  resetSetFacts();
});

describe("what a waiting clip's set looks like", () => {
  it("gives the exercise, the day and the set's place among that exercise's sets in the session", async () => {
    // Index 4 in the session, but the third squat set: indexes 1 and 2 are other lifts' rows.
    answer([row("set-a")], [row("w", { set_index: 0 }), row("x", { set_index: 2 }), row("set-a"), row("y", { set_index: 7 })]);
    const found = await fetchSetFacts("joey", ["set-a"]);
    expect(found.get("set-a")).toEqual({ exerciseId: "squat", setNumber: 3, loggedAt: Date.parse("2026-12-12T09:00:00.000Z") });
  });

  it("asks for the columns it uses and no others, so no load, notes or coach name comes down", async () => {
    answer([row("set-a")], [row("set-a")]);
    await fetchSetFacts("joey", ["set-a"]);
    for (const [{ queries }] of appwrite.listRows.mock.calls) {
      const select = (queries as string[]).find((query) => query.startsWith('{"method":"select"'));
      expect(select).toBeDefined();
      expect(select).not.toMatch(/load_kg|notes|reps|rpe|coach/);
    }
  });

  it("drops a row that is not this athlete's, or that cannot be vouched for", async () => {
    answer([row("theirs", { athlete_id: "someone-else" }), row("forged", { $permissions: stamp("someone-else") })], []);
    expect((await fetchSetFacts("joey", ["theirs", "forged"])).size).toBe(0);
  });

  it("leaves the set number out when the siblings cannot be read, and keeps the rest", async () => {
    appwrite.listRows.mockImplementation(async ({ queries }: { queries: string[] }) => {
      if (queries.some((query) => query.includes('"attribute":"session_id"'))) throw new Error("offline");
      return { rows: [row("set-a")] };
    });
    expect((await fetchSetFacts("joey", ["set-a"])).get("set-a")).toMatchObject({ exerciseId: "squat", setNumber: null });
  });

  it("returns nothing when offline, and never throws", async () => {
    appwrite.listRows.mockRejectedValue(new TypeError("Failed to fetch"));
    expect((await fetchSetFacts("joey", ["set-a"])).size).toBe(0);
  });

  it("does not ask again for a set it already knows", async () => {
    answer([row("set-a")], [row("set-a")]);
    await fetchSetFacts("joey", ["set-a"]);
    appwrite.listRows.mockClear();
    expect((await fetchSetFacts("joey", ["set-a"])).has("set-a")).toBe(true);
    expect(appwrite.listRows).not.toHaveBeenCalled();
  });

  it("asks for nothing without an athlete or a set", async () => {
    expect((await fetchSetFacts("", ["set-a"])).size).toBe(0);
    expect((await fetchSetFacts("joey", [])).size).toBe(0);
    expect(appwrite.listRows).not.toHaveBeenCalled();
  });
});
