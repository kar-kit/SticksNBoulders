import { RETRY, backoffDelayMs, defaultRetryDeps, uploadResumable, type RetryDeps } from "./resumable-upload";

/**
 * The transport against a fake Appwrite that keeps real upload state: which
 * chunks it holds, and what `getFile` reports as `chunksUploaded`. Each test
 * then breaks one thing about the wire -- a refusal, a 5xx, a drop, a lost
 * response -- and checks what the caller is told.
 *
 * Chunks are shrunk to 4 bytes so a 10-byte blob is three chunks (0-3, 4-7,
 * 8-9) and every boundary is visible in the content-range headers.
 */

vi.mock("./chunks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./chunks")>()),
  CHUNK_BYTES: 4,
}));

vi.mock("@/appwrite/env", () => ({
  publicAppwriteConfig: () => ({
    endpoint: "https://appwrite.test/v1",
    projectId: "p",
    databaseId: "sticksnboulders",
  }),
}));

const server = vi.hoisted(() => ({
  /** Distinct chunk starts the server holds, which is what Appwrite counts. */
  held: new Set<number>(),
  total: 0,
  /** Per-call override, by the 1-based number of the chunk POST. */
  script: new Map<
    number,
    | "refuse"
    | "expired"
    | "no-circle"
    | "timeout"
    | "throttled"
    | "error"
    | "drop"
    | "lose-response"
    | "unreadable"
    | "unreadable-unheld"
    | "forbidden"
    | "too-large"
    | "drop-offline"
  >(),
  posts: [] as string[],
  /** The JWT each chunk POST carried, in order. */
  jwts: [] as string[],
  jwtFails: false,
  /** Mints succeed up to this many calls, then the session is gone. */
  jwtMintsLeft: Infinity,
  jwtCalls: 0,
  /** Every call the server saw, in order: "getFile" and "post <range>". */
  log: [] as string[],
  getFileCalls: 0,
  /** From this getFile call on, getFile throws (a flaky network); 0 = never. */
  getFileFailsFrom: 0,
  /** The injected clock the retry logic reads, in ms. */
  clock: { t: 0 },
  /** How long each chunk POST takes on this fake connection. */
  postMs: 0,
  /** The clock reading at which each JWT was minted. */
  mintedAt: new Map<string, number>(),
  /** A JWT older than this is refused with a 401, like Appwrite's 15 minutes. 0 = never. */
  jwtLifeMs: 0,
  /** navigator.onLine as the retry logic sees it. */
  online: true,
}));

vi.mock("@/appwrite/browser-client", () => ({
  browserAppwrite: () => ({
    storage: {
      async getFile() {
        server.getFileCalls += 1;
        server.log.push("getFile");
        if (server.getFileFailsFrom && server.getFileCalls >= server.getFileFailsFrom) {
          throw new Error("network");
        }
        if (server.held.size === 0) throw Object.assign(new Error("not found"), { code: 404 });
        return { chunksUploaded: server.held.size };
      },
    },
    account: {
      async createJWT() {
        server.jwtCalls += 1;
        if (server.jwtFails || server.jwtCalls > server.jwtMintsLeft) throw new Error("no session");
        const jwt = `jwt-${server.jwtCalls}`;
        server.mintedAt.set(jwt, server.clock.t);
        return { jwt };
      },
    },
  }),
}));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const fakeFetch = vi.fn(async (url: string, init: RequestInit) => {
  try {
    return await handlePost(url, init);
  } finally {
    // The request took this long, whatever came back.
    server.clock.t += server.postMs;
  }
});

