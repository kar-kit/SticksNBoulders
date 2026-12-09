import { VIDEO_BUCKET } from "@/lib/video/bucket";
import { AVATAR_BUCKET } from "@/appwrite/documents/avatar";
import { POSTER_BUCKET } from "@/appwrite/documents/poster";
import { PROXY_BUCKET } from "@/appwrite/documents/proxy";
import { schema } from "../schema";
import type { SourceFile } from "./bucket";
import {
  CLIP_REFERENCES,
  NON_OWNING_FILE_COLUMNS,
  DAY_MS,
  DEFAULT_MIN_AGE_DAYS,
  FRESH_BACKUP_HOURS,
  classify,
  clearForDeletion,
  referencesIn,
  stillOrphaned,
  type ClearedOrphan,
  type ClipReference,
  type CoveringDump,
} from "./orphans";
import type { BackupFile } from "./types";

const NOW = new Date("2026-10-07T12:00:00.000Z");
const MIN_AGE = DEFAULT_MIN_AGE_DAYS * DAY_MS;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

/** A finished clip, last touched `age` ago. Old enough to sweep by default. */
const clip = (id: string, age = 30 * DAY_MS, overrides: Partial<SourceFile> = {}): SourceFile => ({
  $id: id,
  bucketId: VIDEO_BUCKET,
  $permissions: [],
  $createdAt: ago(age),
  $updatedAt: ago(age),
  name: `${id}.mov`,
  mimeType: "video/quicktime",
  sizeOriginal: 10_000_000,
  chunksTotal: 2,
  chunksUploaded: 2,
  ...overrides,
});

const set = (id: string, videoFileId: unknown) => ({ $id: id, data: { athlete_id: "joey", video_file_id: videoFileId } });
const refs = (...sets: ReturnType<typeof set>[]) => referencesIn("sets", sets);
const ids = (files: readonly SourceFile[]) => files.map((f) => f.$id);

describe("what counts as a reference", () => {
  it("reads video_file_id off sets, and keeps that clip's derived proxy (v22)", () => {
    expect(refs(set("s1", "clipA"))).toEqual([
      { bucketId: VIDEO_BUCKET, tableId: "sets", rowId: "s1", fileId: "clipA" },
      { bucketId: PROXY_BUCKET, tableId: "sets", rowId: "s1", fileId: "clipA_proxy", optional: true },
    ]);
  });

  it("ignores a detached set, whatever shape the empty value takes", () => {
    expect(refs(set("s1", null), set("s2", undefined), set("s3", ""), set("s4", "   "), set("s5", 42))).toEqual([]);
  });

  it("finds nothing in a table with no file column", () => {
    expect(referencesIn("sessions", [{ $id: "x", data: { video_file_id: "clipA" } }])).toEqual([]);
  });

  it("knows every column in the schema that holds a file id", () => {
    // The failure this prevents: a second table starts pointing at clips, the
    // sweep never reads it, and deletes clips out from under it.
    const exempt = new Set<string>(NON_OWNING_FILE_COLUMNS.map((r) => `${r.tableId}.${r.column}`));
    const fileColumns = schema.tables.flatMap((t) =>
      t.columns
        .filter((c) => /(file|poster|proxy)_?id$/i.test(c.key))
        .map((c) => `${t.id}.${c.key}`)
        .filter((key) => !exempt.has(key)),
    );
    expect(fileColumns.sort()).toEqual(CLIP_REFERENCES.map((r) => `${r.tableId}.${r.column}`).sort());
  });

  it("does not let a review's record of a replaced clip keep that clip alive (v18)", () => {
    expect(NON_OWNING_FILE_COLUMNS).toEqual([{ tableId: "set_reviews", column: "video_file_id" }]);
    expect(referencesIn("set_reviews", [{ $id: "r", data: { video_file_id: "old-take" } }])).toEqual([]);
    // Every exemption is a real column, so a rename cannot silently widen it.
    for (const ref of NON_OWNING_FILE_COLUMNS) {
      const table = schema.tables.find((t) => t.id === ref.tableId);
      expect(table?.columns.map((c) => c.key)).toContain(ref.column);
    }
  });

  it("points into the buckets the app uploads to, which the schema declares", () => {
    expect(CLIP_REFERENCES.map((r) => r.bucketId)).toEqual([
      VIDEO_BUCKET,
      AVATAR_BUCKET,
      POSTER_BUCKET,
      PROXY_BUCKET,
      // v30: the held copies of a set's clip, poster and proxy.
      VIDEO_BUCKET,
      POSTER_BUCKET,
      PROXY_BUCKET,
    ]);
    for (const ref of CLIP_REFERENCES) expect(schema.buckets.map((b) => b.id)).toContain(ref.bucketId);
  });

  it("keeps a picture a profile still points at, and only that one", () => {
    // Replace is upload, repoint, delete-old; a failed delete leaves the old
    // file behind. The sweep must reclaim that one and never the current one.
    const found = referencesIn("profiles", [
      { $id: "joey", data: { user_id: "joey", avatar_file_id: "joey_abc12345" } },
      { $id: "sam", data: { user_id: "sam", avatar_file_id: null } },
    ]);
    expect(found).toEqual([{ bucketId: AVATAR_BUCKET, tableId: "profiles", rowId: "joey", fileId: "joey_abc12345" }]);
  });
});

