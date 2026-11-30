/**
 * An access and portability export: one folder holding everything the
 * instance has about one person, in formats they can open. Read-only against
 * the instance; writes only under the folder it creates.
 *
 *   <out>/                      mode 700, refused if it already exists
 *     README.txt                what each file is, for the person receiving it
 *     manifest.json             counts, when, which schema; written last
 *     account.json              identity fields, never the password hash
 *     memberships.json          circles they are in and who can see their data
 *     tables/<table>.json       every schema table, empty ones included
 *     export-log.csv            the in-app training-log CSV, same code path
 *     files/manifest.json       each file: id, bucket, size, sha256, why
 *     files/<bucket>/<id>.<ext> the bytes
 *
 * Other people appear only as a display name where it identifies who wrote
 * something (a coach's comment, review or program). Their ids are replaced
 * with "[other person]" and their emails never leave the instance.
 */
import { createHash } from "node:crypto";
import { chmod, mkdir, open, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { APPWRITE_ID } from "../../appwrite/backup/bucket";
import { circleTeamId, isCircleTeamId } from "../../appwrite/documents/circle";
import { schema } from "../../appwrite/schema";
import { buildTrainingLogExport } from "../../lib/export/export-log";
import { collectSubject, type SubjectData, type SubjectRow } from "./collect";
import { AUTHOR_COLUMN, WITHHELD_COLUMNS, personColumns } from "./scope";
import type { DsarReader, StoredAccount, StoredFile } from "./store";

export const OTHER_PERSON = "[other person]";

export interface ExportOptions {
  outDir: string;
  now?: () => Date;
}

export interface FileEntry {
  bucketId: string;
  fileId: string;
  name: string;
  mimeType: string;
  sizeOriginal: number;
  via: string[];
  /** Relative to the export folder; null when nothing was written. */
  path: string | null;
  sha256: string | null;
  status: "copied" | "incomplete-upload" | "vanished" | "short";
}

export interface ExportResult {
  dir: string;
  rows: Record<string, number>;
  authoredByOthers: number;
  files: { copied: number; incomplete: number; vanished: number; short: number; missing: number; foreign: number };
  csv: { sets: number; sessions: number; skipped: number };
  accountFound: boolean;
}

/** `dsar-<userId>-20261128T153000Z`. Compact, sortable, no colons. */
export function defaultExportDir(userId: string, now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return `dsar-${userId}-${stamp}`;
}

export async function writeExport(
  reader: DsarReader,
  userId: string,
  options: ExportOptions,
): Promise<ExportResult> {
  if (!APPWRITE_ID.test(userId)) throw new Error(`${JSON.stringify(userId)} is not an Appwrite user id.`);
  const now = options.now?.() ?? new Date();
  const dir = options.outDir;

  // Read everything first: nothing is written for a request that fails half
  // way through its reads, so a partial folder is never mistaken for a full one.
  const account = await reader.account(userId);
  const data = await collectSubject(reader, userId);
  const names = await authorNames(reader, data);

  await mkdir(dirname(dir), { recursive: true });
  // Not recursive: an existing folder is an earlier export, and it is never
  // overwritten or merged into.
  await mkdir(dir, { mode: 0o700 });
  await chmod(dir, 0o700); // the mode above is filtered by the umask
  const write = async (relative: string, value: string) => {
    const path = join(dir, relative);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, value, { mode: 0o600 });
  };
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

  await write("account.json", json(account ? accountView(account) : null));
  await write("memberships.json", json(await membershipView(reader, userId)));

  const rows: Record<string, number> = {};
  let authoredByOthers = 0;
  for (const table of schema.tables) {
    const subjectRows = data.tables.get(table.id) ?? [];
    const views = subjectRows.map((r) => rowView(userId, r, names));
    authoredByOthers += views.filter((v) => v.writtenBy !== "you" && v.writtenBy !== null).length;
    rows[table.id] = views.length;
    await write(join("tables", `${table.id}.json`), json({ table: table.id, about: table.purpose, rows: views }));
  }

  const log = await buildTrainingLogExport(
    reader.rowReader,
    reader.databaseId,
    { id: userId, name: account?.name ?? null },
    { today: now },
  );
  await write("export-log.csv", log.parts.join(""));

  const entries: FileEntry[] = [];
  for (const { file, via } of data.files) entries.push(await copyFile(reader, dir, file, via));
  await write(
    join("files", "manifest.json"),
    json({
      files: entries,
      missing: data.missingFiles,
      // Ids only: something of theirs points at these, but each is stamped to
      // somebody else as well, so its bytes are not theirs to receive.
      notIncluded: data.foreignFiles.map((f) => ({
        bucketId: f.bucketId,
        fileId: f.fileId,
        reason: "stamped to someone else as well",
      })),
    }),
  );

  const count = (status: FileEntry["status"]) => entries.filter((e) => e.status === status).length;
  const result: ExportResult = {
    dir,
    rows,
    authoredByOthers,
    files: {
      copied: count("copied"),
      incomplete: count("incomplete-upload"),
      vanished: count("vanished"),
      short: count("short"),
      missing: data.missingFiles.length,
      foreign: data.foreignFiles.length,
    },
    csv: { sets: log.setCount, sessions: log.sessionCount, skipped: log.skipped },
    accountFound: account !== null,
  };

  await write("README.txt", readme(now));
  // Last, like a backup's manifest: present means the export finished.
  await write(
    "manifest.json",
    json({ generatedAt: now.toISOString(), schemaVersion: schema.version, ...result, dir: undefined }),
  );
  return result;
}