async function handlePost(_url: string, init: RequestInit): Promise<Response> {
  const headers = init.headers as Record<string, string>;
  const range = headers["content-range"];
  server.posts.push(range);
  server.log.push(`post ${range}`);
  const jwt = headers["x-appwrite-jwt"];
  server.jwts.push(jwt);
  if (server.jwtLifeMs && server.clock.t - (server.mintedAt.get(jwt) ?? 0) > server.jwtLifeMs) {
    return json(401, { message: "Failed to verify JWT. Expired token", type: "user_jwt_invalid" });
  }
  const [, start, , size] = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range)!.map(Number);
  server.total = Math.ceil(size / 4);

  switch (server.script.get(server.posts.length)) {
    case "refuse":
      return json(400, { message: "File extension not allowed" });
    case "expired":
      // The JWT ran out partway through a long upload on slow wifi.
      return json(401, { message: "Failed to verify JWT. Expired token", type: "user_jwt_invalid" });
    case "no-circle":
      // An athlete with no circle team cannot stamp the clip's read role.
      // Appwrite says so with a 401, whatever JWT carries the request.
      return json(401, {
        message: 'Permissions must be one of: (any, users, user:joey)',
        type: "user_unauthorized",
      });
    case "timeout":
      return json(408, { message: "Request timeout" });
    case "throttled":
      return json(429, { message: "Rate limit for the current endpoint has been exceeded" });
    case "error":
      return json(503, { message: "Service unavailable" });
    case "drop":
      throw new TypeError("Failed to fetch");
    case "lose-response":
      // The bytes landed; the connection died before the answer came back.
      server.held.add(start);
      throw new TypeError("Failed to fetch");
    case "unreadable":
      // A 200 whose body never arrived intact: the server may or may not
      // have finished, and the response cannot say which.
      server.held.add(start);
      return new Response("<truncated", { status: 200 });
    case "unreadable-unheld":
      // The same unreadable 200, but the chunk did not actually land.
      return new Response("<truncated", { status: 200 });
    case "forbidden":
      return json(403, { message: "Bucket refused the file" });
    case "too-large":
      return json(413, { message: "File size too large" });
    case "drop-offline":
      // The phone lost its connection: the browser flips to offline as the fetch dies.
      server.online = false;
      throw new TypeError("Failed to fetch");
  }
  server.held.add(start);
  return json(201, { chunksUploaded: server.held.size, chunksTotal: server.total });
}

const blob = () => new Blob(["0123456789"]);
const target = { fileId: "file-1", athleteId: "joey", name: "clip.mp4" };

/**
 * The retry logic's clock, dice, sleeping and online state, all fake, so a
 * test that retries six times takes no real time and sees every delay. The
 * clock is the server's: a sleep or a slow POST moves it, and nothing else does.
 */
const fake = {
  sleeps: [] as number[],
  waits: [] as number[],
  random: 0.5,
  /** Whether the phone comes back online when the upload waits for it. */
  cameBack: true,
  onWait: (() => {}) as () => void,
};
const deps: RetryDeps = {
  now: () => server.clock.t,
  random: () => fake.random,
  sleep: async (ms) => {
    fake.sleeps.push(ms);
    server.clock.t += ms;
  },
  isOnline: () => server.online,
  waitForOnline: async (timeoutMs) => {
    fake.waits.push(timeoutMs);
    fake.onWait();
    if (!fake.cameBack) return false;
    server.online = true;
    return true;
  },
};
const upload = (options: { onProgress?: (percent: number) => void; signal?: AbortSignal } = {}) =>
  uploadResumable(blob(), target, { deps, ...options });

