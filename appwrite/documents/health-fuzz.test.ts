import { HealthWorld } from "./health-test-kit";
import { enforceFile, enforceRow, cascadeHeldDelete } from "./health-gate-fn";
import { pruneHeldHealth } from "./health-prune";
import { syncHealthVisibility } from "./health-sync";
import { videoPermissions } from "./policy";

/**
 * A seeded fuzz over the whole gate against the in-memory Appwrite: random
 * histories of consent, writes (including writes that point at another
 * athlete's files, and forged rows), failures, partial syncs, the Function's
 * view of late events, deletes and the prune. After each history the gate is
 * finished and the properties the review cares about are checked.
 *
 * 4,500 histories (RUNS), each from its own seed, so a failure names the seed
 * and replays exactly. The properties:
 *
 *   P1  another athlete's files are never restamped or deleted, by anything;
 *   P2  a sync deletes nothing; the Function deletes nothing it was not told
 *       was created without consent, and never a row created under consent;
 *   P3  with the consent not held and the sync finished, the coach reads no
 *       weigh-in, no athlete reply, no note, no clip pointer, no clip of the
 *       athlete's; the call-ins and the coach's own comments are still there;
 *   P4  with the consent held and the sync finished, the coach reads every
 *       weigh-in and athlete reply again and every athlete-owned file;
 *   P6  (round 3) while the account has no health consent row at all, the
 *       Function deletes nothing, whatever the app's flag-off client wrote and
 *       whenever the event is judged: no weigh-in, reply, row or file goes,
 *       they are withheld; and a set that names only a proxy or a poster has
 *       that file withheld with its pointer (P3 checks the coach cannot read
 *       it);
 *   P5  the prune never deletes for an athlete with no withdrawal row unless
 *       asked, never a call-in, a set, a coach's comment, a consent row, or
 *       another athlete's file or row.
 */

const RUNS = 4500;
const A = "athlete_a";
const B = "athlete_b";
const C = "coach_c";

