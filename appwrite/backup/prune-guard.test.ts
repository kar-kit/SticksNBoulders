import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_MAX_DELETIONS, PRUNE_BACKUP_MAX_HOURS, backupFreshness, maxDeletionsFrom } from "./prune-guard";

const NOW = new Date("2026-12-09T05:00:00.000Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "snb-prune-guard-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function dump(name: string, takenAt: string | null) {
  await mkdir(join(root, name), { recursive: true });
  if (takenAt !== null) await writeFile(join(root, name, "manifest.json"), JSON.stringify({ formatVersion: 2, takenAt }));
}

describe("backupFreshness (round-2 L4)", () => {
  it("passes with a dump from the 03:15 run, 2 hours old", async () => {
    await dump("2026-12-09T03-15-00-000Z", hoursAgo(2));
    const result = await backupFreshness(root, NOW);
    expect(result).toMatchObject({ ok: true });
    expect(result.ageHours).toBeCloseTo(2);
  });

  it("refuses when the newest dump is older than 26 hours, and accepts one just inside", async () => {
    await dump("2026-12-08T03-15-00-000Z", hoursAgo(PRUNE_BACKUP_MAX_HOURS + 1));
    expect((await backupFreshness(root, NOW)).ok).toBe(false);
    await dump("2026-12-08T04-15-00-000Z", hoursAgo(PRUNE_BACKUP_MAX_HOURS - 1));
    expect((await backupFreshness(root, NOW)).ok).toBe(true);
  });

  it("judges the NEWEST dump, so an old one beside a fresh one does not block", async () => {
    await dump("2026-12-01T03-15-00-000Z", hoursAgo(24 * 8));
    await dump("2026-12-09T03-15-00-000Z", hoursAgo(2));
    expect((await backupFreshness(root, NOW)).ok).toBe(true);
  });

  it("refuses with no dump at all, with a crashed one (no manifest), and with an undatable or future one", async () => {
    expect(await backupFreshness(join(root, "missing"), NOW)).toMatchObject({ ok: false, ageHours: null });
    await dump("crashed", null);
    expect((await backupFreshness(root, NOW)).ok).toBe(false);
    await dump("undatable", "not a date");
    expect((await backupFreshness(root, NOW)).ok).toBe(false);
    await dump("zzz-future", hoursAgo(-48));
    expect((await backupFreshness(root, NOW)).ok).toBe(false);
  });
});

describe("maxDeletionsFrom", () => {
  it("defaults to 200, takes a positive whole number, and ignores anything else", () => {
    expect(maxDeletionsFrom({})).toBe(DEFAULT_MAX_DELETIONS);
    expect(maxDeletionsFrom({ SNB_HEALTH_PRUNE_MAX_DELETIONS: "1000" })).toBe(1000);
    for (const bad of ["0", "-5", "ten", "1.5", ""]) {
      expect(maxDeletionsFrom({ SNB_HEALTH_PRUNE_MAX_DELETIONS: bad })).toBe(DEFAULT_MAX_DELETIONS);
    }
  });
});