beforeEach(() => {
  server.held = new Set();
  server.total = 0;
  server.script = new Map();
  server.posts = [];
  server.jwts = [];
  server.jwtFails = false;
  server.jwtMintsLeft = Infinity;
  server.jwtCalls = 0;
  server.log = [];
  server.getFileCalls = 0;
  server.getFileFailsFrom = 0;
  server.clock.t = 0;
  server.postMs = 0;
  server.mintedAt = new Map();
  server.jwtLifeMs = 0;
  server.online = true;
  fake.sleeps = [];
  fake.waits = [];
  fake.random = 0.5;
  fake.cameBack = true;
  fake.onWait = () => {};
  fakeFetch.mockClear();
  vi.stubGlobal("fetch", fakeFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a clean upload", () => {
  it("sends every chunk in order at its absolute offset, and finishes", async () => {
    const progress: number[] = [];
    const result = await upload({ onProgress: (p) => progress.push(p) });

    expect(result).toEqual({ ok: true, fileId: "file-1" });
    expect(server.posts).toEqual(["bytes 0-3/10", "bytes 4-7/10", "bytes 8-9/10"]);
    expect(progress).toEqual([0, 33, 67, 100]);
    // One JWT for the attempt, not one per chunk.
    expect(server.jwtCalls).toBe(1);
  });
});

describe("when the server says no", () => {
  /**
   * A 4xx is a decision, not a fault: wrong type, too big. (Not an expired
   * session, and not a timeout or a rate limit -- those are below.)
   * Reported as permanent so the caller drops it instead of re-sending the
   * same refused bytes on every app start until the attempt cap.
   */
  it("reports a 4xx as permanent and stops sending", async () => {
    server.script.set(2, "refuse");
    const result = await upload();

    expect(result).toEqual({
      ok: false,
      retryable: false,
      message: "File extension not allowed",
      uploadedCount: 1,
    });
    expect(server.posts).toHaveLength(2);
    expect(fake.sleeps).toEqual([]);
  });

  it.each(["forbidden", "too-large"] as const)("does not retry a %s refusal (403, 413)", async (kind) => {
    server.script.set(2, kind);
    const result = await upload();

    expect(result).toMatchObject({ ok: false, retryable: false, uploadedCount: 1 });
    expect(server.posts).toHaveLength(2);
    expect(fake.sleeps).toEqual([]);
    expect(fake.waits).toEqual([]);
  });
});

describe("when the session runs out partway through", () => {
  /**
   * A JWT lasts 15 minutes and a 150MB clip on gym wifi can take longer. The
   * 401 is the token's age, not a verdict on the file, so the transport mints
   * one fresh JWT and carries on from the chunk that was refused.
   */
  it("mints one fresh JWT and resends the refused chunk, then finishes", async () => {
    server.script.set(2, "expired");
    const result = await upload();

    expect(result).toEqual({ ok: true, fileId: "file-1" });
    expect(server.posts).toEqual(["bytes 0-3/10", "bytes 4-7/10", "bytes 4-7/10", "bytes 8-9/10"]);
    expect(server.jwts).toEqual(["jwt-1", "jwt-1", "jwt-2", "jwt-2"]);
    expect(server.jwtCalls).toBe(2);
  });

  it("keeps the upload resumable when the session itself is gone", async () => {
    server.script.set(2, "expired");
    server.jwtMintsLeft = 1;
    const result = await upload();

    expect(result).toEqual({
      ok: false,
      retryable: true,
      authExpired: true,
      message: "Not signed in",
      uploadedCount: 1,
    });
    expect(server.posts).toHaveLength(2);
  });

  /**
   * A 401 is not always the token's age. An athlete with no circle team is
   * refused on the first chunk with a 401 about permissions (scripts/
   * e2e-video.mts). The tell is that a JWT minted a moment ago is refused
   * too: that is a verdict on the upload, not on the session, and holding the
   * clip as pending would retry it forever.
   */
  it("treats a 401 that a freshly minted JWT also gets as a refusal", async () => {
    server.script.set(1, "no-circle");
    server.script.set(2, "no-circle");
    const result = await upload();

    expect(result).toEqual({
      ok: false,
      retryable: false,
      message: "Permissions must be one of: (any, users, user:joey)",
      uploadedCount: 0,
    });
    expect(server.jwts).toEqual(["jwt-1", "jwt-2"]);
    expect(server.posts).toHaveLength(2);
  });

  it("refreshes once, not in a loop, when the fresh JWT is refused too", async () => {
    server.script.set(2, "expired");
    server.script.set(3, "expired");
    const result = await upload();

    expect(result).toMatchObject({ ok: false, retryable: false, uploadedCount: 1 });
    expect(result).not.toHaveProperty("authExpired");
    expect(server.jwtCalls).toBe(2);
    expect(server.posts).toHaveLength(3);
  });

  /**
   * A later chunk refused after an earlier refresh worked is the session
   * running out again (a very slow upload), not a refusal of a file the server
   * was already accepting. Kept, without a second mint.
   */
  it("refreshes once per attempt, not once per chunk", async () => {
    server.script.set(2, "expired");
    server.script.set(4, "expired");
    const result = await upload();

    expect(result).toMatchObject({ ok: false, retryable: true, authExpired: true, uploadedCount: 2 });
    expect(server.jwtCalls).toBe(2);
  });

  it("can be resumed after signing back in, from the chunk it stopped at", async () => {
    server.script.set(2, "expired");
    server.jwtMintsLeft = 1;
    await upload();
    server.posts = [];
    server.script = new Map();
    server.jwtMintsLeft = Infinity;

    expect(await upload()).toEqual({ ok: true, fileId: "file-1" });
    expect(server.posts).toEqual(["bytes 4-7/10", "bytes 8-9/10"]);
  });
});

/** Scripts `count` consecutive chunk POSTs, from the 1-based `first`, to fail the same way. */
const failFrom = (first: number, count: number, kind: "error" | "drop" | "timeout" | "throttled") => {
  for (let n = first; n < first + count; n += 1) server.script.set(n, kind);
};

describe("when the server or the connection fails", () => {
  /**
   * The point of retrying inside the attempt: a blip on gym wifi costs one
   * chunk and a short wait, not the attempt (and one of the five app opens the
   * old code spent on every failure). The failed chunk is the one resent.
   */
  it.each(["timeout", "throttled", "error", "drop"] as const)(
    "retries a %s on the same chunk and then finishes",
    async (kind) => {
      server.script.set(2, kind);
      const progress: number[] = [];
      const result = await upload({ onProgress: (p) => progress.push(p) });

      expect(result).toEqual({ ok: true, fileId: "file-1" });
      expect(server.posts).toEqual(["bytes 0-3/10", "bytes 4-7/10", "bytes 4-7/10", "bytes 8-9/10"]);
      // One wait before the one retry: random 0.5 of the 1 s ceiling.
      expect(fake.sleeps).toEqual([500]);
      // Progress only ever counts what the server confirmed, so it does not stutter.
      expect(progress).toEqual([0, 33, 67, 100]);
    },
  );

  it("gives up after six tries on one chunk, reporting what the server confirmed", async () => {
    failFrom(2, 6, "error");
    const result = await upload();

    expect(result).toEqual({
      ok: false,
      retryable: true,
      message: "Service unavailable",
      uploadedCount: 1,
    });
    // Chunk 0 once, chunk 1 six times, and nothing after.
    expect(server.posts).toEqual(["bytes 0-3/10", ...Array(6).fill("bytes 4-7/10")]);
    // Five waits, between six tries, doubling: 1 s, 2 s, 4 s, 8 s, 16 s at random 0.5.
    expect(fake.sleeps).toEqual([500, 1000, 2000, 4000, 8000]);
  });

  it("still finishes when the sixth try is the one that works", async () => {
    failFrom(2, 5, "drop");
    const result = await upload();

    expect(result).toEqual({ ok: true, fileId: "file-1" });
    expect(server.posts.filter((range) => range === "bytes 4-7/10")).toHaveLength(6);
  });

  it("gives up on a dropped connection as retryable, so the next app start can resume", async () => {
    failFrom(3, 6, "drop");
    const result = await upload();

    expect(result).toMatchObject({ ok: false, retryable: true, uploadedCount: 2 });
    expect(result).not.toHaveProperty("authExpired");
  });

  it("reports a missing session as worth another go, before sending anything", async () => {
    server.jwtFails = true;
    expect(await upload()).toMatchObject({
      ok: false,
      retryable: true,
      authExpired: true,
    });
    expect(fakeFetch).not.toHaveBeenCalled();
    expect(fake.sleeps).toEqual([]);
  });
});

describe("the backoff", () => {
  /**
   * Full jitter: the wait is uniform between zero and min(30 s, 1 s x 2^n), so
   * a lobby of athletes whose wifi dropped together do not all come back on the
   * same tick. Pure, with the random source passed in.
   */
  it("is zero at the bottom of the range and just under the ceiling at the top", () => {
    const ceilings = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000];
    ceilings.forEach((ceiling, retry) => {
      expect(backoffDelayMs(retry, () => 0)).toBe(0);
      const top = backoffDelayMs(retry, () => 0.999999);
      expect(top).toBeLessThan(ceiling);
      expect(top).toBeGreaterThan(ceiling * 0.99);
    });
  });

  it("scales linearly with the random draw", () => {
    expect(backoffDelayMs(2, () => 0.25)).toBe(1_000);
    expect(backoffDelayMs(2, () => 0.5)).toBe(2_000);
  });

  it("never exceeds 30 s, however many retries", () => {
    for (const retry of [5, 6, 10, 50, 1_000]) {
      expect(backoffDelayMs(retry, () => 0.999999)).toBeLessThanOrEqual(30_000);
    }
  });

  it("stays inside its bounds for any draw", () => {
    for (let i = 0; i < 200; i += 1) {
      const retry = i % 8;
      const delay = backoffDelayMs(retry, () => i / 200);
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThanOrEqual(Math.min(30_000, 1_000 * 2 ** retry));
    }
  });

  it("uses Math.random when no source is given", () => {
    const spy = vi.spyOn(Math, "random").mockReturnValue(0.5);
    expect(backoffDelayMs(0)).toBe(500);
    spy.mockRestore();
  });

  it("is what the upload actually waits: no wait at draw 0, nearly the ceiling at the top draw", async () => {
    fake.random = 0;
    failFrom(2, 6, "error");
    await upload();
    expect(fake.sleeps).toEqual([0, 0, 0, 0, 0]);

    server.script = new Map();
    server.held = new Set();
    server.posts = [];
    fake.sleeps = [];
    fake.random = 0.999;
    failFrom(2, 6, "error");
    await upload();
    expect(fake.sleeps).toHaveLength(5);
    fake.sleeps.forEach((wait, retry) => {
      expect(wait).toBeLessThan(1_000 * 2 ** retry);
      expect(wait).toBeGreaterThan(1_000 * 2 ** retry * 0.99);
    });
  });
});

