/**
 * Command lines for the two DSAR scripts, parsed strictly.
 *
 * Pure. A mistyped flag is an error rather than ignored, for the reason
 * prune-e2e-fixtures.mts gives: a misspelt --yes must not quietly become a dry
 * run that looks like the real thing, and a misspelt --confirm-id must not
 * become a deletion.
 */
import { APPWRITE_ID } from "../../appwrite/backup/bucket";

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function split(argv: readonly string[], valued: ReadonlySet<string>, bare: ReadonlySet<string>) {
  const positional: string[] = [];
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    if (bare.has(arg)) {
      flags.add(arg);
    } else if (valued.has(arg)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) return { error: `${arg} needs a value.` };
      if (values.has(arg)) return { error: `${arg} given twice.` };
      values.set(arg, value);
      i += 1;
    } else {
      return { error: `Unknown option ${arg}.` };
    }
  }
  return { positional, values, flags };
}

function userIdFrom(positional: string[]): Parsed<string> {
  if (positional.length !== 1) return { ok: false, error: "Give exactly one user id." };
  const [userId] = positional;
  if (!APPWRITE_ID.test(userId)) return { ok: false, error: `${JSON.stringify(userId)} is not an Appwrite user id.` };
  return { ok: true, value: userId };
}

export interface ExportArgs {
  userId: string;
  out: string | null;
}

export function parseExportArgs(argv: readonly string[]): Parsed<ExportArgs> {
  const parts = split(argv, new Set(["--out"]), new Set());
  if ("error" in parts) return { ok: false, error: parts.error ?? "Bad arguments." };
  const userId = userIdFrom(parts.positional);
  if (!userId.ok) return userId;
  return { ok: true, value: { userId: userId.value, out: parts.values.get("--out") ?? null } };
}

export interface DeleteArgs {
  userId: string;
  yes: boolean;
  coachOk: boolean;
}

export function parseDeleteArgs(argv: readonly string[]): Parsed<DeleteArgs> {
  const parts = split(argv, new Set(["--confirm-id"]), new Set(["--yes", "--coach-ok"]));
  if ("error" in parts) return { ok: false, error: parts.error ?? "Bad arguments." };
  const userId = userIdFrom(parts.positional);
  if (!userId.ok) return userId;
  const yes = parts.flags.has("--yes");
  const confirm = parts.values.get("--confirm-id");
  // The id typed twice, so a pasted id from the wrong row of a spreadsheet
  // has to be pasted wrong twice in the same way.
  if (confirm !== undefined && confirm !== userId.value) {
    return { ok: false, error: "--confirm-id does not match the user id. Nothing was done." };
  }
  if (yes && confirm === undefined) {
    return { ok: false, error: "--yes needs --confirm-id <the same user id>. Nothing was done." };
  }
  return { ok: true, value: { userId: userId.value, yes, coachOk: parts.flags.has("--coach-ok") } };
}