/** The account as exported. An allowlist, so a new SDK field never leaks in. */
function accountView(account: StoredAccount) {
  return {
    id: account.$id,
    name: account.name,
    email: account.email,
    phone: account.phone || null,
    emailVerified: account.emailVerification,
    phoneVerified: account.phoneVerification,
    active: account.status,
    registered: account.registration,
    passwordLastChanged: account.passwordUpdate || null,
    lastActive: account.accessedAt || null,
    twoFactor: account.mfa,
    labels: account.labels,
    preferences: account.prefs,
    signInProviders: account.identities.map((i) => ({ provider: i.provider, email: i.providerEmail || null })),
  };
}

async function membershipView(reader: DsarReader, userId: string) {
  const own = circleTeamId(userId);
  const mine = await reader.membershipsOfUser(userId);
  const circle = await reader.membersOfTeam(own);
  return {
    // Who can read your training: the people in your circle. Their names,
    // because who receives your data is part of what you are entitled to know.
    yourCircle:
      circle === null
        ? null
        : circle
            .filter((m) => m.userId !== userId)
            .map((m) => ({ role: m.roles.join(", "), name: m.userName || OTHER_PERSON, since: m.joined })),
    // Circles you are in. Another athlete's circle is named by kind only: the
    // athlete is somebody else, and their identity is theirs.
    teams: mine.map((m) => ({
      team: m.teamId === own ? "your circle" : isCircleTeamId(m.teamId) ? "an athlete's circle (you coach them)" : "other",
      roles: m.roles,
      joined: m.joined,
      confirmed: m.confirmed,
    })),
  };
}

async function authorNames(reader: DsarReader, data: SubjectData): Promise<Map<string, string | null>> {
  const ids = new Set<string>();
  for (const [tableId, rows] of data.tables) {
    const column = AUTHOR_COLUMN[tableId];
    if (!column) continue;
    for (const { row } of rows) {
      const author = row[column];
      if (typeof author === "string" && author && author !== data.userId) ids.add(author);
    }
  }
  const names = new Map<string, string | null>();
  for (const id of ids) names.set(id, await reader.displayName(id).catch(() => null));
  return names;
}

export interface RowView {
  id: string;
  createdAt: string | null;
  updatedAt: string | null;
  /** How the row relates to the person: e.g. ["athlete_id"]. */
  matchedOn: string[];
  /** "you", the author's display name, "[other person]" if unnamed, or null for server-written rows. */
  writtenBy: string | null;
  data: Record<string, unknown>;
}