describe("the per-chunk budget", () => {
  /**
   * Six tries is not the only bound. Each try can sit at the proxy's 60 s read
   * timeout, so six of them is six minutes of wall time with the waits
   * excluded. Time, read from the injected clock, ends the chunk too.
   */
  it("stops a chunk that keeps taking a minute a try once about five minutes are spent", async () => {
    server.postMs = 60_000;
    fake.random = 0;
    failFrom(2, 10, "timeout");
    const result = await upload();

    expect(result).toMatchObject({ ok: false, retryable: true, uploadedCount: 1 });
    // Tries at 0, 60, 120, 180 and 240 s of the chunk; at 300 s it stops.
    expect(server.posts.filter((range) => range === "bytes 4-7/10")).toHaveLength(5);
  });

  it("does not sleep past the budget just to send one more try", async () => {
    server.postMs = 100_000;
    fake.random = 0.999;
    failFrom(2, 10, "error");
    const result = await upload();

    expect(result).toMatchObject({ ok: false, retryable: true, uploadedCount: 1 });
    // The chunk's own clock starts when it does: at 100 s, after chunk 0.
    // Tries at 0, 100 and 200 s into it; the wait after the third would end
    // past 300 s, so the upload gives up there rather than sleeping.
    expect(server.posts.filter((range) => range === "bytes 4-7/10")).toHaveLength(3);
    expect(server.clock.t - 100_000).toBeLessThan(RETRY.chunkBudgetMs + RETRY.backoffCapMs + 100_000);
  });

  it("keeps the whole retry budget, and the token's refresh age, under the 15 minute token life", () => {
    expect(RETRY.chunkBudgetMs).toBeLessThanOrEqual(5 * 60_000);
    // Checked before every try, so a token is at most this old when a POST starts.
    expect(RETRY.tokenMaxAgeMs + 60_000).toBeLessThan(15 * 60_000);
  });
});

