// @vitest-environment node
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyOffsitePrune, planOffsitePrune } from "./offsite-prune";

const NOW = new Date("2026-11-29T12:00:00.000Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const dirName = (iso: string) => iso.replace(/[:.]/g, "-");

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "offsite-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function dump(age: number, clips: string[], options: { manifest?: boolean } = {}) {
  const takenAt = daysAgo(age);
  const dir = join(root, dirName(takenAt));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "files.json"), JSON.stringify(clips.map((id) => ({ $id: id, bucketId: "set_videos" }))));
  if (options.manifest !== false) await writeFile(join(dir, "manifest.json"), JSON.stringify({ formatVersion: 2, takenAt }));
  return dirName(takenAt);
}

async function clip(id: string) {
  await mkdir(join(root, "files", "set_videos"), { recursive: true });
  await writeFile(join(root, "files", "set_videos", id), id);
}

const clips = async () => (await readdir(join(root, "files", "set_videos"))).sort();

describe("offsite prune", () => {
  it("removes dumps older than 30 days and only the clips nothing kept names", async () => {
    const old1 = await dump(40, ["erased", "shared"]);
    const old2 = await dump(35, ["shared"]);
    const recent = await dump(10, ["shared", "recent"]);
    const newest = await dump(1, ["recent"]);
    for (const id of ["erased", "shared", "recent", "inflight"]) await clip(id);

    const plan = await planOffsitePrune(root, { now: NOW });
    expect(plan.prune.map((p) => p.name)).toEqual([old1, old2]);
    expect(plan.keep).toEqual([recent, newest]);
    expect(plan.blobs).toEqual([{ bucketId: "set_videos", fileId: "erased" }]);

    await applyOffsitePrune(root, plan);
    expect((await readdir(root)).sort()).toEqual(["files", recent, newest].sort());
    // "inflight" is named by nothing (its dump's manifest has not arrived): kept.
    expect(await clips()).toEqual(["inflight", "recent", "shared"]);
  });

  it("is a dry run until applied", async () => {
    await dump(40, ["erased"]);
    await dump(1, []);
    await clip("erased");
    const before = (await readdir(root)).sort();
    await planOffsitePrune(root, { now: NOW });
    expect((await readdir(root)).sort()).toEqual(before);
    expect(await clips()).toEqual(["erased"]);
  });

  it("never prunes the newest dump, however old", async () => {
    const only = await dump(90, ["a"]);
    await clip("a");
    const plan = await planOffsitePrune(root, { now: NOW });
    expect(plan.prune).toEqual([]);
    expect(plan.keep).toEqual([only]);
    expect(plan.blobs).toEqual([]);
  });

  it("leaves a directory without a manifest alone", async () => {
    const partial = await dump(60, ["x"], { manifest: false });
    await dump(1, []);
    const plan = await planOffsitePrune(root, { now: NOW });
    expect(plan.prune).toEqual([]);
    await applyOffsitePrune(root, plan);
    expect(await readdir(root)).toContain(partial);
  });

  it("deletes no clip when a kept dump's file list is unreadable, but still prunes old dumps", async () => {
    await dump(40, ["erased"]);
    const kept = await dump(1, []);
    await writeFile(join(root, kept, "files.json"), "{ not json");
    await clip("erased");
    const plan = await planOffsitePrune(root, { now: NOW });
    expect(plan.prune).toHaveLength(1);
    expect(plan.blobs).toEqual([]);
    expect(plan.blobsRefused).toMatch(/cannot read/);
    await applyOffsitePrune(root, plan);
    expect(await clips()).toEqual(["erased"]);
  });

  it("refuses a window under a day", async () => {
    await expect(planOffsitePrune(root, { now: NOW, days: 0 })).rejects.toThrow(/at least 1/);
  });
});
