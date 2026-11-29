/**
 * Sequential chunked upload of one clip, for the restore.
 *
 * The SDK's `storage.createFile` sends the first 5MB chunk and then up to
 * eight more at once. Restoring a few GB of clips that way exhausted the
 * Appwrite worker's 512MB PHP memory limit (`Local.php` failing to allocate
 * 5242880 bytes), the worker died, and the client sat on undici's 300s header
 * timeout for an answer that was never coming. So this sends one chunk at a
 * time, waits for the server to acknowledge it, and only then reads the next
 * one off disk.
 *
 * The HTTP contract is the SDK's own (node-appwrite 28, `Client.chunkedUpload`):
 * a multipart POST to `/storage/buckets/{bucketId}/files` carrying `fileId`,
 * the chunk as `file` and each permission as `permissions[]`;
 * `Content-Range: bytes <start>-<end>/<size>` on every chunk of a file over
 * 5MB; and `x-appwrite-id: <fileId>` on every chunk after the first. Appwrite
 * works out the chunk index from the range and the chunk size, so the chunk
 * size has to stay 5MB.
 *
 * The key goes in a header and nowhere else. Errors name the file, the chunk
 * and the status, never the request.
 */
import { openAsBlob } from "node:fs";
import { backoffMs } from "../appwrite/backup/bucket";
import type { Outcome } from "../appwrite/backup/restore";

/** node-appwrite's `Client.CHUNK_SIZE`. Appwrite derives chunk indexes from it. */
export const CHUNK_SIZE = 5 * 1024 * 1024;

export const DEFAULT_RESTORE_IDLE_TIMEOUT_MS = 60_000;

/** Retries per chunk, after the first try. */
export const CHUNK_RETRIES = 5;

/** The response format the SDK pins, so the file model comes back as it expects. */
const RESPONSE_FORMAT = "1.9.6";

/**
 * `SNB_RESTORE_IDLE_TIMEOUT_MS`, or 60s: how long one chunk may go without an
 * answer before it is aborted and retried. Well under undici's 300s.
 */
export function restoreIdleTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.SNB_RESTORE_IDLE_TIMEOUT_MS;
  if (raw === undefined || raw === "") return DEFAULT_RESTORE_IDLE_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(
      `SNB_RESTORE_IDLE_TIMEOUT_MS must be a whole number of milliseconds above zero, not ${JSON.stringify(raw)}.`,
    );
  }
  return value;
}

export interface UploadOptions {
  endpoint: string;
  projectId: string;
  apiKey: string;
  /** Abort a chunk with no answer for this long. Default: restoreIdleTimeoutMs(). */
  idleTimeoutMs?: number;
  /** Retries per chunk after the first try. Default: CHUNK_RETRIES. */
  retries?: number;
  /** Waits before retry `n` (1-based). Default: 1s, 2s, 4s, 8s, 16s. */
  delay?: (retry: number) => Promise<void>;
  /** For tests only. Appwrite needs CHUNK_SIZE. */
  chunkSize?: number;
  /** For tests. */
  fetch?: typeof fetch;
}

export interface UploadFile {
  bucketId: string;
  fileId: string;
  name: string;
  permissions: readonly string[];
  /** The verified copy on disk. */
  path: string;
}

/** Worth another go: a stall, a dropped connection, a 5xx, a 408 or a 429. */
class TransientUploadError extends Error {}

type ChunkResult = { kind: "conflict" } | { kind: "ok"; complete: boolean };

const sleep = (retry: number) => new Promise<void>((resolve) => setTimeout(resolve, backoffMs(retry)));

const describe = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

/**
 * Uploads `file` one chunk at a time. "created" when this run finished it,
 * "existed" when Appwrite already held the whole file (a 409 on the first
 * chunk), which is what a re-run of a restore should meet.
 *
 * A chunk that stalls, drops or meets a 5xx is re-sent, up to `retries` times
 * with backoff; Appwrite accepts a chunk twice. Only acknowledged chunks are
 * skipped, so the upload resumes at the first chunk the server has not
 * answered for. A 409 after this run has had a chunk acknowledged means the
 * file completed server-side while its last answer was lost, so it counts as
 * created. A partial upload left by an earlier run is filled in from the
 * start: its `chunksUploaded` is a count, not a list, so it cannot say which
 * chunks are missing.
 */
