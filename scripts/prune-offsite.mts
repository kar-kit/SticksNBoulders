/**
 * Prunes the offsite backup copy to its retention window (30 days).
 *
 *   npm run backup:prune-offsite -- <offsite dir>              # lists, deletes nothing
 *   npm run backup:prune-offsite -- <offsite dir> --yes        # deletes
 *   npm run backup:prune-offsite -- <offsite dir> --days 45    # a longer window
 *
 * Run it where the offsite copy lives, or against a mount of it: it works on
 * a directory, not over SSH. Never the newest dump, never a directory still
 * being copied, never a clip a kept dump names. The rules and why:
 * appwrite/backup/offsite-prune.ts. The schedule: docs/backups.md.
 */
import { stat } from "node:fs/promises";
import { OFFSITE_KEEP_DAYS, applyOffsitePrune, planOffsitePrune } from "../appwrite/backup/offsite-prune";

const args = process.argv.slice(2);
const positional: string[] = [];
let yes = false;
let days = OFFSITE_KEEP_DAYS;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === "--yes") yes = true;
  else if (arg === "--days") {
    days = Number(args[i + 1]);
    i += 1;
  } else if (arg.startsWith("--")) {
    console.error(`Unknown option ${arg}.`);
    process.exit(1);
  } else positional.push(arg);
}
if (positional.length !== 1) {
  console.error("Usage: npm run backup:prune-offsite -- <offsite dir> [--days 30] [--yes]");
  process.exit(1);
}
if (!Number.isInteger(days) || days < 1) {
  console.error("--days needs a whole number of days, at least 1.");
  process.exit(1);
}
const root = positional[0];
const info = await stat(root).catch(() => null);
if (!info?.isDirectory()) {
  console.error(`${root} is not a directory here. Run this on the offsite box, or against a mount of it.`);
  process.exit(1);
}

const plan = await planOffsitePrune(root, { days });
console.log(`Offsite copy: ${plan.keep.length + plan.prune.length} dump(s), window ${days} day(s)`);
for (const p of plan.prune) console.log(`  prune    ${p.name}  (taken ${p.takenAt})`);
for (const name of plan.keep) console.log(`  keep     ${name}`);
console.log(`  clips    ${plan.blobs.length} named only by pruned dumps`);
if (plan.blobsRefused) console.log(`  note: no clips will be removed: ${plan.blobsRefused}`);

if (!yes) {
  console.log("\nDry run. Nothing was deleted. Re-run with --yes to prune.");
  process.exit(0);
}
const done = await applyOffsitePrune(root, plan);
console.log(`\nPruned ${done.dumps} dump(s) and ${done.blobs} clip(s).`);
