/**
 * What the coach is told when a clip will not play (UI review slice U4).
 *
 * The old line guessed a cause ("may still be uploading, or the athlete may
 * have withdrawn access"). The first half is a guess, and the second half told
 * a coach about the athlete's consent state. This maps the one thing the
 * browser does tell us, `video.error.code`, to a class, and the class to words
 * that never name a cause the client cannot know.
 *
 * Pure. No DOM, no `MediaError` global: that constructor is missing under SSR
 * and the numbers are fixed by the HTML spec, so they are written out here.
 *
 * What the codes can and cannot say [Fact: MDN MediaError.code; HTML spec]:
 *
 *   1 MEDIA_ERR_ABORTED            the fetch was cancelled by the user agent
 *   2 MEDIA_ERR_NETWORK            a network error after the resource was known usable
 *   3 MEDIA_ERR_DECODE             the bytes arrived and then failed to decode
 *   4 MEDIA_ERR_SRC_NOT_SUPPORTED  no usable source
 *
 * Code 4 is where this stops being knowable. Browsers report an HTTP 404, 403
 * or 5xx on the `src` request as code 4 as well as an unsupported codec, and
 * /api/clip/[fileId] answers a bare 404 for every refusal (expired ticket,
 * withdrawn access, missing file). So code 4 alone is not "the format will not
 * play", and neither is code 4 with no proxy. `formatProven` exists for the day
 * the client has a real signal (for example a ranged probe of the same URL
 * that came back 206); until then the player never sets it.
 */

/** The class a media error falls into. */
export type MediaFailure = "network" | "unsupported" | "other";

const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

/**
 * The class of a media element's `error`.
 *
 * Takes the structural minimum, so a test can pass `{ code: 2 }` and jsdom's
 * always-null `error` is a valid input. A missing error, a missing code, or a
 * code outside 1 to 4 is "other": the event fired and we learned nothing.
 * Aborted (1) and decode (3) are "other" on purpose: aborted is not a failure
 * the coach can act on, and a decode failure can be a corrupt file as easily as
 * a codec this browser lacks.
 */
export function mediaFailureOf(error: { code?: unknown } | null | undefined): MediaFailure {
  const code = error?.code;
  if (code === MEDIA_ERR_NETWORK) return "network";
  if (code === MEDIA_ERR_SRC_NOT_SUPPORTED) return "unsupported";
  return "other";
}

export interface ClipFailureView {
  message: string;
  /** Whether trying again can help. Never true for a proven format failure. */
  retry: boolean;
}

export const NETWORK_MESSAGE = "Couldn't load this clip. Try again.";
export const FORMAT_MESSAGE = "This clip's format won't play in this browser.";
/** A cause we cannot know is not named. */
export const NEUTRAL_MESSAGE = "This clip didn't play. Try again.";

/**
 * The words and the Retry decision for a failure class.
 *
 * `formatProven` is true only when the caller knows the bytes were reachable
 * and the format is what failed. An "unsupported" class without it reads as
 * the neutral line with Retry, the same as an unknown code.
 */
export function clipFailureView(failure: MediaFailure, formatProven = false): ClipFailureView {
  if (failure === "network") return { message: NETWORK_MESSAGE, retry: true };
  if (failure === "unsupported" && formatProven) return { message: FORMAT_MESSAGE, retry: false };
  return { message: NEUTRAL_MESSAGE, retry: true };
}