export async function uploadSequentially(file: UploadFile, options: UploadOptions): Promise<Outcome> {
  const label = `${file.bucketId}/${file.fileId}`;
  const chunkSize = options.chunkSize ?? CHUNK_SIZE;
  const retries = options.retries ?? CHUNK_RETRIES;
  const delay = options.delay ?? sleep;
  // File-backed: a slice is read off disk when it is sent, so no more than
  // one chunk of a clip is ever in memory.
  const blob = await openAsBlob(file.path);
  const size = blob.size;
  const chunks = size <= chunkSize ? 1 : Math.ceil(size / chunkSize);

  let next = 0;
  while (next < chunks) {
    const start = next * chunkSize;
    const end = Math.min(start + chunkSize, size);
    let result: ChunkResult | undefined;
    for (let attempt = 0; result === undefined; attempt += 1) {
      try {
        result = await sendChunk(file, options, blob.slice(start, end), {
          index: next,
          ranged: chunks > 1,
          start,
          end,
          size,
          label,
        });
      } catch (error) {
        if (!(error instanceof TransientUploadError)) throw error;
        if (attempt >= retries) {
          throw new Error(
            `Upload of ${label} failed at chunk ${next + 1} of ${chunks} after ${attempt + 1} attempts; ` +
              `the last: ${error.message}. The clip is not restored; re-run to resume it.`,
            { cause: error },
          );
        }
        await delay(attempt + 1);
      }
    }
    if (result.kind === "conflict") return next === 0 ? "existed" : "created";
    next += 1;
    // Filling in an earlier run's partial upload can complete it early.
    if (result.complete) break;
  }
  return "created";
}

async function sendChunk(
  file: UploadFile,
  options: UploadOptions,
  chunk: Blob,
  at: { index: number; ranged: boolean; start: number; end: number; size: number; label: string },
): Promise<ChunkResult> {
  const where = at.ranged ? `${at.label} chunk at byte ${at.start}` : at.label;
  const url = `${options.endpoint}/storage/buckets/${encodeURIComponent(file.bucketId)}/files`;
  const headers: Record<string, string> = {
    "x-appwrite-project": options.projectId,
    "x-appwrite-key": options.apiKey,
    "x-appwrite-response-format": RESPONSE_FORMAT,
    accept: "application/json",
  };
  if (at.ranged) headers["content-range"] = `bytes ${at.start}-${at.end - 1}/${at.size}`;
  if (at.index > 0) headers["x-appwrite-id"] = file.fileId;

  const form = new FormData();
  form.append("fileId", file.fileId);
  form.append("file", chunk, file.name);
  for (const permission of file.permissions) form.append("permissions[]", permission);

  const idle = options.idleTimeoutMs ?? restoreIdleTimeoutMs();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`no answer for ${idle}ms`)), idle);
  // A timer must never be what keeps the process alive.
  timer.unref?.();
  // Raced against the request rather than trusting the fetch implementation
  // to honour its signal, so a stall ends on this timer whatever is underneath.
  const aborted = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
  });
  aborted.catch(() => {});

  try {
    let response: Response;
    let text: string;
    try {
      response = await Promise.race([
        (options.fetch ?? fetch)(url, {
          method: "POST",
          headers,
          body: form,
          cache: "no-store",
          signal: controller.signal,
        }),
        aborted,
      ]);
      text = await Promise.race([response.text(), aborted]);
    } catch (error) {
      throw new TransientUploadError(
        `${where} got no answer: ${describe(controller.signal.reason ?? error)}`,
        { cause: error },
      );
    }

    if (response.status === 409) return { kind: "conflict" };
    if (response.status >= 500 || response.status === 408 || response.status === 429) {
      throw new TransientUploadError(`${where} failed: HTTP ${response.status}.`);
    }
    const body = parse(text);
    if (!response.ok) {
      const reason = typeof body?.message === "string" ? ` ${body.message}` : "";
      const type = typeof body?.type === "string" ? ` (${body.type})` : "";
      throw new Error(`Upload of ${where} failed: HTTP ${response.status}.${reason}${type}`);
    }
    const uploaded = body?.chunksUploaded;
    const total = body?.chunksTotal;
    return {
      kind: "ok",
      complete: typeof uploaded === "number" && typeof total === "number" && uploaded >= total,
    };
  } finally {
    clearTimeout(timer);
  }
}

function parse(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
