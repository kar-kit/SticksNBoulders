// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schema } from "../../appwrite/schema";
import { OTHER_PERSON, defaultExportDir, writeExport } from "./export";
import { A, B, C, world } from "./fixtures";

/**
 * The access export against an in-memory instance: what goes in, what never
 * does, and that it writes nothing back.
 */

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "dsar-export-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function everyFile(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out.push(join(entry.parentPath, entry.name));
  }
  return out;
}

const read = (dir: string, path: string) => readFile(join(dir, path), "utf8");
const readJson = async (dir: string, path: string) => JSON.parse(await read(dir, path));

describe("dsar export", () => {
  it("names its folder dsar-<id>-<UTC stamp>", () => {
    expect(defaultExportDir(A, new Date("2026-11-28T15:30:00.123Z"))).toBe("dsar-athA-20261128T153000Z");
  });

  it("is read-only against the instance", async () => {
    const store = world();
    const before = store.snapshot();
    await writeExport(store, A, { outDir: join(root, "out") });
    expect(store.mutations).toEqual([]);
    expect(store.snapshot()).toEqual(before);
  });

  it("writes one file per schema table into a 700 folder", async () => {
    const dir = join(root, "out");
    const result = await writeExport(world(), A, { outDir: dir, now: () => new Date("2026-11-28T12:00:00Z") });
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    const tables = (await readdir(join(dir, "tables"))).sort();
    expect(tables).toEqual(schema.tables.map((t) => `${t.id}.json`).sort());
    expect(result.rows.sets).toBe(2);
    expect(result.rows.set_comments).toBe(2);
    expect(result.rows.programs).toBe(1);
    expect(result.rows.invite_codes).toBe(0);
    for (const file of await everyFile(dir)) expect((await stat(file)).mode & 0o077).toBe(0);
    const manifest = await readJson(dir, "manifest.json");
    expect(manifest.generatedAt).toBe("2026-11-28T12:00:00.000Z");
    expect(manifest.schemaVersion).toBe(schema.version);
  });

  it("never includes the password hash", async () => {
    const dir = join(root, "out");
    await writeExport(world(), A, { outDir: dir });
    const account = await readJson(dir, "account.json");
    expect(account.email).toBe("alex@private.test");
    expect(account.signInProviders).toEqual([{ provider: "google", email: "alex@private.test" }]);
    for (const file of await everyFile(dir)) {
      const text = await readFile(file, "utf8");
      expect(text).not.toContain("argon2");
      expect(text).not.toContain("SECRETHASH");
    }
  });

  it("flags rows somebody else wrote, by display name, and never leaks their id or email", async () => {
    const dir = join(root, "out");
    const result = await writeExport(world(), A, { outDir: dir });
    const comments = await readJson(dir, "tables/set_comments.json");
    const coach = comments.rows.find((r: { id: string }) => r.id === "cmtCA");
    const own = comments.rows.find((r: { id: string }) => r.id === "cmtAA");
    expect(coach.writtenBy).toBe("Coach Cee");
    expect(coach.data.author_id).toBe(OTHER_PERSON);
    expect(coach.data.athlete_id).toBe(A);
    expect(own.writtenBy).toBe("you");
    expect(result.authoredByOthers).toBeGreaterThanOrEqual(4); // comment, review, read mark, max, 5 program rows
    const memberships = await readJson(dir, "memberships.json");
    expect(memberships.yourCircle).toEqual([{ role: "coach", name: "Coach Cee", since: "2026-10-01T08:00:00.000Z" }]);

    for (const file of await everyFile(dir)) {
      if (file.includes(`${join("files", "")}`) && !file.endsWith("manifest.json")) continue;
      const text = await readFile(file, "utf8");
      expect(text, file).not.toContain(C);
      expect(text, file).not.toContain(B);
      expect(text, file).not.toContain("cee@private.test");
      expect(text, file).not.toContain("bea@private.test");
    }
  });

  it("exports a self-reported max with its source marker, and not another athlete's max", async () => {
    const dir = join(root, "out");
    await writeExport(world(), A, { outDir: dir });
    const maxes = await readJson(dir, "tables/reference_maxes.json");
    expect(maxes.rows.map((r: { id: string }) => r.id).sort()).toEqual(["rmA", "rmA2"]);
    const reported = maxes.rows.find((r: { id: string }) => r.id === "rmA2");
    expect(reported.data).toMatchObject({ source: "self_reported", value_kg: 100, kind: "tested" });
    expect(reported.writtenBy).toBe("you");
    // The coach's row carries no marker, so the two can be told apart in the export.
    expect(maxes.rows.find((r: { id: string }) => r.id === "rmA").data.source).toBeUndefined();
  });

  it("exports their email switches and the emails planned for them, and not the coach's row about their session", async () => {
    const dir = join(root, "out");
    await writeExport(world(), A, { outDir: dir });
    const prefs = await readJson(dir, "tables/email_prefs.json");
    expect(prefs.rows.map((r: { id: string }) => r.id)).toEqual([A]);
    expect(prefs.rows[0].data).toMatchObject({ email_on: true, em_weekly_summary: false, updated_via: "settings" });
    const outbox = await readJson(dir, "tables/email_outbox.json");
    // One row: the weekly summary sent TO A. The coach's pending row is the coach's.
    expect(outbox.rows.map((r: { id: string }) => r.id)).toEqual(["eo_a_weekly"]);
    expect(outbox.rows[0].data).toMatchObject({ kind: "weekly_summary", status: "sent", recipient_id: A });
  });

  it("withholds credentials but says they exist", async () => {
    const dir = join(root, "out");
    await writeExport(world(), A, { outDir: dir });
    const push = (await readJson(dir, "tables/push_subscriptions.json")).rows[0].data;
    expect(push.endpoint).toBe("https://fcm.googleapis.com/[withheld]");
    expect(push.p256dh).toMatch(/withheld/);
    expect(push.auth).toMatch(/withheld/);
    expect(push.label).toBe("iPhone");
    const token = (await readJson(dir, "tables/api_tokens.json")).rows[0].data;
    expect(token.token_hash).toMatch(/withheld/);
    expect(token.label).toBe("laptop");
    const all = (await Promise.all((await everyFile(dir)).map((f) => readFile(f, "utf8")))).join("\n");
    expect(all).not.toContain("SECRETENDPOINT");
    expect(all).not.toContain("P256DHSECRET");
    expect(all).not.toContain("AUTHSECRET");
  });

  it("copies their files with a sha256 manifest, and not a clip stamped to someone else", async () => {
    const dir = join(root, "out");
    const store = world();
    const result = await writeExport(store, A, { outDir: dir });
    expect(result.files).toMatchObject({ copied: 5, foreign: 1, short: 0 });
    const manifest = await readJson(dir, "files/manifest.json");
    for (const entry of manifest.files) {
      const bytes = await readFile(join(dir, entry.path));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(entry.sha256);
      expect(bytes.byteLength).toBe(entry.sizeOriginal);
    }
    expect(manifest.files.map((f: { fileId: string }) => f.fileId).sort()).toEqual(
      ["athA_abcd1234", "clipA1", "clipA1_poster", "clipA1_proxy", "clipA2"].sort(),
    );
    expect(manifest.files.find((f: { fileId: string }) => f.fileId === "clipA2").via).toEqual(["stamped to you"]);
    expect(manifest.notIncluded).toEqual([{ bucketId: "set_videos", fileId: "clipB1", reason: "stamped to someone else as well" }]);
    expect(await readdir(join(dir, "files", "set_videos"))).toEqual(expect.arrayContaining(["clipA1.mov", "clipA2.mp4"]));
  });

  it("includes the in-app training-log CSV", async () => {
    const dir = join(root, "out");
    const result = await writeExport(world(), A, { outDir: dir, now: () => new Date("2026-11-28T12:00:00Z") });
    const csv = await read(dir, "export-log.csv");
    const lines = csv.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toMatch(/^Date,Session,Exercise,Set,Load \(kg\)/);
    expect(lines).toHaveLength(3);
    expect(csv).toContain("Alex Pause Bench");
    expect(result.csv).toEqual({ sets: 2, sessions: 1, skipped: 0 });
  });

  it("as a coach: their programs and comments, with the athletes' ids replaced", async () => {
    const dir = join(root, "out");
    const result = await writeExport(world(), C, { outDir: dir });
    expect(result.rows.programs).toBe(3);
    expect(result.rows.invite_codes).toBe(1);
    const programs = (await readJson(dir, "tables/programs.json")).rows;
    expect(programs.map((p: { data: { athlete_id: unknown } }) => p.data.athlete_id).sort()).toEqual(
      [OTHER_PERSON, OTHER_PERSON, null].sort(),
    );
    const memberships = await readJson(dir, "memberships.json");
    expect(memberships.teams.filter((t: { team: string }) => t.team.startsWith("an athlete's circle"))).toHaveLength(2);
    for (const file of await everyFile(dir)) {
      const text = await readFile(file, "utf8");
      expect(text, file).not.toContain(`"${A}"`);
      expect(text, file).not.toContain(`"${B}"`);
    }
  });

  it("refuses to write into an existing folder", async () => {
    const dir = join(root, "out");
    await writeExport(world(), A, { outDir: dir });
    await expect(writeExport(world(), A, { outDir: dir })).rejects.toThrow(/EEXIST/);
  });

  it("an account with no data still gets a complete, empty export", async () => {
    const store = world();
    store.addAccount("newbie", "New Person", "new@private.test");
    const dir = join(root, "out");
    const result = await writeExport(store, "newbie", { outDir: dir });
    expect(Object.values(result.rows).every((n) => n === 0)).toBe(true);
    expect(result.files.copied).toBe(0);
    expect((await readJson(dir, "account.json")).name).toBe("New Person");
  });
});