describe("finding orphans", () => {
  const sweep = (files: SourceFile[], references: ClipReference[], minAge = MIN_AGE) =>
    classify(files, references, NOW, minAge);

  describe("clip posters (v17)", () => {
    const poster = (id: string) => clip(id, 30 * DAY_MS, { bucketId: POSTER_BUCKET, name: `${id}.webp`, sizeOriginal: 20_000 });
    const filmed = (id: string, clipId: string, posterId: unknown) => ({
      $id: id,
      data: { athlete_id: "joey", video_file_id: clipId, video_poster_id: posterId },
    });

    it("reads both files off a filmed set, each into its own bucket", () => {
      expect(referencesIn("sets", [filmed("s1", "a", "a_poster")]).filter((r) => r.bucketId !== PROXY_BUCKET)).toEqual([
        { bucketId: VIDEO_BUCKET, tableId: "sets", rowId: "s1", fileId: "a" },
        { bucketId: POSTER_BUCKET, tableId: "sets", rowId: "s1", fileId: "a_poster" },
      ]);
    });

    it("keeps the poster a set points at and sweeps the one a replaced clip left behind", () => {
      // s1 was refilmed: clip b replaced a, and a's poster delete never ran.
      const plan = sweep([poster("a_poster"), poster("b_poster")], referencesIn("sets", [filmed("s1", "b", "b_poster")]));
      expect(ids(plan.orphans)).toEqual(["a_poster"]);
    });

    it("sweeps the poster of a deleted set", () => {
      const plan = sweep([poster("a_poster")], referencesIn("sets", [filmed("other", "z", "z_poster")]));
      expect(ids(plan.orphans)).toEqual(["a_poster"]);
    });

    it("never matches a poster against a clip id in the other bucket", () => {
      // Same id, different bucket: a clip named like a poster is not a reference to the poster.
      const plan = sweep([poster("a_poster")], refs(set("s1", "a_poster")));
      expect(ids(plan.orphans)).toEqual(["a_poster"]);
    });
  });

  describe("clip proxies (v22)", () => {
    const proxy = (id: string) => clip(id, 30 * DAY_MS, { bucketId: PROXY_BUCKET, name: `${id}.mp4`, sizeOriginal: 4_000_000 });
    const filmed = (id: string, clipId: string | null, proxyId: unknown = null) => ({
      $id: id,
      data: { athlete_id: "joey", video_file_id: clipId, video_proxy_id: proxyId },
    });

    it("keeps the proxy of a live clip, pointed at or not yet", () => {
      const plan = sweep(
        [proxy("a_proxy"), proxy("b_proxy")],
        referencesIn("sets", [filmed("s1", "a", "a_proxy"), filmed("s2", "b")]),
      );
      expect(plan.orphans).toEqual([]);
      expect(plan.referenced).toBe(2);
    });

    it("sweeps the proxy a replaced clip left behind, even while the row still names it", () => {
      // s1 was refilmed with b; its video_proxy_id still says a_proxy until the worker catches up.
      const plan = sweep([proxy("a_proxy")], referencesIn("sets", [filmed("s1", "b", "a_proxy")]));
      expect(ids(plan.orphans)).toEqual(["a_proxy"]);
    });

    it("sweeps the proxy of a deleted set or a detached clip", () => {
      const plan = sweep([proxy("a_proxy"), proxy("c_proxy")], referencesIn("sets", [filmed("s1", null, "c_proxy")]));
      expect(ids(plan.orphans)).toEqual(["a_proxy", "c_proxy"]);
    });

    it("does not call a clip with no proxy yet a dangling row", () => {
      const plan = sweep([clip("a")], referencesIn("sets", [filmed("s1", "a")]));
      expect(plan.dangling).toEqual([]);
      expect(plan.pruned).toEqual([]);
    });

    it("lists a pruned original apart from a truly dangling row", () => {
      // s1's original was pruned and its proxy plays; s2 names a clip that is simply gone.
      const plan = sweep(
        [proxy("a_proxy")],
        referencesIn("sets", [filmed("s1", "a", "a_proxy"), filmed("s2", "z")]),
      );
      expect(plan.pruned.map((r) => r.rowId)).toEqual(["s1"]);
      expect(plan.dangling.map((r) => [r.rowId, r.fileId])).toEqual([["s2", "z"]]);
      expect(plan.orphans).toEqual([]);
    });
  });

  it("keeps a clip a set points at, however old", () => {
    const plan = sweep([clip("a", 400 * DAY_MS)], refs(set("s1", "a")));
    expect(plan.orphans).toEqual([]);
    expect(plan.referenced).toBe(1);
  });

  it("sweeps a clip detached from a set that still exists", () => {
    const plan = sweep([clip("a")], refs(set("s1", null)));
    expect(ids(plan.orphans)).toEqual(["a"]);
  });

  it("sweeps a clip whose set the athlete deleted", () => {
    // The row is gone, so nothing in the table names the file at all.
    const plan = sweep([clip("a")], refs(set("other", "b")));
    expect(ids(plan.orphans)).toEqual(["a"]);
  });

  it("sweeps a clip attached to a set that was deleted before the attach landed", () => {
    // Upload finished, set.attachVideo queued, set deleted first: the attach
    // fails against a missing row, and the file was never referenced by anyone.
    const plan = sweep([clip("a")], []);
    expect(ids(plan.orphans)).toEqual(["a"]);
  });

  it("keeps a clip two sets point at", () => {
    const plan = sweep([clip("a")], refs(set("s1", "a"), set("s2", "a")));
    expect(plan.orphans).toEqual([]);
    expect(plan.referenced).toBe(1);
  });

  it("keeps a clip two sets pointed at when only one of them is deleted", () => {
    const plan = sweep([clip("a")], refs(set("s2", "a")));
    expect(plan.orphans).toEqual([]);
  });

  it("sweeps a clip two sets pointed at once both are gone or detached", () => {
    const plan = sweep([clip("a")], refs(set("s1", null)));
    expect(ids(plan.orphans)).toEqual(["a"]);
  });

  it("sweeps the old clip and keeps the new one when an athlete re-films", () => {
    const plan = sweep([clip("old"), clip("new")], refs(set("s1", "new")));
    expect(ids(plan.orphans)).toEqual(["old"]);
  });

  describe("uploads in flight", () => {
    it("never sweeps a partial upload: the athlete lost signal and may still finish it", () => {
      const partial = clip("p", 400 * DAY_MS, { chunksTotal: 6, chunksUploaded: 2 });
      const plan = sweep([partial], []);
      expect(plan.orphans).toEqual([]);
      expect(ids(plan.uploading)).toEqual(["p"]);
    });

    it("never sweeps a partial upload with nothing uploaded yet", () => {
      const plan = sweep([clip("p", 400 * DAY_MS, { chunksTotal: 1, chunksUploaded: 0 })], []);
      expect(ids(plan.uploading)).toEqual(["p"]);
    });

    it("leaves a finished upload alone while its attach may still be on its way", () => {
      // The last chunk landed, the response did not, and the phone queues the
      // attach on its next start with signal. Until then nothing names it.
      const plan = sweep([clip("a", 2 * DAY_MS)], []);
      expect(plan.orphans).toEqual([]);
      expect(ids(plan.tooYoung)).toEqual(["a"]);
    });

    it("dates a resumed upload from when it finished, not when it started", () => {
      const resumed = clip("a", 0, { $createdAt: ago(40 * DAY_MS), $updatedAt: ago(1 * DAY_MS) });
      const plan = sweep([resumed], []);
      expect(ids(plan.tooYoung)).toEqual(["a"]);
    });

    it("sweeps at exactly the minimum age, and not a millisecond before", () => {
      expect(ids(sweep([clip("a", MIN_AGE)], []).orphans)).toEqual(["a"]);
      expect(ids(sweep([clip("a", MIN_AGE - 1)], []).tooYoung)).toEqual(["a"]);
    });

    it("honours a longer minimum age", () => {
      const plan = sweep([clip("a", 20 * DAY_MS)], [], 21 * DAY_MS);
      expect(ids(plan.tooYoung)).toEqual(["a"]);
    });
  });

  describe("when in doubt, keeps", () => {
    it("keeps a clip it cannot date", () => {
      const plan = sweep([clip("a", 0, { $createdAt: "not a date", $updatedAt: "" })], []);
      expect(ids(plan.tooYoung)).toEqual(["a"]);
    });

    it("keeps a clip with one undatable timestamp", () => {
      const plan = sweep([clip("a", 0, { $createdAt: ago(90 * DAY_MS), $updatedAt: "garbage" })], []);
      expect(ids(plan.tooYoung)).toEqual(["a"]);
    });

    it("keeps a clip stamped in the future, as a skewed clock would", () => {
      const plan = sweep([clip("a", -3 * DAY_MS)], []);
      expect(ids(plan.tooYoung)).toEqual(["a"]);
    });

    it("keeps a clip whose reference differs only in case or whitespace", () => {
      const plan = sweep([clip("AbC123")], refs(set("s1", " abc123 ")));
      expect(plan.orphans).toEqual([]);
    });
  });

  it("does not let a reference into one bucket protect a same-named file in another", () => {
    const elsewhere = clip("a", 30 * DAY_MS, { bucketId: "avatars" });
    expect(ids(sweep([elsewhere], refs(set("s1", "a"))).orphans)).toEqual(["a"]);
  });

  it("reports sets pointing at clips the bucket does not hold, and does nothing about them", () => {
    const plan = sweep([clip("a")], refs(set("s1", "a"), set("s2", "missing")));
    expect(plan.dangling).toEqual([{ bucketId: VIDEO_BUCKET, tableId: "sets", rowId: "s2", fileId: "missing" }]);
    expect(plan.orphans).toEqual([]);
  });

  it("counts reclaimable bytes from orphans alone", () => {
    const plan = sweep(
      [
        clip("orphan1", 30 * DAY_MS, { sizeOriginal: 30_000_000 }),
        clip("orphan2", 30 * DAY_MS, { sizeOriginal: 5_000_000 }),
        clip("young", DAY_MS, { sizeOriginal: 100_000_000 }),
        clip("kept", 30 * DAY_MS, { sizeOriginal: 100_000_000 }),
        clip("partial", 30 * DAY_MS, { sizeOriginal: 100_000_000, chunksUploaded: 1 }),
      ],
      refs(set("s1", "kept")),
    );
    expect(plan.reclaimableBytes).toBe(35_000_000);
  });

  it("finds nothing in an empty bucket", () => {
    expect(sweep([], refs(set("s1", "a"))).orphans).toEqual([]);
  });
});