describe("resuming", () => {
  /**
   * The reason the module exists: a drop costs the remaining chunks, not the
   * file. A second call, after one that gave up, asks the server where it got to.
   */
  it("starts from what the server already holds", async () => {
    failFrom(3, 6, "drop");
    expect(await upload()).toMatchObject({ ok: false, retryable: true, uploadedCount: 2 });
    server.posts = [];
    server.script = new Map();

    const result = await upload();
    expect(result).toEqual({ ok: true, fileId: "file-1" });
    expect(server.posts).toEqual(["bytes 8-9/10"]);
  });

  it("sends nothing at all when the server already has every chunk", async () => {
    await upload();
    server.posts = [];

    // The final getFile is what says done; nothing is re-sent to find out.
    expect(await upload()).toEqual({ ok: true, fileId: "file-1" });
    expect(server.posts).toEqual([]);
  });

  it("carries on from the chunk after a call that stopped on a lost response", async () => {
    // Chunk 1 landed, its answer did not, and the attempt then ran out of tries
    // for a different reason: the server holds chunks 0 and 1.
    server.script.set(2, "lose-response");
    failFrom(3, 6, "drop");
    expect(await upload()).toMatchObject({ ok: false, retryable: true });
    server.posts = [];
    server.script = new Map();

    expect(await upload()).toEqual({ ok: true, fileId: "file-1" });
    expect(server.posts).toEqual(["bytes 8-9/10"]);
  });
});