describe("early-access codes in an export (v29)", () => {
  it("gives a claimant their code and their label, with the coach it was issued under as someone else", async () => {
    const dir = join(root, "out");
    const result = await writeExport(world(), A, { outDir: dir });
    expect(result.rows.access_codes).toBe(1);
    const [row] = (await readJson(dir, "tables/access_codes.json")).rows;
    expect(row.id).toBe("EA-4F7K2X9M");
    expect(row.matchedOn).toEqual(["claimed_by"]);
    expect(row.data).toMatchObject({ claimed_by: A, coach_id: OTHER_PERSON, label: "Alex", uses: 1 });
  });

  it("gives a coach the codes issued under them, without the claimants' ids or the notes about them", async () => {
    const dir = join(root, "out");
    const result = await writeExport(world(), C, { outDir: dir });
    expect(result.rows.access_codes).toBe(3);
    const rows = (await readJson(dir, "tables/access_codes.json")).rows;
    expect(rows.map((r: { id: string }) => r.id).sort()).toEqual(["EA-4F7K2X9M", "EA-8HJQ3W2N", "EA-PQRSTVWX"]);
    for (const row of rows) {
      expect(row.matchedOn).toEqual(["coach_id"]);
      expect(row.data.coach_id).toBe(C);
      // Joey's note about somebody else, claimed or not yet: not the coach's data.
      expect(row.data.label).toBe(OTHER_PERSON);
    }
    expect(rows.find((r: { id: string }) => r.id === "EA-4F7K2X9M").data.claimed_by).toBe(OTHER_PERSON);
    const text = await read(dir, "tables/access_codes.json");
    expect(text).not.toContain('"athA"');
    expect(text).not.toContain("Alex");
    expect(text).not.toContain("Next friend");
  });

  it("an athlete nobody coaches still gets the code they used", async () => {
    const dir = join(root, "out");
    const result = await writeExport(world(), "athZ", { outDir: dir });
    expect(result.rows.access_codes).toBe(1);
    expect((await readJson(dir, "tables/access_codes.json")).rows[0].data).toMatchObject({ claimed_by: "athZ", label: "Zed" });
  });
});
