/**
 * Everything the instance holds about one person. Read-only.
 *
 * Shared by the export and the erasure, so the two can never disagree about
 * what "about this person" means: whatever an access request hands over is
 * exactly what an erasure removes, minus the rows the runbook retains.
 */
import { AVATAR_BUCKET, isOwnAvatarFileId } from "../../appwrite/documents/avatar";
import { POSTER_BUCKET, posterIdFor } from "../../appwrite/documents/poster";
import { PROXY_BUCKET, proxyIdFor } from "../../appwrite/documents/proxy";
import { fileKey } from "../../appwrite/backup/bucket";
import { BUCKET_IDS, TABLE_IDS, fileBelongsTo, personColumns } from "./scope";
import type { DsarReader, StoredFile, StoredRow } from "./store";

export const CLIP_BUCKET = "set_videos";

export interface SubjectRow {
  tableId: string;
  row: StoredRow;
  /** The person columns on this row that name the subject. */
  columns: string[];
}

export interface SubjectFile {
  file: StoredFile;
  /** Why it is in scope: which row points at it, or that it is stamped to them. */
  via: string[];
}

export interface SubjectData {
  userId: string;
  /** Every schema table, in schema order, empty when nothing matched. */
  tables: Map<string, SubjectRow[]>;
  /** Files whose own stamp says they are the subject's. */
  files: SubjectFile[];
  /** Pointed at by the subject's rows but not in the bucket (deleted, never uploaded). */
  missingFiles: Array<{ bucketId: string; fileId: string; via: string[] }>;
  /** Pointed at by the subject's rows, but stamped to somebody else too. Never touched. */
  foreignFiles: Array<{ bucketId: string; fileId: string; reason: string }>;
}

export async function collectSubject(reader: DsarReader, userId: string): Promise<SubjectData> {
  const tables = new Map<string, SubjectRow[]>();
  for (const tableId of TABLE_IDS) {
    const byId = new Map<string, SubjectRow>();
    for (const column of personColumns(tableId)) {
      for (const row of await reader.rowsWhere(tableId, column, [userId])) {
        const found = byId.get(row.$id);
        if (found) found.columns.push(column);
        else byId.set(row.$id, { tableId, row, columns: [column] });
      }
    }
    tables.set(tableId, [...byId.values()].sort((a, b) => a.row.$id.localeCompare(b.row.$id)));
  }

  // Files the subject's rows point at. A clip's poster and proxy are found
  // through the ids derived from the clip's as well as through the row's own
  // pointer, so one uploaded but never attached is still found.
  const pointed = new Map<string, { bucketId: string; fileId: string; via: Set<string> }>();
  const point = (bucketId: string, fileId: unknown, via: string) => {
    if (typeof fileId !== "string" || !fileId) return;
    const key = fileKey(bucketId, fileId);
    const entry = pointed.get(key) ?? { bucketId, fileId, via: new Set<string>() };
    entry.via.add(via);
    pointed.set(key, entry);
  };
  for (const { row } of tables.get("sets") ?? []) {
    if (row.athlete_id !== userId) continue;
    const via = `sets/${row.$id}`;
    point(CLIP_BUCKET, row.video_file_id, via);
    point(POSTER_BUCKET, row.video_poster_id, via);
    point(POSTER_BUCKET, posterIdFor(row.video_file_id), via);
    point(PROXY_BUCKET, row.video_proxy_id, via);
    point(PROXY_BUCKET, proxyIdFor(row.video_file_id), via);
  }
  for (const { row } of tables.get("profiles") ?? []) {
    if (row.user_id === userId) point(AVATAR_BUCKET, row.avatar_file_id, `profiles/${row.$id}`);
  }

  // Then every bucket, in full: a clip detached from its set, or a picture
  // replaced while its delete failed, is still the subject's file and is
  // found only by its stamp. The alpha's buckets are small enough to list.
  const files: SubjectFile[] = [];
  const foreignFiles: SubjectData["foreignFiles"] = [];
  const listed = new Set<string>();
  for (const bucketId of BUCKET_IDS) {
    for (const file of await reader.filesIn(bucketId)) {
      const key = fileKey(bucketId, file.$id);
      listed.add(key);
      const via = [...(pointed.get(key)?.via ?? [])];
      const namespaced = bucketId === AVATAR_BUCKET && isOwnAvatarFileId(userId, file.$id);
      const verdict = fileBelongsTo(userId, file.$permissions);
      if (verdict.ok) {
        if (via.length === 0) via.push(namespaced ? "your picture namespace" : "stamped to you");
        files.push({ file, via });
      } else if (via.length > 0 || namespaced) {
        // Only reported when something of theirs points at it. A file that is
        // neither pointed at nor stamped to them is simply somebody else's.
        foreignFiles.push({ bucketId, fileId: file.$id, reason: verdict.reason });
      }
    }
  }
  const missingFiles = [...pointed.values()]
    .filter((p) => !listed.has(fileKey(p.bucketId, p.fileId)))
    // A derived poster or proxy id that was never made is the normal case,
    // not a missing file. Only the row's own pointer counts.
    .filter((p) => p.bucketId === CLIP_BUCKET || p.bucketId === AVATAR_BUCKET || pointsDirectly(tables, p))
    .map((p) => ({ bucketId: p.bucketId, fileId: p.fileId, via: [...p.via] }));

  return { userId, tables, files, missingFiles, foreignFiles };
}

function pointsDirectly(
  tables: Map<string, SubjectRow[]>,
  p: { bucketId: string; fileId: string },
): boolean {
  const column = p.bucketId === POSTER_BUCKET ? "video_poster_id" : "video_proxy_id";
  return (tables.get("sets") ?? []).some(({ row }) => row[column] === p.fileId);
}

export function rowCount(data: SubjectData): number {
  let n = 0;
  for (const rows of data.tables.values()) n += rows.length;
  return n;
}