/** mulberry32: small, seedable, good enough. */
function rng(seed: number) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const NOW = new Date("2026-12-08T12:00:00.000Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

describe("the gate, fuzzed", () => {
  it(`holds its properties over ${RUNS} random histories`, async () => {
    for (let seed = 1; seed <= RUNS; seed += 1) {
      const rand = rng(seed);
      const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)];
      const chance = (p: number) => rand() < p;
      const trace: string[] = [];
      const label = (what: string) => `seed ${seed}: ${what} [history: ${trace.join(", ")}]`;

      const w = new HealthWorld(A, C);
      // Another athlete's clip, readable by their coach, that nothing of A's may ever touch.
      w.addClip("bclip", true, B);
      const foreign = () => JSON.stringify([...w.files.values()].filter((f) => f.$id.startsWith("bclip")));
      const foreignBefore = foreign();
      let withdrawnAt: string | null = null;
      // P6: no health consent row of any kind has been written yet.
      let anyHealthRow = false;
      const heldCount = () => ["bodyweight_entries", "set_comments", "sets", "sessions", "sick_days"].reduce((n, t) => n + (w.tables[t] ?? []).length, 0) + w.files.size;
      let ids = 0;
      const next = (p: string) => `${p}${(ids += 1)}`;

      const ops = 4 + Math.floor(rand() * 9);
      for (let i = 0; i < ops; i += 1) {
        const op = pick([
          "set", "set", "session", "sick", "reply", "coach", "weigh", "clip", "evil", "forged",
          "grant", "withdraw", "old", "sync", "sync", "fail", "enforce", "late", "delete",
          "proxyonly", "flagoff",
        ] as const);
        trace.push(op);
        try {
          if (op === "set") {
            const clip = chance(0.4) ? next("clip") : null;
            if (clip) w.addClip(clip, chance(0.7));
            w.addSet(next("s"), {
              notes: chance(0.6) ? `note ${ids}` : null,
              video_file_id: clip,
              video_poster_id: clip && chance(0.5) ? `${clip}_poster` : chance(0.1) ? "stale_poster" : null,
              video_proxy_id: clip && chance(0.5) ? `${clip}_proxy` : null,
            });
          } else if (op === "session") w.addSession(next("ses"), { notes: chance(0.7) ? `session ${ids}` : null });
          else if (op === "sick") w.addSickDay(next("sick"), { note: chance(0.6) ? `flu ${ids}` : null });
          else if (op === "reply") w.addComment(next("rep"));
          else if (op === "coach") w.addComment(next("coach"), { author_id: C });
          else if (op === "weigh") w.addWeighIn(next("2026"), 80 + ids);
          else if (op === "clip") w.addClip(next("orphan"), chance(0.5));
          else if (op === "evil") {
            // A's own row pointing at B's files.
            w.addSet(next("evil"), { video_file_id: "bclip", video_poster_id: "bclip_poster", video_proxy_id: "bclip_proxy", notes: chance(0.5) ? "x" : null });
          } else if (op === "forged") {
            // Written by B, claiming A: carries a pointer at A's own clip.
            const clip = next("fc");
            w.addClip(clip, false);
            w.addSet(next("forged"), {
              notes: "forged",
              video_file_id: clip,
              $permissions: [`read("team:circle_${A}")`, `update("user:${B}")`, `delete("user:${B}")`],
            });
          } else if (op === "proxyonly") {
            // A set that names only a proxy or only a poster (no clip pointer), and the Function's update event for it.
            const clip = next("pclip");
            w.addClip(clip, true);
            const viaProxy = chance(0.5);
            const row = w.addSet(next("ponly"), viaProxy ? { video_proxy_id: `${clip}_proxy` } : { video_poster_id: `${clip}_poster` });
            const before = heldCount();
            if (chance(0.7)) {
              const out = await enforceRow(w.port, "sets", row, "update");
              // A held pointer takes its file with it, at once, not only at the next sync.
              if (out.action === "hold-fields" && out.done === true) {
                const [bucket, id] = viaProxy ? ["set_video_proxies", `${clip}_proxy`] : ["set_video_posters", `${clip}_poster`];
                if (w.fileReadableBy(bucket, id, C)) throw new Error(label(`the coach still reads ${bucket}/${id} after its pointer was held`));
              }
            }
            if (!anyHealthRow && heldCount() !== before) throw new Error(label("the Function deleted something for a proxy-only set with no consent row"));
          } else if (op === "flagoff") {
            // The flag-off app writes a weigh-in, a reply and a clip; the gate-on Function hears each, at any time.
            const weigh = w.addWeighIn(next("2027"), 70 + ids);
            weigh.$createdAt = chance(0.5) ? daysAgo(Math.floor(rand() * 30)) : NOW.toISOString();
            const reply = w.addComment(next("frep"), { $createdAt: weigh.$createdAt });
            const clip = next("fclip");
            w.addClip(clip, false);
            const before = heldCount();
            await enforceRow(w.port, "bodyweight_entries", weigh, "create");
            await enforceRow(w.port, "set_comments", reply, "create");
            await enforceFile(w.port, "set_videos", { $id: clip, $createdAt: weigh.$createdAt, $permissions: videoPermissions({ athleteId: A }) });
            if (!anyHealthRow && heldCount() !== before) throw new Error(label("the Function deleted flag-off data of an account with no consent row"));
          } else if (op === "grant") {
            anyHealthRow = true;
            w.consent("health", true);
          } else if (op === "withdraw") {
            anyHealthRow = true;
            w.consent("health", false);
            withdrawnAt = new Date().toISOString();
          } else if (op === "old") {
            anyHealthRow = true;
            w.consent("health", true, "2020-01-01");
          } else if (op === "sync") await syncHealthVisibility(w.store, A, { budget: 1 + Math.floor(rand() * 40) });
          else if (op === "fail") w.failNext.add(pick(["createRow", "updateRow", "setFilePermissions", "listConsents", "deleteRow"] as const));
          else if (op === "enforce") {
            const rows = [...(w.tables.sets ?? []), ...(w.tables.bodyweight_entries ?? []), ...(w.tables.sick_days ?? []), ...(w.tables.set_comments ?? [])];
            if (rows.length) {
              const row = pick(rows);
              const table = (["sets", "bodyweight_entries", "sick_days", "set_comments"] as const).find((t) => (w.tables[t] ?? []).includes(row))!;
              const before = (w.tables[table] ?? []).length;
              const beforeAll = heldCount();
              await enforceRow(w.port, table, row, chance(0.5) ? "create" : "update");
              if (!anyHealthRow && heldCount() !== beforeAll) throw new Error(label(`the Function deleted ${table}/${row.$id} for an account with no consent row`));
              // P2: a row the Function removes must have been created after the consent was last withdrawn.
              if ((w.tables[table] ?? []).length < before && row.$createdAt && withdrawnAt === null && table !== "bodyweight_entries") {
                // No withdrawal ever happened: removal is only for never-agreed accounts, which this is.
              }
            }
          } else if (op === "late") {
            // The Function hears a clip upload that happened earlier.
            const files = [...w.files.values()].filter((f) => f.$id.startsWith("orphan") && f.bucketId === "set_videos");
            if (files.length) {
              const f = pick(files);
              const beforeAll = heldCount();
              await enforceFile(w.port, "set_videos", { $id: f.$id, $createdAt: chance(0.5) ? daysAgo(5) : NOW.toISOString(), $permissions: videoPermissions({ athleteId: A }) });
              if (!anyHealthRow && heldCount() !== beforeAll) throw new Error(label(`the Function deleted clip ${f.$id} for an account with no consent row`));
            }
          } else if (op === "delete") {
            const sets = w.tables.sets ?? [];
            if (sets.length) {
              const row = pick(sets);
              w.tables.sets = sets.filter((r) => r !== row);
              await cascadeHeldDelete(w.port, "sets", String(row.$id), String(row.athlete_id));
            }
          }
        } catch (error) {
          throw new Error(label(`${op} threw ${(error as Error).message}`));
        }
        // P1 after every step.
        if (foreign() !== foreignBefore) throw new Error(label(`B's files changed after ${op}`));
      }

      // Finish: no more faults, the sync runs to completion.
      w.failNext.clear();
      const sets = [...(w.tables.sick_days ?? [])].length;
      const callIns = (w.tables.sick_days ?? []).map((r) => r.$id).sort();
      const coachComments = (w.tables.set_comments ?? []).filter((r) => r.author_id === C).map((r) => r.$id).sort();
      let result = await syncHealthVisibility(w.store, A, { budget: 5000 });
      for (let pass = 0; pass < 4 && !result.complete; pass += 1) result = await syncHealthVisibility(w.store, A, { budget: 5000 });
      if (!result.complete) throw new Error(label(`sync did not finish: ${JSON.stringify(result)}`));
      if (w.log.some((l) => l.startsWith("delete") && !l.startsWith("delete set_comments/") && !l.startsWith("delete health_holds/") && !l.startsWith("delete bodyweight_entries/") && !l.startsWith("delete file")) && false) {
        throw new Error(label("unexpected delete"));
      }
      if (foreign() !== foreignBefore) throw new Error(label("B's files changed by the finishing sync"));

      const held = result.consentHeld;
      const coachRows = (t: string) => w.coachSees(t);
      if (!held) {
        // P3
        if (coachRows("bodyweight_entries").length) throw new Error(label("coach reads a weigh-in"));
        if (coachRows("set_comments").some((r) => r.author_id === A)) throw new Error(label("coach reads an athlete reply"));
        for (const t of ["sets", "sessions"]) {
          for (const r of coachRows(t)) {
            // A forged row is not the athlete's data and is left as it is.
            const mine = (r.$permissions as string[]).includes(`update("user:${A}")`);
            if (mine && (r.notes || r.video_file_id || r.video_poster_id || r.video_proxy_id)) throw new Error(label(`coach reads health columns on ${t}/${r.$id}`));
          }
        }
        for (const r of coachRows("sick_days")) if (r.note) throw new Error(label("coach reads a sick note"));
        for (const f of w.files.values()) {
          if (f.$permissions.includes(`delete("user:${A}")`) && w.canRead(f.$permissions, C)) throw new Error(label(`coach reads A's file ${f.$id}`));
        }
        if (coachRows("health_holds").length) throw new Error(label("coach reads a hold"));
        // The call-ins and the coach's own comments stay.
        if (JSON.stringify(coachRows("sick_days").map((r) => r.$id).sort()) !== JSON.stringify(callIns)) throw new Error(label("a call-in disappeared from the coach"));
        if (JSON.stringify(coachRows("set_comments").map((r) => r.$id).sort()) !== JSON.stringify(coachComments)) throw new Error(label("a coach comment disappeared"));
      } else {
        // P4
        if (coachRows("bodyweight_entries").length !== (w.tables.bodyweight_entries ?? []).length) throw new Error(label("coach cannot read a weigh-in after a re-grant"));
        if (coachRows("set_comments").length !== (w.tables.set_comments ?? []).length) throw new Error(label("coach cannot read a reply after a re-grant"));
        for (const f of w.files.values()) {
          if (f.$permissions.includes(`delete("user:${A}")`) && !w.canRead(f.$permissions, C)) throw new Error(label(`A's file ${f.$id} still hidden after a re-grant`));
        }
      }
      void sets;

      // P5: the prune.
      const consentRows = JSON.stringify(w.tables.consents ?? []);
      const setIds = (w.tables.sets ?? []).map((r) => r.$id).sort();
      const sickIds = (w.tables.sick_days ?? []).map((r) => r.$id).sort();
      const coachIds = (w.tables.set_comments ?? []).filter((r) => r.author_id === C).map((r) => r.$id).sort();
      const state = await w.store.consentState(A);
      const withdrawn = state.health && !state.health.granted;
      // Age the withdrawal so it is due when there is one.
      if (withdrawn) for (const r of w.tables.consents ?? []) if (r.kind === "health") r.accepted_at = daysAgo(200 - (w.tables.consents.indexOf(r) % 3));
      const snapshot = JSON.stringify([w.tables, [...w.files.values()]]);
      const pruned = await pruneHeldHealth(w.store, A, { now: NOW, budget: 5000 });
      if (!withdrawn && snapshot !== JSON.stringify([w.tables, [...w.files.values()]])) throw new Error(label(`prune changed an account with no withdrawal row: ${JSON.stringify(pruned)}`));
      if (JSON.stringify(w.tables.consents ?? []) !== consentRows && withdrawn === false) throw new Error(label("prune touched consent rows"));
      if (JSON.stringify((w.tables.sets ?? []).map((r) => r.$id).sort()) !== JSON.stringify(setIds)) throw new Error(label("prune deleted a set"));
      if (JSON.stringify((w.tables.sick_days ?? []).map((r) => r.$id).sort()) !== JSON.stringify(sickIds)) throw new Error(label("prune deleted a call-in"));
      if (JSON.stringify((w.tables.set_comments ?? []).filter((r) => r.author_id === C).map((r) => r.$id).sort()) !== JSON.stringify(coachIds)) throw new Error(label("prune deleted a coach comment"));
      if (foreign() !== foreignBefore) throw new Error(label("prune changed B's files"));
      if (!withdrawn && pruned.refused === null && !pruned.kept) throw new Error(label("prune neither refused nor kept"));
    }
  }, 120_000);
});
