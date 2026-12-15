"use client";

import { browserAppwrite } from "@/appwrite/browser-client";
import { videoPermissions } from "@/appwrite/documents/policy";
import { publicAppwriteConfig } from "@/appwrite/env";
import {
  CHUNK_BYTES,
  chunkRanges,
  contentRange,
  isComplete,
  percentDone,
  remainingChunks,
  type ChunkRange,
} from "./chunks";
import { VIDEO_BUCKET } from "./bucket";

/**
 * A chunked upload that survives a dropped connection.
 *
 * Hand-rolled rather than using `storage.createFile`, and the reason is
 * specific: the SDK's `chunkedUpload` always starts at chunk 0, takes no
 * existing upload id and never asks the server what it already has, so a drop
 * on gym wifi costs the whole file. Verified by reading the SDK, and it is the
 * entire justification for this module existing.
 *
 * Three facts about the server make this safe, all verified against the
 * instance rather than assumed:
 *
 *   1. The upload id IS the file id we choose, so a half-finished upload is
 *      addressable from state we already hold -- including after a reload.
 *   2. A user session can read `chunksUploaded` on an incomplete file, so the
 *      client can discover its own resume point without a server route.
 *   3. Re-sending a chunk the server already has is idempotent: the count does
 *      not double-count. So a response lost in flight is harmless, and this
 *      errs toward sending again rather than stranding an upload.
 *
 * Sequential, deliberately. Appwrite reports progress as a COUNT, not a map of
 * which ranges landed, so uploading in order is what makes that number a
 * resume point. Parallel chunks do assemble correctly -- also verified -- but
 * then "four uploaded" cannot tell you which four, and resume is guesswork. On
 * gym wifi, resumable beats fast.
 *
 * A failed chunk is retried inside the attempt, not left for the next app
 * open: see `RETRY` and `sendWithRetry` below.
 */

export interface UploadHandle {
  fileId: string;
  /** 0-100. Counts only chunks the server has confirmed. */
  onProgress?: (percent: number) => void;
  /** Lets the caller stop without the upload being treated as failed. */
  signal?: AbortSignal;
}

export type ChunkOutcome =
  | { ok: true; complete: boolean; uploadedCount: number }
  | { ok: false; retryable: boolean; authExpired?: true; message: string };

/**
 * The retry policy for one chunk. Retries cover network errors, 408, 429 and
 * 5xx (what `sendChunk` calls retryable); every other 4xx stays permanent.
 */
export const RETRY = {
  /** Sends of one chunk, the first included. */
  maxTriesPerChunk: 6,
  /**
   * Wall time one chunk may spend on tries, waits and offline pauses. Six
   * tries that each sit at a 60 s proxy timeout are six minutes on their own,
   * so the clock bounds a chunk as well as the count does.
   */
  chunkBudgetMs: 5 * 60_000,
  /** Backoff ceiling is `backoffBaseMs * 2^n`, capped at `backoffCapMs`. */
  backoffBaseMs: 1_000,
  backoffCapMs: 30_000,
  /**
   * A JWT this old is replaced before the next try. Appwrite's last 15
   * minutes. The check runs before every try, retries included, so a token is
   * never more than this old when a POST starts, however long retrying runs.
   */
  tokenMaxAgeMs: 10 * 60_000,
} as const;

/**
 * Full-jitter exponential backoff: uniform between 0 and
 * min(30 s, 1 s x 2^retry), where `retry` is 0 for the first retry. Pure; the
 * random source is a parameter so a test can pin both ends of the range.
 */
export function backoffDelayMs(retry: number, random: () => number = Math.random): number {
  const ceiling = Math.min(RETRY.backoffCapMs, RETRY.backoffBaseMs * 2 ** Math.max(0, retry));
  return random() * ceiling;
}

/**
 * Everything the retry logic reads from the outside world, in one place so a
 * test can swap all of it and run six retries in no real time.
 */
export interface RetryDeps {
  now: () => number;
  /** In [0, 1), like Math.random. */
  random: () => number;
  /** Resolves after `ms`, or as soon as `signal` aborts. The caller checks the signal. */
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  isOnline: () => boolean;
  /** Resolves true when the browser is online, false on timeout or abort. */
  waitForOnline: (timeoutMs: number, signal?: AbortSignal) => Promise<boolean>;
}