describe("re-syncing with the server before each retry", () => {
  /**
   * Re-sending a held chunk is harmless, but asking first avoids a 5 MiB
   * re-upload on a link that has just failed. The lost response is the case
   * that matters: the bytes landed, the answer did not.
   */
  it("skips a chunk the server turns out to hold, and sends the next one", async () => {
    server.script.set(2, "lose-response");
    const result = await upload();

    expect(result).toEqual({ ok: true, fileId: "file-1" });
    expect(server.log).toEqual([
      "getFile", // where did the server get to?
      "post bytes 0-3/10",
      "post bytes 4-7/10", // lands, but the answer is lost
      "getFile", // the retry asks first
      "post bytes 8-9/10", // so chunk 1 is not sent twice; the last reply says complete
    ]);
  });

  it("resends the chunk when the server does not hold it", async () => {
    server.script.set(2, "drop");
    await upload();

    expect(server.log).toEqual([
      "getFile",
      "post bytes 0-3/10",
      "post bytes 4-7/10",
      "getFile",
      "post bytes 4-7/10",
      "post bytes 8-9/10",
    ]);
  });

  it("asks again before every retry, not once", async () => {
    failFrom(2, 3, "error");
    await upload();

    expect(server.log.filter((entry) => entry === "getFile")).toHaveLength(1 + 3);
  });

  /**
   * `uploadedSoFar` answers 0 when it cannot reach the server, which is just
   * what a flaky network produces. That must not read as "the server forgot
   * everything", so a re-sync never moves the count backwards.
   */
  it("does not take a failed lookup as the server having forgotten", async () => {
    server.getFileFailsFrom = 2;
    failFrom(2, 6, "drop");
    const result = await upload();

    expect(result).toMatchObject({ ok: false, retryable: true, uploadedCount: 1 });
    expect(server.posts.filter((range) => range === "bytes 4-7/10")).toHaveLength(6);
  });
});

describe("a phone that goes offline", () => {
  it("waits for the online event instead of burning tries, then resumes", async () => {
    server.script.set(2, "drop-offline");
    const result = await upload();

    expect(result).toEqual({ ok: true, fileId: "file-1" });
    expect(server.posts).toEqual(["bytes 0-3/10", "bytes 4-7/10", "bytes 4-7/10", "bytes 8-9/10"]);
    // Told how long it may wait: the whole of the chunk's budget.
    expect(fake.waits).toEqual([RETRY.chunkBudgetMs]);
    // No backoff on top: the wait for the network is the wait.
    expect(fake.sleeps).toEqual([]);
    // And it re-synced before resuming: the opening lookup, then one retry's.
    expect(server.log.filter((entry) => entry === "getFile")).toHaveLength(2);
  });

  it("does not count a failure that happened while offline as one of the six tries", async () => {
    // Eight separate drops, each one a lost connection: more than six tries.
    for (let n = 2; n <= 9; n += 1) server.script.set(n, "drop-offline");
    const result = await upload();

    expect(result).toEqual({ ok: true, fileId: "file-1" });
    expect(fake.waits).toHaveLength(8);
  });

  it("gives up as retryable, with the clip still pending, if the network never returns", async () => {
    server.script.set(2, "drop-offline");
    fake.cameBack = false;
    const result = await upload();

    expect(result).toEqual({ ok: false, retryable: true, message: "Offline", uploadedCount: 1 });
    expect(server.posts).toHaveLength(2);
  });

  it("waits no longer than what is left of the chunk's budget", async () => {
    server.script.set(2, "drop-offline");
    server.script.set(3, "drop-offline");
    let waited = 0;
    fake.onWait = () => {
      // The first wait is long; the second is told only what remains.
      server.clock.t += waited === 0 ? 240_000 : 0;
      waited += 1;
    };
    const result = await upload();

    expect(result).toEqual({ ok: true, fileId: "file-1" });
    expect(fake.waits).toEqual([RETRY.chunkBudgetMs, RETRY.chunkBudgetMs - 240_000]);
  });

  it("is not stuck offline for ever when a wait is the thing that runs the budget out", async () => {
    server.script.set(2, "drop-offline");
    fake.onWait = () => {
      server.clock.t += RETRY.chunkBudgetMs;
    };
    fake.cameBack = false;
    const result = await upload();

    expect(result).toMatchObject({ ok: false, retryable: true, uploadedCount: 1 });
    expect(fake.waits).toHaveLength(1);
  });
});

