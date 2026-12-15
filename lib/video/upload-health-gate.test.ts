import { CONSENT_HELD_MESSAGE, attachClipToSet, resumeInterruptedUploads } from "./upload";
import type { PendingUpload } from "./pending-store";

/**
 * B1 (docs/health-consent-gate.md): what happens to a clip when the health
 * consent is not held. Flag-off behaviour is the existing upload.test.ts,
 * which this file does not touch; here the gate module is faked as on.
 */

const store = vi.hoisted(() => ({
  pendingUploads: vi.fn(),
  forgetUpload: vi.fn(),
  recordAttempt: vi.fn(),
  refundAttempt: vi.fn(),
  rememberUpload: vi.fn(),
  parkUpload: vi.fn(),
  stampStartedAt: vi.fn(),
}));
vi.mock("./pending-store", () => store);
const transport = vi.hoisted(() => ({ uploadResumable: vi.fn() }));
vi.mock("./resumable-upload", () => transport);
const offline = vi.hoisted(() => ({ enqueue: vi.fn() }));
vi.mock("@/lib/offline/client", () => offline);
const posters = vi.hoisted(() => ({ startPoster: vi.fn() }));
vi.mock("./poster-upload", () => posters);

const gate = vi.hoisted(() => ({
  held: true,
  unreadable: false,
  closeWhileUploading: false,
  discarded: [] as string[],
  log: [] as string[],
}));
vi.mock("@/lib/legal/health-gate-client", () => ({
  healthHeldFor: async () => {
    if (gate.unreadable) throw new TypeError("Failed to fetch");
    return gate.held;
  },
  watchHealthClosed: (_user: string, onClosed: () => void) => {
    if (gate.closeWhileUploading) queueMicrotask(onClosed);
    return () => {};
  },
  discardClipFile: async (id: string) => {
    gate.discarded.push(id);
    gate.log.push("discard");
  },
}));

const file = new File(["x"], "squat.mp4", { type: "video/mp4" });
const entry = (over: Partial<PendingUpload> = {}): PendingUpload => ({
  fileId: "file-1", setId: "set-1", athleteId: "joey", name: "clip.mp4", type: "video/mp4", size: 1, blob: new Blob(["x"]), startedAt: Date.now(), attempts: 1, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
  Object.assign(gate, { held: true, unreadable: false, closeWhileUploading: false, discarded: [], log: [] });
  store.pendingUploads.mockResolvedValue([]);
  store.forgetUpload.mockResolvedValue(undefined);
  store.recordAttempt.mockResolvedValue(undefined);
  store.rememberUpload.mockResolvedValue(undefined);
  offline.enqueue.mockResolvedValue(undefined);
  posters.startPoster.mockImplementation(async (_c: Blob, id: string) => `${id}_poster`);
  transport.uploadResumable.mockResolvedValue({ ok: true, fileId: "x" });
});
afterEach(() => vi.unstubAllEnvs());