/**
 * Checked by `npm run typecheck`, not at run time. The delete takes only a
 * ClearedOrphan, so the brand is the whole guarantee that nothing a backup has
 * not cleared can reach it. If the brand stopped excluding a hand-built
 * object, this directive would be unused and the typecheck would fail.
 */
// @ts-expect-error -- lacks the brand only clearForDeletion stamps.
const handBuilt: ClearedOrphan = { bucketId: VIDEO_BUCKET, $id: "a", sizeOriginal: 4, coveredBy: "dump" };
void handBuilt;

describe("clearing orphans for deletion", () => {
  const held = (file: SourceFile, overrides: Partial<BackupFile> = {}): BackupFile => ({
    $id: file.$id,
    bucketId: file.bucketId,
    $permissions: file.$permissions,
    $createdAt: file.$createdAt,
    $updatedAt: file.$updatedAt,
    name: file.name,
    mimeType: file.mimeType,
    sizeOriginal: file.sizeOriginal,
    sha256: "f".repeat(64),
    ...overrides,
  });
  const dumpOf = (files: BackupFile[], overrides: Partial<CoveringDump> = {}): CoveringDump => ({
    name: "2026-10-07T03-15-00-000Z",
    formatVersion: 2,
    takenAt: "2026-10-07T03:15:00.000Z",
    files,
    ...overrides,
  });
  const intact = async () => null;

  it("clears every orphan a fresh dump holds intact", async () => {
    const a = clip("a");
    const b = clip("b");
    const result = await clearForDeletion([a, b], dumpOf([held(a), held(b)]), NOW, intact);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.cleared.map((c) => [c.$id, c.coveredBy])).toEqual([
        ["a", "2026-10-07T03-15-00-000Z"],
        ["b", "2026-10-07T03-15-00-000Z"],
      ]);
    }
  });

  it("refuses without a backup", async () => {
    const result = await clearForDeletion([clip("a")], null, NOW, intact);
    expect(result).toEqual({ ok: false, reasons: [expect.stringMatching(/no backup/)] });
  });

  it("refuses a v1 backup, which holds no clips", async () => {
    const a = clip("a");
    const result = await clearForDeletion([a], dumpOf([held(a)], { formatVersion: 1 }), NOW, intact);
    expect(result).toEqual({ ok: false, reasons: [expect.stringMatching(/predates file backups/)] });
  });

  it(`refuses a backup older than ${FRESH_BACKUP_HOURS} hours, and accepts one just inside it`, async () => {
    const a = clip("a");
    const at = (hours: number) => dumpOf([held(a)], { takenAt: ago(hours * 60 * 60 * 1000) });

    expect((await clearForDeletion([a], at(FRESH_BACKUP_HOURS + 1), NOW, intact)).ok).toBe(false);
    expect((await clearForDeletion([a], at(FRESH_BACKUP_HOURS - 1), NOW, intact)).ok).toBe(true);
  });

  it("refuses a backup it cannot date", async () => {
    const a = clip("a");
    const result = await clearForDeletion([a], dumpOf([held(a)], { takenAt: "yesterday" }), NOW, intact);
    expect(result).toEqual({ ok: false, reasons: [expect.stringMatching(/undated/)] });
  });

  it("refuses all of them when one orphan is missing from the backup", async () => {
    // Uploaded after last night's dump and orphaned since -- possible with a
    // short --min-age-days. All or nothing, so nothing is cleared.
    const a = clip("a");
    const b = clip("b");
    const result = await clearForDeletion([a, b], dumpOf([held(a)]), NOW, intact);
    expect(result).toEqual({ ok: false, reasons: ["set_videos/b is not in 2026-10-07T03-15-00-000Z."] });
  });

  it("refuses when the backup's copy is a different size from the live file", async () => {
    const a = clip("a");
    const result = await clearForDeletion([a], dumpOf([held(a, { sizeOriginal: 9 })]), NOW, intact);
    expect(result.ok).toBe(false);
  });

  it("refuses when the stored bytes fail their check", async () => {
    const a = clip("a");
    const result = await clearForDeletion([a], dumpOf([held(a)]), NOW, async () => "hash mismatch");
    expect(result).toEqual({ ok: false, reasons: ["hash mismatch"] });
  });

  it("matches ids exactly when checking coverage", async () => {
    // Folding case is right for "is it referenced" -- it can only keep more.
    // For "is it backed up" it would be wrong in the dangerous direction.
    const live = clip("abc");
    const result = await clearForDeletion([live], dumpOf([held(clip("ABC"))]), NOW, intact);
    expect(result.ok).toBe(false);
  });

  it("clears nothing, successfully, when there is nothing to clear", async () => {
    expect(await clearForDeletion([], dumpOf([]), NOW, intact)).toEqual({ ok: true, cleared: [] });
  });

  it("spares a clip a set started pointing at while the backup was being checked", async () => {
    const a = clip("a");
    const b = clip("b");
    const result = await clearForDeletion([a, b], dumpOf([held(a), held(b)]), NOW, intact);
    if (!result.ok) throw new Error("expected clearance");

    expect(stillOrphaned(result.cleared, refs(set("s9", "B"))).map((c) => c.$id)).toEqual(["a"]);
  });
});