describe("stopping", () => {
  /**
   * Turning health information off on Me aborts the signal and expects the
   * upload to come back promptly: a wait that ignored it would hang that.
   */
  it("returns at once if stopped while waiting to retry", async () => {
    const stop = new AbortController();
    server.script.set(2, "error");
    const result = await uploadResumable(blob(), target, {
      deps: { ...deps, sleep: async () => stop.abort() },
      signal: stop.signal,
    });

    expect(result).toEqual({ ok: false, retryable: true, message: "Cancelled", uploadedCount: 1 });
    expect(server.posts).toHaveLength(2);
  });

  it("returns at once if stopped while waiting for the network", async () => {
    const stop = new AbortController();
    server.script.set(2, "drop-offline");
    fake.onWait = () => stop.abort();
    const result = await upload({ signal: stop.signal });

    expect(result).toEqual({ ok: false, retryable: true, message: "Cancelled", uploadedCount: 1 });
    expect(server.posts).toHaveLength(2);
  });
});

describe("the token's age", () => {
  /**
   * Retrying lengthens an attempt, and a token lives 15 minutes. So it is
   * refreshed by age before a try, not discovered dead by a 401 halfway
   * through a chunk. Six minutes a POST makes the third chunk start at 12.
   */
  it("mints a fresh JWT before the first try that starts after ten minutes", async () => {
    server.postMs = 6 * 60_000;
    const result = await upload();

    expect(result).toEqual({ ok: true, fileId: "file-1" });
    expect(server.jwts).toEqual(["jwt-1", "jwt-1", "jwt-2"]);
    expect(server.jwtCalls).toBe(2);
  });

  it("does not use up the one refresh that a 401 gets", async () => {
    server.postMs = 6 * 60_000;
    server.script.set(3, "expired");
    const result = await upload();

    expect(result).toEqual({ ok: true, fileId: "file-1" });
    // jwt-2 by age, jwt-3 after the 401.
    expect(server.jwts).toEqual(["jwt-1", "jwt-1", "jwt-2", "jwt-3"]);
  });

  it("carries on with the old token if the refresh by age cannot mint one", async () => {
    server.postMs = 6 * 60_000;
    server.jwtMintsLeft = 1;
    const result = await upload();

    expect(result).toEqual({ ok: true, fileId: "file-1" });
    expect(server.jwts).toEqual(["jwt-1", "jwt-1", "jwt-1"]);
  });

  it("refreshes in time that a slow upload with a retry never meets an expired token", async () => {
    // Appwrite refuses a JWT past its life; the fake does too, and is stricter
    // than the real 15 minutes (11) so the check bites. 4.9 minutes a POST and
    // one failed try put the third chunk at 14.7 minutes: without a refresh by
    // age it would be sent on a token the fake has already refused.
    server.jwtLifeMs = 11 * 60_000;
    server.postMs = 4.9 * 60_000;
    server.script.set(2, "error");
    const result = await upload();

    expect(result).toEqual({ ok: true, fileId: "file-1" });
    expect(server.jwts).toEqual(["jwt-1", "jwt-1", "jwt-1", "jwt-2"]);
    expect(server.jwtCalls).toBe(2);
  });
});

