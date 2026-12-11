import { describe, expect, it, vi } from "vitest";
import { memoryOutbox } from "@/lib/email/producers/memory-outbox";
import { runWeeklyCli, type Live } from "./cli";
import { demoAthletes, fixtureSource } from "./fixture-source";

const SUNDAY_EVENING = new Date("2026-12-13T18:00:05Z");

function harness(argv: string[], live: (() => Live | null) | null = () => null, now: Date = SUNDAY_EVENING) {
  const out: string[] = [];
  const err: string[] = [];
  const code = runWeeklyCli({ argv, now: () => now, out: (l) => out.push(l), err: (l) => err.push(l), live: live ?? (() => null) });
  return { out, err, code };
}

describe("npm run email:weekly -- --dry-run, against fakes", () => {
  it("with no Appwrite configuration, runs the built-in fixture and says so on the first line", async () => {
    const h = harness(["--dry-run"]);
    expect(await h.code).toBe(0);
    expect(h.out[0]).toBe("source: built-in fixture (no Appwrite configuration in this environment)");
    expect(h.out.join("\n")).toContain("would queue 2");
  });

  it("prints counts only: no name, no address, no id", async () => {
    const h = harness(["--dry-run", "--fixture"]);
    await h.code;
    const text = h.out.join("\n");
    expect(text).toContain("candidates 5");
    expect(text).toContain("with a finished session 2");
    expect(text).toContain("no finished session 3");
    expect(text).not.toMatch(/Athlete|fx_|@|Sam /);
    expect(h.err).toEqual([]);
  });

  it("--fixture alone is a dry run for the demo week, whatever today is", async () => {
    const h = harness(["--fixture"], null, new Date("2027-06-01T12:00:00Z"));
    expect(await h.code).toBe(0);
    expect(h.out.join("\n")).toContain("week of 2026-12-07 (dry run: nothing written)");
  });

  it("--now shows what a run at that moment would do, including the late skip", async () => {
    const h = harness(["--dry-run", "--fixture", "--now", "2026-12-14T09:00:00Z"]);
    expect(await h.code).toBe(0);
    expect(h.out.join("\n")).toContain("late");
    const ontime = harness(["--dry-run", "--fixture", "--now", "2026-12-13T18:00:00Z"]);
    await ontime.code;
    expect(ontime.out.join("\n")).toContain("would queue 2");
  });

  it("with Appwrite configured it reads it and writes nothing without --yes", async () => {
    const outbox = memoryOutbox();
    const h = harness(["--dry-run"], () => ({ source: fixtureSource(demoAthletes()), outbox }));
    expect(await h.code).toBe(0);
    expect(h.out[0]).toBe("source: Appwrite (read only)");
    expect(outbox.rows.size).toBe(0);
  });

  it("no flags at all is the same dry run", async () => {
    const outbox = memoryOutbox();
    const h = harness([], () => ({ source: fixtureSource(demoAthletes()), outbox }));
    await h.code;
    expect(outbox.rows.size).toBe(0);
    expect(h.out.join("\n")).toContain("dry run");
  });
});

describe("--yes", () => {
  it("queues the rows, still sends nothing, and says how many", async () => {
    const outbox = memoryOutbox();
    const h = harness(["--yes", "--week", "2026-12-07"], () => ({ source: fixtureSource(demoAthletes()), outbox }));
    expect(await h.code).toBe(0);
    expect(outbox.rows.size).toBe(2);
    expect(h.out.join("\n")).toContain("queued 2, already queued 0");
    expect(h.out[0]).toBe("source: Appwrite");
  });

  it("with no Appwrite configuration it queues nothing and exits 2", async () => {
    const h = harness(["--yes"]);
    expect(await h.code).toBe(2);
    expect(h.err.join("\n")).toContain("nothing queued");
  });

  it("exits 1 when an athlete failed", async () => {
    const outbox = memoryOutbox();
    outbox.failWith = new Error("table not found");
    const h = harness(["--yes", "--week", "2026-12-07"], () => ({ source: fixtureSource(demoAthletes()), outbox }));
    expect(await h.code).toBe(1);
    expect(h.out.join("\n")).toContain("failed 2");
  });
});

describe("what it refuses", () => {
  it.each([
    [["--yes", "--dry-run"], /contradict/],
    [["--yes", "--fixture"], /never writes/],
    [["--yes", "--now", "2026-12-13T18:00:00Z"], /dry runs only/],
    [["--now", "yesterday"], /ISO instant/],
    [["--week"], /needs a Monday/],
    [["--bogus"], /unknown option/],
    [["--dry-run", "--fixture", "--week", "2026-12-08"], /Monday/],
  ])("%j exits 2 with a reason", async (argv, reason) => {
    const h = harness(argv);
    expect(await h.code).toBe(2);
    expect(h.err.join("\n")).toMatch(reason);
  });

  it("never touches the live source for a fixture run", async () => {
    const live = vi.fn(() => null);
    await harness(["--fixture"], live).code;
    expect(live).not.toHaveBeenCalled();
  });
});