const browserOnline = () => typeof navigator === "undefined" || navigator.onLine !== false;

export const defaultRetryDeps: RetryDeps = {
  now: () => Date.now(),
  random: () => Math.random(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal?.addEventListener("abort", done, { once: true });
    }),
  isOnline: browserOnline,
  waitForOnline: (timeoutMs, signal) =>
    new Promise<boolean>((resolve) => {
      if (browserOnline()) return resolve(true);
      if (signal?.aborted || timeoutMs <= 0) return resolve(false);
      const finish = (online: boolean) => {
        clearTimeout(timer);
        window.removeEventListener("online", onOnline);
        signal?.removeEventListener("abort", onAbort);
        resolve(online);
      };
      const onOnline = () => finish(true);
      const onAbort = () => finish(false);
      const timer = setTimeout(() => finish(false), timeoutMs);
      window.addEventListener("online", onOnline);
      signal?.addEventListener("abort", onAbort, { once: true });
    }),
};

/** What the caller is told when no JWT can be had: the clip waits, it is not refused. */
const SIGNED_OUT = { ok: false, retryable: true, authExpired: true, message: "Not signed in" } as const;

/**
 * Statuses that say "not now" rather than "never": an expired token, a
 * timeout, a rate limit. The same set the offline queue's `classify` retries,
 * less 403 -- on a create, Appwrite's 403 is the bucket refusing the file.
 */
const TRANSIENT_4XX = new Set([401, 408, 429]);

const endpoint = () =>
  publicAppwriteConfig({
    NEXT_PUBLIC_APPWRITE_ENDPOINT: process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT,
    NEXT_PUBLIC_APPWRITE_PROJECT_ID: process.env.NEXT_PUBLIC_APPWRITE_PROJECT_ID,
    NEXT_PUBLIC_APPWRITE_DATABASE_ID: process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID,
  });

/**
 * How far the server already got, or 0 if it has never seen this id.
 *
 * A missing file is not an error -- it is the normal answer for an upload that
 * has not started -- so it resolves to zero rather than throwing.
 */
export async function uploadedSoFar(fileId: string): Promise<number> {
  try {
    const file = await browserAppwrite().storage.getFile({
      bucketId: VIDEO_BUCKET,
      fileId,
    });
    const uploaded = (file as unknown as { chunksUploaded?: number }).chunksUploaded;
    return typeof uploaded === "number" ? uploaded : 0;
  } catch {
    return 0;
  }
}

/** Sends one chunk. The retry policy lives with the caller, not here. */
async function sendChunk(
  blob: Blob,
  fileId: string,
  athleteId: string,
  name: string,
  range: { start: number; end: number },
  jwt: string,
  signal?: AbortSignal,
): Promise<ChunkOutcome> {
  const config = endpoint();

  const form = new FormData();
  form.append("fileId", fileId);
  for (const permission of videoPermissions({ athleteId })) {
    form.append("permissions[]", permission);
  }
  form.append("file", new File([blob.slice(range.start, range.end + 1)], name), name);

  try {
    const response = await fetch(`${config.endpoint}/storage/buckets/${VIDEO_BUCKET}/files`, {
      method: "POST",
      headers: {
        "x-appwrite-project": config.projectId,
        "x-appwrite-jwt": jwt,
        // Absolute offsets into the WHOLE file and the whole file's size --
        // not the slice's. The slice is only the bytes on the wire; the header
        // is what tells Appwrite where they belong.
        "content-range": contentRange({ index: 0, ...range }, blob.size),
        "x-appwrite-id": fileId,
      },
      body: form,
      signal,
    });

    const body = (await response.json().catch(() => ({}))) as {
      chunksUploaded?: number;
      chunksTotal?: number;
      message?: string;
    };

    if (!response.ok) {
      const message = body.message ?? `Upload failed (${response.status})`;
      // An expired JWT is the token's age, not a verdict on the file. The
      // caller mints a fresh one; dropping the clip here is how an athlete
      // lost a 15-minute upload to a 15-minute token.
      if (response.status === 401) return { ok: false, retryable: true, authExpired: true, message };
      // Any other 4xx is the server saying no -- a file too large, a bad
      // type. Retrying that forever is a loop, not resilience. 5xx, timeouts,
      // rate limits and network failures are worth another go.
      return {
        ok: false,
        retryable: response.status >= 500 || TRANSIENT_4XX.has(response.status),
        message,
      };
    }

    const uploadedCount = body.chunksUploaded ?? 0;
    return {
      ok: true,
      uploadedCount,
      complete: isComplete(uploadedCount, body.chunksTotal ?? 0),
    };
  } catch (error) {
    if (signal?.aborted) return { ok: false, retryable: false, message: "Cancelled" };
    // A dropped connection, which is the case this whole module exists for.
    return { ok: false, retryable: true, message: (error as Error).message };
  }
}

