/**
 * What the DSAR scripts need from an Appwrite instance, and nothing more.
 *
 * SDK-free on purpose, like appwrite/backup/types.ts: the export and the
 * erasure are decided against this interface, so both are tested against an
 * in-memory fake (./fake-store.ts) and never against a live instance. The one
 * file that knows how node-appwrite spells any of it is ./appwrite-store.ts.
 *
 * The reader and the writer are separate types so the export script can be
 * handed a reader alone: it is read-only by construction, not by promise.
 */
import type { RowReader } from "../../lib/export/training-log-store";

/** A row as Appwrite returns it: its own `$` fields beside the data columns. */
export interface StoredRow {
  $id: string;
  $permissions: string[];
  $createdAt?: string;
  $updatedAt?: string;
  [column: string]: unknown;
}

export interface StoredFile {
  $id: string;
  bucketId: string;
  $permissions: string[];
  $createdAt: string;
  $updatedAt: string;
  name: string;
  mimeType: string;
  sizeOriginal: number;
  chunksTotal: number;
  chunksUploaded: number;
}

/**
 * An account's identity fields. An allowlist, not the SDK's user object: that
 * object carries `password` (the hash) and `hashOptions`, and an export is a
 * file that leaves the building.
 */
export interface StoredAccount {
  $id: string;
  $createdAt: string;
  $updatedAt: string;
  name: string;
  email: string;
  phone: string;
  emailVerification: boolean;
  phoneVerification: boolean;
  status: boolean;
  labels: string[];
  prefs: Record<string, unknown>;
  registration: string;
  passwordUpdate: string;
  accessedAt: string;
  mfa: boolean;
  /** Which sign-in providers are linked. Never their tokens. */
  identities: Array<{ provider: string; providerEmail: string }>;
}

export interface StoredMembership {
  $id: string;
  teamId: string;
  userId: string;
  /** The member's display name as Appwrite holds it. Never their email. */
  userName: string;
  roles: string[];
  joined: string;
  confirmed: boolean;
}

/** "absent" is a 404: already gone, which a re-run must treat as success. */
export type Removal = "removed" | "absent";

export interface DsarReader {
  readonly databaseId: string;
  /** null when no account has that id. */
  account(userId: string): Promise<StoredAccount | null>;
  /** The display name alone, or null. Never falls back to the email. */
  displayName(userId: string): Promise<string | null>;
  /** Every row whose `column` equals one of `values`, all pages, uncached. */
  rowsWhere(tableId: string, column: string, values: readonly string[]): Promise<StoredRow[]>;
  /** Every file in a bucket, all pages. */
  filesIn(bucketId: string): Promise<StoredFile[]>;
  /** The bytes, streamed, or null if the file has gone. */
  download(bucketId: string, fileId: string): Promise<AsyncIterable<Uint8Array> | null>;
  /** Every team the user is a member of. */
  membershipsOfUser(userId: string): Promise<StoredMembership[]>;
  /** A team's members, or null when the team does not exist. */
  membersOfTeam(teamId: string): Promise<StoredMembership[] | null>;
  /** The reader the in-app CSV export runs on, so the DSAR CSV is that export. */
  readonly rowReader: RowReader;
}

/**
 * Every mutation is idempotent: a 404 is "absent", never an error, so a run
 * that died half-way is finished by running it again.
 */
export interface DsarWriter {
  removeRow(tableId: string, rowId: string): Promise<Removal>;
  patchRow(
    tableId: string,
    rowId: string,
    data: Record<string, unknown>,
    permissions: string[],
  ): Promise<Removal>;
  removeFile(bucketId: string, fileId: string): Promise<Removal>;
  removeMembership(teamId: string, membershipId: string): Promise<Removal>;
  removeTeam(teamId: string): Promise<Removal>;
  removeAccount(userId: string): Promise<Removal>;
}

export type DsarStore = DsarReader & DsarWriter;
