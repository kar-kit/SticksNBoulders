import { PAGE_SIZE, pageThrough, reconcile, type PageStart } from "./dump";
import { APPWRITE_ID, type BackupBucket, type BackupFile } from "./types";

export { APPWRITE_ID };

/**
 * Copying a bucket's files out of the instance.
 *
 * Read through the storage API, not off the NFS mount, though the mount is
 * right there. Three reasons, in order of weight:
 *
 * - A file's `$permissions` live in Appwrite's database, not on the NAS. A
 *   clip is stamped per file, so a copy of the bytes alone restores video
 *   nobody can read -- the exact failure the row dump exists to prevent.
 * - The on-disk layout under `/storage/uploads` is Appwrite's private
 *   business and has no compatibility promise. The API is the same on the
 *   homelab and on Cloud, and Cloud has no mount at all.
 * - The API says which uploads are still in flight (`chunksUploaded`). The
 *   filesystem holds their partial chunks too, with nothing to say they are
 *   partial.
 *
 * The cost is that every byte crosses Appwrite once. Files are immutable, so
 * each one crosses exactly once: a clip already in the store from an earlier
 * dump is not fetched again.
 */

/** A file as the instance lists it, before anything is copied. */
export interface SourceFile {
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

export interface BucketSource {
  bucketIds(): readonly string[];
  /** One page of files, in a stable order, starting at `start`. */
  filePage(
    bucketId: string,
    start: PageStart,
    limit: number,
  ): Promise<{ total: number; files: SourceFile[] }>;
  /** The file's bytes, or null if it was deleted after it was listed. */
  download(bucketId: string, fileId: string): Promise<AsyncIterable<Uint8Array> | null>;
  /**
   * The file's bytes from byte `from` on, or null if it is gone (404).
   * `start` is where the body really begins: `from` when the server honoured
   * the range (206), 0 when it answered 200 and sent the whole file.
   *
   * Throws a TransientDownloadError for what is worth retrying: 5xx
   * (Cloudflare's 524 included), a connection that drops, and a body that
   * goes quiet past the idle timeout. Anything else is thrown as itself.
   */
  downloadFrom(
    bucketId: string,
    fileId: string,
    from: number,
  ): Promise<{ body: AsyncIterable<Uint8Array>; start: number } | null>;
}

/**
 * A download failure worth trying again. `restart` says the partial copy is
 * no use to the next attempt (the server could not serve the range asked
 * for), so it starts from byte zero.
 */
export class TransientDownloadError extends Error {
  readonly transient = true;
  readonly restart: boolean;
  constructor(message: string, options: { restart?: boolean; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "TransientDownloadError";
    this.restart = options.restart ?? false;
  }
}

/** By shape, not instanceof, so a second copy of this module still agrees. */
export function isTransient(error: unknown): error is TransientDownloadError {
  return error instanceof Error && (error as { transient?: unknown }).transient === true;
}

/** Where the bytes go. On disk in production, a Map in the tests. */
export interface BlobStore {
  /** Size of the stored (whole) copy, or null if there is none. */
  size(bucketId: string, fileId: string): Promise<number | null>;
  /** sha256 of the stored whole copy, read back from the store. */
  hash(bucketId: string, fileId: string): Promise<string>;
  /** Deletes the stored whole copy, if any. */
  remove(bucketId: string, fileId: string): Promise<void>;
  /** Bytes of the unfinished copy kept for resuming, 0 if there is none. */
  partialSize(bucketId: string, fileId: string): Promise<number>;
  discardPartial(bucketId: string, fileId: string): Promise<void>;
  /**
   * Writes the body into the unfinished copy (appending to it when `append`,
   * from empty otherwise) and moves it into place only if it came to
   * `expectedBytes`. A short copy stays unfinished, for the next attempt to
   * resume; an over-long one is discarded. A body that throws part-way
   * leaves what arrived in the unfinished copy. So a blob under its own name
   * is always a whole one.
   */
  put(
    bucketId: string,
    fileId: string,
    body: AsyncIterable<Uint8Array>,
    expectedBytes: number,
    options?: { append?: boolean },
  ): Promise<{ ok: true; sha256: string } | { ok: false; bytes: number }>;
}

/** An upload is in flight until every chunk has landed. */
export function isComplete(file: Pick<SourceFile, "chunksTotal" | "chunksUploaded">): boolean {
  return file.chunksUploaded >= file.chunksTotal;
}

export const fileKey = (bucketId: string, fileId: string) => `${bucketId}/${fileId}`;

/** Every file in a bucket, complete or not, paged and reconciled like rows. */
export async function listBucket(source: BucketSource, bucketId: string): Promise<SourceFile[]> {
  const { items, expected } = await pageThrough(
    async (start) => {
      const page = await source.filePage(bucketId, start, PAGE_SIZE);
      return { total: page.total, items: page.files };
    },
    (file) => file.$id,
    `bucket ${bucketId}`,
  );
  reconcile(`bucket ${bucketId}`, items.length, expected);
  return items;
}

export interface BucketDump {
  buckets: BackupBucket[];
  files: BackupFile[];
  /** Listed, then gone before it could be fetched. Someone deleted a clip mid-dump. */
  vanished: string[];
  downloaded: number;
  reused: number;
  /** Whole copies left in the store by an earlier run that never finished, hashed and kept. */
  adopted: number;
}

/** How hard to try for one clip. */
export interface RetryOptions {
  /** Attempts in all, the first included. Default 6: one try and five retries. */
  attempts?: number;
  /** Waits before attempt `retry + 1`. Default: 1s, 2s, 4s, 8s, 16s. */
  delay?: (retry: number) => Promise<void>;
}

export const DOWNLOAD_ATTEMPTS = 6;

export const backoffMs = (retry: number) => Math.min(1000 * 2 ** (retry - 1), 30_000);

const sleep = (retry: number) => new Promise<void>((resolve) => setTimeout(resolve, backoffMs(retry)));

/**
 * Copies every complete file into the store and describes it.
 *
 * `previous` is the newest earlier dump's file list. A file whose copy is
 * already in the store at the right size, and whose hash an earlier dump
 * recorded, is not fetched again. Anything else is: a missing copy, a copy of
 * the wrong size, a file no earlier dump hashed.
 */
export async function dumpBuckets(
  source: BucketSource,
  store: BlobStore,
  previous: ReadonlyMap<string, BackupFile>,
  onFile: (message: string) => void = () => {},
  retry: RetryOptions = {},
): Promise<BucketDump> {
  const result: BucketDump = { buckets: [], files: [], vanished: [], downloaded: 0, reused: 0, adopted: 0 };

  for (const bucketId of source.bucketIds()) {
    if (!APPWRITE_ID.test(bucketId)) throw new Error(`Bucket id ${JSON.stringify(bucketId)} is not an Appwrite id.`);
    const summary: BackupBucket = { id: bucketId, files: 0, bytes: 0, incomplete: [] };

    for (const file of await listBucket(source, bucketId)) {
      if (!APPWRITE_ID.test(file.$id)) {
        throw new Error(`File id ${JSON.stringify(file.$id)} in ${bucketId} is not an Appwrite id. Refusing to make it a path.`);
      }
      if (!isComplete(file)) {
        summary.incomplete.push(file.$id);
        continue;
      }

      const sha256 = await copyOf(source, store, previous, file, result, onFile, retry);
      if (sha256 === null) {
        result.vanished.push(fileKey(bucketId, file.$id));
        continue;
      }

      result.files.push({
        $id: file.$id,
        bucketId,
        $permissions: file.$permissions,
        $createdAt: file.$createdAt,
        $updatedAt: file.$updatedAt,
        name: file.name,
        mimeType: file.mimeType,
        sizeOriginal: file.sizeOriginal,
        sha256,
      });
      summary.files += 1;
      summary.bytes += file.sizeOriginal;
    }
    result.buckets.push(summary);
  }

  return result;
}

/**
 * The stored copy's hash, fetching it first if need be. Null if it vanished.
 *
 * In order: a copy an earlier finished dump hashed, at the right size, is
 * reused on that dump's word. A whole copy no finished dump vouches for (an
 * earlier run died before its manifest) is adopted if it is the right size,
 * hashed from disk: the store only ever renames a copy into place once it is
 * whole, so the size is the proof. A copy of the wrong size is deleted and
 * fetched again.
 */
async function copyOf(
  source: BucketSource,
  store: BlobStore,
  previous: ReadonlyMap<string, BackupFile>,
  file: SourceFile,
  tally: { downloaded: number; reused: number; adopted: number },
  onFile: (message: string) => void,
  retry: RetryOptions,
): Promise<string | null> {
  const key = fileKey(file.bucketId, file.$id);
  const stored = await store.size(file.bucketId, file.$id);
  const known = previous.get(key);
  if (known && known.sizeOriginal === file.sizeOriginal && stored === file.sizeOriginal) {
    tally.reused += 1;
    return known.sha256;
  }
  if (stored !== null) {
    if (stored === file.sizeOriginal) {
      const sha256 = await store.hash(file.bucketId, file.$id);
      tally.adopted += 1;
      onFile(`adopted  ${key} (${stored} bytes, left by an unfinished run)`);
      return sha256;
    }
    onFile(`replace  ${key} (${stored} bytes in the store, the instance says ${file.sizeOriginal})`);
    await store.remove(file.bucketId, file.$id);
  }

  // A stall or a 5xx mid-clip is the ordinary case on a homelab behind a
  // tunnel, and the first full dump moves tens of GB. So each failure is
  // retried with backoff, resuming from the bytes already written where the
  // server honours a range. A clip still not whole after the last attempt
  // fails the dump: a backup that quietly skips a clip is worse than one that
  // fails loudly at 3am.
  const attempts = retry.attempts ?? DOWNLOAD_ATTEMPTS;
  const delay = retry.delay ?? sleep;
  // Each run starts its copy from zero; resuming is within a run only, so
  // nothing written by a process that died mid-write is trusted.
  await store.discardPartial(file.bucketId, file.$id);
  let from = 0;
  let last = "";

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (attempt > 1) await delay(attempt - 1);
    try {
      const got = await source.downloadFrom(file.bucketId, file.$id, from);
      if (got === null) {
        await store.discardPartial(file.bucketId, file.$id);
        return null;
      }
      const append = from > 0 && got.start === from;
      if (!append && got.start !== 0) {
        throw new TransientDownloadError(`the server resumed at byte ${got.start}, not ${from}`, { restart: true });
      }
      if (from > 0 && !append) onFile(`restart  ${key} (the server sent the whole file, not the range)`);

      const written = await store.put(file.bucketId, file.$id, got.body, file.sizeOriginal, { append });
      if (written.ok) {
        tally.downloaded += 1;
        onFile(`copied   ${key} (${file.sizeOriginal} bytes)`);
        return written.sha256;
      }
      last = `came back as ${written.bytes} bytes; the instance says ${file.sizeOriginal}`;
      // Short: the store kept it, so resume. Over-long: it was discarded.
      from = written.bytes < file.sizeOriginal ? written.bytes : 0;
    } catch (error) {
      if (!isTransient(error)) throw error;
      last = error.message;
      if (error.restart) await store.discardPartial(file.bucketId, file.$id);
      from = error.restart ? 0 : await store.partialSize(file.bucketId, file.$id);
    }
    if (attempt < attempts) onFile(`retry    ${key} (attempt ${attempt} of ${attempts} failed: ${last})`);
  }

  await store.discardPartial(file.bucketId, file.$id);
  throw new Error(
    `${key} failed ${attempts} times; the last: ${last}. Refusing to write a dump missing a clip.`,
  );
}