describe("a 401 is still the end of the road for 'no circle team' (F9)", () => {
  it("never backs off on a 401 that a fresh token resolves", async () => {
    server.script.set(2, "expired");
    expect(await upload()).toEqual({ ok: true, fileId: "file-1" });
    expect(fake.sleeps).toEqual([]);
    expect(fake.waits).toEqual([]);
  });

  it("never backs off on a later 401 either: kept pending, no extra mint", async () => {
    server.script.set(2, "expired");
    server.script.set(4, "expired");
    const result = await upload();

    expect(result).toMatchObject({ ok: false, retryable: true, authExpired: true, uploadedCount: 2 });
    expect(fake.sleeps).toEqual([]);
    expect(server.jwtCalls).toBe(2);
  });

  it("drops the clip on the second 401 without waiting between them", async () => {
    server.script.set(1, "no-circle");
    server.script.set(2, "no-circle");
    const result = await upload();

    expect(result).toEqual({
      ok: false,
      retryable: false,
      message: "Permissions must be one of: (any, users, user:joey)",
      uploadedCount: 0,
    });
    expect(fake.sleeps).toEqual([]);
    expect(server.posts).toHaveLength(2);
  });

  it("still drops it when a transient failure comes between the two 401s", async () => {
    // 401, refresh, then a 503 and a backoff, then the 401 again: the retry
    // loop must not turn that second 401 into "held, signed out".
    server.script.set(1, "no-circle");
    server.script.set(2, "error");
    server.script.set(3, "no-circle");
    const result = await upload();

    expect(result).toMatchObject({ ok: false, retryable: false, uploadedCount: 0 });
    expect(result).not.toHaveProperty("authExpired");
    expect(server.jwts).toEqual(["jwt-1", "jwt-2", "jwt-2"]);
    expect(fake.sleeps).toEqual([500]);
  });

  it("still drops it when a transient failure came first", async () => {
    server.script.set(1, "error");
    server.script.set(2, "no-circle");
    server.script.set(3, "no-circle");
    const result = await upload();

    expect(result).toMatchObject({ ok: false, retryable: false, uploadedCount: 0 });
    expect(result).not.toHaveProperty("authExpired");
    // The retry after the 503, then the refresh, then the verdict.
    expect(server.jwts).toEqual(["jwt-1", "jwt-1", "jwt-2"]);
    expect(fake.sleeps).toEqual([500]);
  });
});

describe("the real clock, sleep and online wait", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const setOnline = (online: boolean) =>
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(online);

  it("sleeps for the time asked", async () => {
    vi.useFakeTimers();
    let woke = false;
    void defaultRetryDeps.sleep(1_000).then(() => (woke = true));
    await vi.advanceTimersByTimeAsync(999);
    expect(woke).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(woke).toBe(true);
  });

  it("stops sleeping the moment it is aborted", async () => {
    vi.useFakeTimers();
    const stop = new AbortController();
    let woke = false;
    void defaultRetryDeps.sleep(30_000, stop.signal).then(() => (woke = true));
    stop.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(woke).toBe(true);
  });

  it("reads navigator.onLine", () => {
    setOnline(false);
    expect(defaultRetryDeps.isOnline()).toBe(false);
    setOnline(true);
    expect(defaultRetryDeps.isOnline()).toBe(true);
  });

  it("returns at once when already online", async () => {
    setOnline(true);
    expect(await defaultRetryDeps.waitForOnline(60_000)).toBe(true);
  });

  it("waits for the browser's online event, then resolves true", async () => {
    vi.useFakeTimers();
    setOnline(false);
    let result: boolean | undefined;
    void defaultRetryDeps.waitForOnline(60_000).then((back) => (result = back));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(result).toBeUndefined();

    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toBe(true);
  });

  it("gives up with false when the time runs out, and stops listening", async () => {
    vi.useFakeTimers();
    setOnline(false);
    const remove = vi.spyOn(window, "removeEventListener");
    let result: boolean | undefined;
    void defaultRetryDeps.waitForOnline(5_000).then((back) => (result = back));
    await vi.advanceTimersByTimeAsync(5_000);

    expect(result).toBe(false);
    expect(remove).toHaveBeenCalledWith("online", expect.any(Function));
  });

  it("gives up with false when aborted", async () => {
    vi.useFakeTimers();
    setOnline(false);
    const stop = new AbortController();
    let result: boolean | undefined;
    void defaultRetryDeps.waitForOnline(60_000, stop.signal).then((back) => (result = back));
    stop.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toBe(false);
  });

  it("is not waiting at all if the budget is already spent", async () => {
    setOnline(false);
    expect(await defaultRetryDeps.waitForOnline(0)).toBe(false);
  });
});

describe("a final response that cannot be read", () => {
  /**
   * Every chunk went out, but the last answer was unreadable. Success is what
   * the server says, not what the loop assumes -- otherwise an incomplete
   * file is recorded on the set and the coach gets a broken player.
   */
  it("is success only when the server confirms it holds every chunk", async () => {
    server.script.set(3, "unreadable");
    expect(await upload()).toEqual({ ok: true, fileId: "file-1" });
  });

  it("is a retryable failure when the server does not", async () => {
    server.script.set(3, "unreadable-unheld");
    expect(await upload()).toEqual({
      ok: false,
      retryable: true,
      message: "Upload did not finish",
      uploadedCount: 2,
    });
  });
});