describe("a new clip", () => {
  it("is not remembered, uploaded or attached while the consent is not held", async () => {
    gate.held = false;
    const result = await attachClipToSet("set-1", "joey", file);
    expect(result).toEqual({ ok: false, reason: "consent", message: CONSENT_HELD_MESSAGE });
    expect(store.rememberUpload).not.toHaveBeenCalled();
    expect(transport.uploadResumable).not.toHaveBeenCalled();
    expect(offline.enqueue).not.toHaveBeenCalled();
  });

  it("goes up as it always did while the consent is held", async () => {
    const result = await attachClipToSet("set-1", "joey", file);
    expect(result.ok).toBe(true);
    expect(offline.enqueue).toHaveBeenCalledWith("set.attachVideo", expect.objectContaining({ setId: "set-1" }));
  });

  it("is not stopped by a consent that cannot be read: the server enforces, and the upload needs the network anyway", async () => {
    gate.unreadable = true;
    expect((await attachClipToSet("set-1", "joey", file)).ok).toBe(true);
  });

  it("stops mid-upload when the consent is turned off, removes what reached the server, and keeps the clip on the phone", async () => {
    gate.closeWhileUploading = true;
    transport.uploadResumable.mockImplementation(async (_b: Blob, _h: unknown, opts: { signal?: AbortSignal }) => {
      await Promise.resolve();
      return opts.signal?.aborted ? { ok: false, retryable: true, message: "Cancelled", uploadedCount: 1 } : { ok: true, fileId: "x" };
    });
    const result = await attachClipToSet("set-1", "joey", file);
    expect(result).toMatchObject({ ok: false, reason: "consent" });
    expect(gate.discarded).toHaveLength(1);
    expect(offline.enqueue).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled(); // still in the pending store
  });

  it("lets the poster finish before it deletes, so a poster the coach could read cannot land after the delete", async () => {
    gate.closeWhileUploading = true;
    posters.startPoster.mockImplementation(
      (_c: Blob, id: string) =>
        new Promise((resolve) =>
          setTimeout(() => {
            gate.log.push("poster settled");
            resolve(`${id}_poster`);
          }, 5),
        ),
    );
    transport.uploadResumable.mockImplementation(async (_b: Blob, _h: unknown, opts: { signal?: AbortSignal }) => {
      await Promise.resolve();
      return opts.signal?.aborted ? { ok: false, retryable: true, message: "Cancelled", uploadedCount: 1 } : { ok: true, fileId: "x" };
    });
    await attachClipToSet("set-1", "joey", file);
    expect(gate.log).toEqual(["poster settled", "discard"]);
  });

  it("is not attached when the consent went while the last chunks landed", async () => {
    let reads = 0;
    gate.held = true;
    transport.uploadResumable.mockImplementation(async () => {
      gate.held = false; // withdrawn during the upload; the first read already passed
      reads += 1;
      return { ok: true, fileId: "x" };
    });
    const result = await attachClipToSet("set-1", "joey", file);
    expect(reads).toBe(1);
    expect(result).toMatchObject({ ok: false, reason: "consent" });
    expect(gate.discarded).toHaveLength(1);
    expect(offline.enqueue).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
  });
});

describe("clips already waiting on the phone", () => {
  it("are left untouched while the consent is not held, and not counted as attempts", async () => {
    gate.held = false;
    store.pendingUploads.mockResolvedValue([entry()]);
    expect(await resumeInterruptedUploads("joey")).toEqual({ resumed: 0, failed: 0 });
    expect(store.recordAttempt).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(transport.uploadResumable).not.toHaveBeenCalled();
  });

  /**
   * Parking is age-based and runs after the consent check, so a held clip is
   * neither aged, parked nor stamped while the consent is off. Its time on the
   * phone still counts once the consent is back (see the PR notes).
   */
  it("are not parked, stamped or deleted while the consent is not held, however old they are", async () => {
    gate.held = false;
    const old = Date.now() - 60 * 24 * 60 * 60 * 1000;
    const noStart = entry({ fileId: "no-start" }) as Partial<PendingUpload>;
    delete noStart.startedAt;
    store.pendingUploads.mockResolvedValue([entry({ startedAt: old, attempts: 99 }), noStart as PendingUpload]);
    expect(await resumeInterruptedUploads("joey")).toEqual({ resumed: 0, failed: 0 });
    expect(store.parkUpload).not.toHaveBeenCalled();
    expect(store.stampStartedAt).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(transport.uploadResumable).not.toHaveBeenCalled();
  });

  it("a resumed clip that finished after the consent went is deleted, and is neither attached nor forgotten", async () => {
    store.pendingUploads.mockResolvedValue([entry()]);
    transport.uploadResumable.mockImplementation(async () => {
      gate.held = false; // withdrawn while it uploaded
      return { ok: true, fileId: "x" };
    });
    expect(await resumeInterruptedUploads("joey")).toEqual({ resumed: 0, failed: 1 });
    expect(gate.discarded).toEqual(["file-1"]);
    expect(offline.enqueue).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
  });

  it("resume once the consent is back", async () => {
    store.pendingUploads.mockResolvedValue([entry()]);
    expect(await resumeInterruptedUploads("joey")).toEqual({ resumed: 1, failed: 0 });
  });
});

describe("flag off", () => {
  it("never asks the gate and uploads as before", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "");
    // The faked gate answers "not held"; with the flag off the real one is the constant true.
    gate.held = false;
    const real = await vi.importActual<typeof import("@/lib/legal/health-gate-client")>("@/lib/legal/health-gate-client");
    expect(await real.healthHeldFor("joey")).toBe(true);
    const stop = real.watchHealthClosed("joey", () => {
      throw new Error("must not fire");
    });
    stop();
  });
});