export type UploadResult =
  | { ok: true; fileId: string }
  | {
      ok: false;
      retryable: boolean;
      /** No usable session: the clip waits for the athlete to sign back in. */
      authExpired?: true;
      message: string;
      uploadedCount: number;
    };

async function mintJwt(): Promise<string | null> {
  try {
    return (await browserAppwrite().account.createJWT()).jwt;
  } catch {
    return null;
  }
}

export interface UploadOptions extends Omit<UploadHandle, "fileId"> {
  /** Clock, dice, sleeping and online state. Tests swap these; the defaults are the browser's. */
  deps?: Partial<RetryDeps>;
}

type Failure = Extract<ChunkOutcome, { ok: false }>;

const CANCELLED: Failure = { ok: false, retryable: true, message: "Cancelled" };
/** The phone stayed offline for the chunk's whole budget. The clip waits, it is not refused. */
const OFFLINE: Failure = { ok: false, retryable: true, message: "Offline" };

/**
 * Uploads what the server does not already have.
 *
 * Safe to call again on the same file id after a failure: it asks the server
 * where it got to and carries on from there, which is the whole point.
 */
export async function uploadResumable(
  blob: Blob,
  { fileId, athleteId, name }: { fileId: string; athleteId: string; name: string },
  { onProgress, signal, deps: overrides }: UploadOptions = {},
): Promise<UploadResult> {
  const deps: RetryDeps = { ...defaultRetryDeps, ...overrides };
  const ranges = chunkRanges(blob.size, CHUNK_BYTES);
  if (ranges.length === 0) {
    return { ok: false, retryable: false, message: "That file is empty.", uploadedCount: 0 };
  }

  // One JWT for the attempt, replaced by age (see `RETRY.tokenMaxAgeMs`) or,
  // once, after a 401. Not one per chunk: a 150MB clip is 30 chunks, and
  // minting each would be 30 avoidable round trips before any bytes move, on
  // exactly the connection this module exists to tolerate.
  const firstJwt = await mintJwt();
  if (!firstJwt) return { ...SIGNED_OUT, uploadedCount: 0 };
  let jwt: string = firstJwt;
  let jwtMintedAt = deps.now();
  // Whether the one reactive refresh, after a 401, has been spent. Refreshing
  // by age does not touch it: it is a different question (is this token old?)
  // from the one the 401 answers (is this token the problem at all?).
  let refreshed = false;

  let uploadedCount = await uploadedSoFar(fileId);
  onProgress?.(percentDone(uploadedCount, ranges.length));

  /**
   * Sends one chunk, retrying inside the attempt. Returns the outcome that
   * ends it: a landed chunk, a permanent refusal, or a transient failure that
   * ran out of tries, time or network.
   */
  async function sendWithRetry(range: ChunkRange): Promise<ChunkOutcome> {
    const startedAt = deps.now();
    const spent = () => deps.now() - startedAt;
    let tries = 0;
    // Whether this chunk's token is one the reactive refresh minted. Any 401
    // on it is a verdict (F9), however many transient failures come between:
    // inside one chunk's five minutes a fresh token is nowhere near its
    // fifteen, so a retry after a 503 must not turn the second 401 back into
    // "wait for sign-in".
    let justRefreshed = false;
    // The failure to report if retrying has to stop; null before the first.
    let last: Failure | null = null;
    // Set after a failure: the server may have the chunk, so ask before resending.
    let resync = false;

    for (;;) {
      if (signal?.aborted) return CANCELLED;
      if (last && spent() >= RETRY.chunkBudgetMs) return last;

      // No point sending, or sleeping, into a dead network. Not a try: a
      // phone in a lift should not use up the six. The wait is bounded by what
      // is left of the budget, so an upload that never gets signal comes back
      // as pending rather than wedging `resumeInterruptedUploads`, which
      // works through the clips one at a time.
      if (!deps.isOnline()) {
        const back = await deps.waitForOnline(Math.max(0, RETRY.chunkBudgetMs - spent()), signal);
        if (signal?.aborted) return CANCELLED;
        if (!back) return OFFLINE;
      }

      if (resync) {
        // Never backwards: `uploadedSoFar` answers 0 when it cannot reach the
        // server, which is what a flaky network gives, and that is not the
        // server forgetting what it holds.
        uploadedCount = Math.max(uploadedCount, await uploadedSoFar(fileId));
        // The retry exists because the last answer never arrived. If the
        // server holds this chunk, the bytes landed and only the reply was
        // lost: carry on from the next one rather than re-sending 5 MiB.
        if (uploadedCount > range.index) {
          return { ok: true, uploadedCount, complete: isComplete(uploadedCount, ranges.length) };
        }
      }

      if (deps.now() - jwtMintedAt >= RETRY.tokenMaxAgeMs) {
        const fresh = await mintJwt();
        // Failing to mint is not a verdict on the session (the network may be
        // the problem). The old token may still be good; if it is not, the 401
        // path below finds out and decides.
        if (fresh) {
          jwt = fresh;
          jwtMintedAt = deps.now();
        }
      }

      const outcome = await sendChunk(blob, fileId, athleteId, name, range, jwt, signal);
      if (outcome.ok) return outcome;

      if (outcome.authExpired) {
        // A 401 is never backed off: it is the token's age or a verdict, and
        // waiting changes neither.
        // Refused again with a JWT minted a moment ago: the 401 was never
        // about the session. An athlete with no circle team gets exactly this,
        // on the first chunk, with a message about permissions
        // (scripts/e2e-video.mts). That is a refusal, and a refusal held as
        // pending is retried forever.
        if (justRefreshed) return { ok: false, retryable: false, message: outcome.message };
        // A later chunk refused after an earlier refresh worked is the session
        // running out again (a very slow upload), not a refusal of a file the
        // server was already accepting. Kept, without a second mint.
        if (refreshed) return outcome;
        // Once per attempt. Minting in a loop would only hammer the server.
        refreshed = true;
        const fresh = await mintJwt();
        if (!fresh) return SIGNED_OUT;
        jwt = fresh;
        jwtMintedAt = deps.now();
        justRefreshed = true;
        // The refused chunk never landed, so it is the one to send again.
        resync = false;
        continue;
      }
      // Any other 4xx is the server saying no: retrying it is a loop.
      if (!outcome.retryable) return outcome;

      last = outcome;
      resync = true;
      // Offline when it failed: the network, not the chunk. The wait at the
      // top of the loop is the pause, and it spends no try.
      if (!deps.isOnline()) continue;

      tries += 1;
      if (tries >= RETRY.maxTriesPerChunk) return outcome;
      const delay = backoffDelayMs(tries - 1, deps.random);
      // Do not sleep past the budget only to send one more try.
      if (spent() + delay >= RETRY.chunkBudgetMs) return outcome;
      await deps.sleep(delay, signal);
    }
  }

  for (const range of remainingChunks(ranges, uploadedCount)) {
    if (signal?.aborted) {
      return { ok: false, retryable: true, message: "Cancelled", uploadedCount };
    }

    const outcome = await sendWithRetry(range);
    if (!outcome.ok) {
      return { ...outcome, uploadedCount };
    }

    uploadedCount = outcome.uploadedCount;
    onProgress?.(percentDone(uploadedCount, ranges.length));
    if (outcome.complete) return { ok: true, fileId };
  }

  // Every chunk sent. The server agreeing is what makes it finished, so this
  // asks rather than assuming -- a lost final response would otherwise report
  // success on an incomplete file.
  const final = await uploadedSoFar(fileId);
  return isComplete(final, ranges.length)
    ? { ok: true, fileId }
    : {
        ok: false,
        retryable: true,
        message: "Upload did not finish",
        uploadedCount: final,
      };
}