export function rowView(userId: string, subject: SubjectRow, names: ReadonlyMap<string, string | null>): RowView {
  const { tableId, row, columns } = subject;
  const people = new Set(personColumns(tableId));
  const withheld = WITHHELD_COLUMNS[tableId] ?? {};
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key.startsWith("$")) continue;
    if (people.has(key) && typeof value === "string" && value && value !== userId) data[key] = OTHER_PERSON;
    else if (withheld[key] && value !== null && value !== undefined) data[key] = withheld[key](value);
    else data[key] = value;
  }
  // An access code's label is the issuer's note about who it was for (a first
  // name or initials). It is the claimant's own data and nobody else's: a coach
  // whose code it was issued under, or the issuer's own record of an unclaimed
  // one, is not the person it describes, so for them it goes out as "someone".
  if (tableId === "access_codes" && typeof data.label === "string" && row.claimed_by !== userId) {
    data.label = OTHER_PERSON;
  }
  const authorColumn = AUTHOR_COLUMN[tableId];
  let writtenBy: string | null = null;
  if (authorColumn) {
    const author = row[authorColumn];
    writtenBy = author === userId ? "you" : (names.get(String(author)) ?? null) || OTHER_PERSON;
  }
  return {
    id: row.$id,
    createdAt: row.$createdAt ?? null,
    updatedAt: row.$updatedAt ?? null,
    matchedOn: columns,
    writtenBy,
    data,
  };
}

function extensionOf(name: string): string {
  const match = /\.([A-Za-z0-9]{1,5})$/.exec(name);
  return match ? `.${match[1].toLowerCase()}` : "";
}

async function copyFile(reader: DsarReader, dir: string, file: StoredFile, via: string[]): Promise<FileEntry> {
  const base = {
    bucketId: file.bucketId,
    fileId: file.$id,
    name: file.name,
    mimeType: file.mimeType,
    sizeOriginal: file.sizeOriginal,
    via,
  };
  if (file.chunksUploaded < file.chunksTotal) {
    return { ...base, path: null, sha256: null, status: "incomplete-upload" };
  }
  // Ids become paths. Checked, not trusted.
  if (!APPWRITE_ID.test(file.bucketId) || !APPWRITE_ID.test(file.$id)) {
    throw new Error(`${file.bucketId}/${file.$id} is not an Appwrite id pair.`);
  }
  const body = await reader.download(file.bucketId, file.$id);
  if (!body) return { ...base, path: null, sha256: null, status: "vanished" };

  const relative = join("files", file.bucketId, `${file.$id}${extensionOf(file.name)}`);
  const path = join(dir, relative);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const hash = createHash("sha256");
  let bytes = 0;
  const handle = await open(path, "w", 0o600);
  try {
    for await (const chunk of body) {
      hash.update(chunk);
      bytes += chunk.byteLength;
      await handle.write(chunk);
    }
  } finally {
    await handle.close();
  }
  if (bytes !== file.sizeOriginal) {
    await rm(path, { force: true });
    return { ...base, path: null, sha256: null, status: "short" };
  }
  return { ...base, path: relative, sha256: hash.digest("hex"), status: "copied" };
}

function readme(now: Date): string {
  return [
    "Your Sticks N Boulders data",
    "",
    `Exported ${now.toISOString()} in answer to your request.`,
    "",
    "account.json        Your account: name, email, sign-in providers, when you joined.",
    "                    Your password is stored only as a one-way hash and is not included.",
    "memberships.json    Who can see your training (your circle) and circles you are in.",
    "tables/*.json       Every record that mentions you, one file per kind of record.",
    "                    Each record says how it relates to you and who wrote it.",
    "                    Other people appear only as a display name where they wrote",
    "                    something about you; otherwise as \"[other person]\".",
    "export-log.csv      Your training log, the same file the app's Export button makes.",
    "                    Opens in Excel or Google Sheets.",
    "files/              Your clips, thumbnails and profile picture, with a manifest",
    "                    giving each file's size and SHA-256 checksum.",
    "",
    "Push-notification keys and API token hashes are listed but withheld: they work",
    "like passwords, and this folder travels by email.",
    "",
  ].join("\n");
}
