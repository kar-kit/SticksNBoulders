import { describe, expect, it } from "vitest";
import {
  SLOW_AFTER_MS,
  clipCountLabel,
  heldText,
  clipStatus,
  summariseClipStatuses,
  type ClipStatusInput,
} from "./clip-status";
import { HEALTH_GATE_COPY, HEALTH_VIDEO_OFF_LINE } from "@/lib/legal/health-gate-copy";

const NOW = 1_800_000_000_000;
const entry = { startedAt: NOW - 60_000, attempts: 1 };

const base: ClipStatusInput = { now: NOW, consent: "open" };

// The consent branches are behind the flag (docs/consent.md).
vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");

describe("clipStatus: nothing waiting", () => {
  const cases: Array<[string, ClipStatusInput, string, string]> = [
    ["no clip yet", { ...base }, "idle", "Add video"],
    ["a clip already on the set", { ...base, hasVideo: true }, "idle", "Replace video"],
  ];
  it.each(cases)("%s", (_name, input, kind, label) => {
    const status = clipStatus(input);
    expect(status.kind).toBe(kind);
    expect(status.label).toBe(label);
    expect(status.text).toBe(label);
  });

  it.each(["withdrawn", "never", "outdated"] as const)("video is off (%s): one line, not the paragraph", (reason) => {
    const status = clipStatus({ ...base, consent: reason });
    expect(status.kind).toBe("consent-off");
    expect(status.label).toBe(HEALTH_GATE_COPY.videoOff);
    expect(status.text).toBe(HEALTH_VIDEO_OFF_LINE[reason]);
    expect(status.text.length).toBeLessThan(HEALTH_GATE_COPY.video[reason].length / 2);
  });

  it("names health information as the thing to turn on, because the button for it is not built yet", () => {
    expect(clipStatus({ ...base, consent: "outdated" }).text).toBe(
      "Video is off because health information is off. The wording changed since you agreed. Turn health information back on in Me, under Privacy.",
    );
  });
});

describe("clipStatus: the consent flow flag", () => {
  afterEach(() => vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on"));

  it("with the flag off, video is never off and nothing is held", () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "");
    expect(clipStatus({ ...base, consent: "withdrawn" }).kind).toBe("idle");
    expect(clipStatus({ ...base, consent: "outdated", entry }).kind).toBe("waiting");
  });
});

describe("clipStatus: a live upload", () => {
  it("sending: the percent, and what to do", () => {
    const status = clipStatus({ ...base, progress: { percent: 37, movedAt: NOW - 1_000 } });
    expect(status).toMatchObject({
      kind: "sending",
      label: "Sending 37%",
      text: "Sending 37%",
      hint: "Keep SNB open.",
      percent: 37,
    });
  });

  it("rounds and clamps a percent that is not a clean 0 to 100", () => {
    expect(clipStatus({ ...base, progress: { percent: 36.6, movedAt: NOW } }).label).toBe("Sending 37%");
    expect(clipStatus({ ...base, progress: { percent: 140, movedAt: NOW } }).label).toBe("Sending 100%");
    expect(clipStatus({ ...base, progress: { percent: -5, movedAt: NOW } }).label).toBe("Sending 0%");
  });

  // The edge is "after 20 s without movement": 20 s exactly counts.
  const slowCases: Array<[string, number, string]> = [
    ["1 ms short of 20 s", SLOW_AFTER_MS - 1, "sending"],
    ["exactly 20 s", SLOW_AFTER_MS, "slow"],
    ["a minute", 60_000, "slow"],
  ];
  it.each(slowCases)("still for %s reads %s", (_name, still, kind) => {
    const status = clipStatus({ ...base, progress: { percent: 37, movedAt: NOW - still } });
    expect(status.kind).toBe(kind);
  });

  it("slow: says so, keeps the percent on the button, and never moves back", () => {
    const status = clipStatus({ ...base, progress: { percent: 37, movedAt: NOW - SLOW_AFTER_MS } });
    expect(status.text).toBe("Slow signal. Still sending, 37%.");
    expect(status.label).toBe("Sending 37%");
    expect(status.percent).toBe(37);
  });

  it("a movedAt in the future (clock skew) is not slow", () => {
    expect(clipStatus({ ...base, progress: { percent: 10, movedAt: NOW + 5_000 } }).kind).toBe("sending");
  });

  it("is sending even when a pending entry exists too: the live number wins", () => {
    expect(clipStatus({ ...base, entry, progress: { percent: 5, movedAt: NOW } }).kind).toBe("sending");
  });
});

describe("clipStatus: a clip in the pending store with nothing running here", () => {
  it("is not sent yet, and claims no activity", () => {
    const status = clipStatus({ ...base, entry });
    expect(status.kind).toBe("waiting");
    expect(status.label).toBe("Not sent yet");
    expect(status.text).toBe("Not sent yet. Open SNB with signal to finish.");
    expect(status.text).not.toMatch(/sending|uploading/i);
  });

  it("reads the same however old it is: age is not used yet", () => {
    const old = clipStatus({ ...base, entry: { startedAt: NOW - 20 * 86_400_000, attempts: 4 } });
    expect(old.kind).toBe("waiting");
  });
});

describe("clipStatus: video is off while a clip waits", () => {
  it.each(["withdrawn", "never", "outdated"] as const)("%s: held, never 'uploading'", (consent) => {
    const status = clipStatus({ ...base, consent, entry });
    expect(status.kind).toBe("held");
    expect(status.text).toBe("1 clip waiting. It sends when you turn health information back on in Me.");
    expect(status.label).toBe(HEALTH_GATE_COPY.videoOff);
  });

  it("a live upload stopped by the switch is held too", () => {
    const status = clipStatus({ ...base, consent: "withdrawn", progress: { percent: 80, movedAt: NOW } });
    expect(status.kind).toBe("held");
  });
});

describe("clipStatus: inputs for states that come with later work", () => {
  it("accepts them, and today they change nothing", () => {
    const plain = clipStatus({ ...base, entry, progress: { percent: 50, movedAt: NOW } });
    const rich = clipStatus({
      ...base,
      entry: { ...entry, parkedAt: NOW - 1 },
      progress: { percent: 50, movedAt: NOW },
      online: false,
    });
    expect(rich).toEqual(plain);
  });
});

describe("clipStatus: copy rules", () => {
  const all = [
    clipStatus({ ...base }),
    clipStatus({ ...base, hasVideo: true }),
    clipStatus({ ...base, consent: "withdrawn" }),
    clipStatus({ ...base, consent: "never" }),
    clipStatus({ ...base, consent: "outdated" }),
    clipStatus({ ...base, progress: { percent: 37, movedAt: NOW } }),
    clipStatus({ ...base, progress: { percent: 37, movedAt: NOW - SLOW_AFTER_MS } }),
    clipStatus({ ...base, entry }),
    clipStatus({ ...base, consent: "outdated", entry }),
  ];
  it("has no dash used as punctuation, and none of the banned words", () => {
    for (const status of all) {
      for (const text of [status.label, status.text, status.hint ?? ""]) {
        expect(text).not.toMatch(new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]| - |--`));
        expect(text).not.toMatch(/chunk|attempt|retry/i);
      }
    }
  });
});

describe("summaries for the Clips tab", () => {
  const sending = (percent: number, movedAt = NOW) => clipStatus({ ...base, progress: { percent, movedAt } });
  it("nothing waiting is no line", () => {
    expect(summariseClipStatuses([])).toBeNull();
  });
  it("one clip says its own status", () => {
    expect(summariseClipStatuses([sending(37)])).toEqual({ count: 1, prefix: "1 clip:", kind: "sending", text: "Sending 37%" });
  });
  it("several clips do not borrow one clip's percent", () => {
    expect(summariseClipStatuses([sending(37), sending(90)])).toEqual({
      count: 2,
      prefix: "2 clips:",
      kind: "sending",
      text: "Sending",
    });
    expect(summariseClipStatuses([sending(37, NOW - SLOW_AFTER_MS), sending(90)])).toEqual({
      count: 2,
      prefix: "2 clips:",
      kind: "slow",
      text: "Slow signal. Still sending.",
    });
  });
  it("a clip that is not running is the one worth saying, over one that is", () => {
    const waiting = clipStatus({ ...base, entry });
    expect(summariseClipStatuses([sending(10), waiting])?.kind).toBe("waiting");
  });
  it("held beats everything, and its text carries the count: no prefix", () => {
    const held = clipStatus({ ...base, consent: "outdated", entry });
    expect(summariseClipStatuses([held])).toEqual({
      count: 1,
      prefix: null,
      kind: "held",
      text: "1 clip waiting. It sends when you turn health information back on in Me.",
    });
    expect(summariseClipStatuses([held, held, held])).toEqual({
      count: 3,
      prefix: null,
      kind: "held",
      text: "3 clips waiting. They send when you turn health information back on in Me.",
    });
  });
  it("held wording is exactly Joey's, singular and plural", () => {
    expect(heldText(1)).toBe("1 clip waiting. It sends when you turn health information back on in Me.");
    expect(heldText(2)).toBe("2 clips waiting. They send when you turn health information back on in Me.");
  });
  it("counts in plain words", () => {
    expect(clipCountLabel(1)).toBe("1 clip");
    expect(clipCountLabel(3)).toBe("3 clips");
  });
});

describe("clipStatus: a parked clip", () => {
  // 09:00 UTC is the same calendar day in every zone CI runs.
  const started = Date.UTC(2026, 11, 1, 9, 0, 0);
  const parked = { startedAt: started, attempts: 3, parkedAt: started + 14 * 86_400_000 };

  it("says it did not send, with the day it started waiting, and does not promise a retry", () => {
    const status = clipStatus({ ...base, entry: parked });
    expect(status).toMatchObject({ kind: "parked", text: "This clip didn't send. Waiting since 1 Dec." });
    // "Open SNB with signal to finish" is not true of a clip the app has stopped retrying.
    expect(status.text).not.toMatch(/open snb/i);
  });

  it("is still a waiting clip, not a parked one, until parkedAt is set", () => {
    expect(clipStatus({ ...base, entry: { startedAt: started, attempts: 3 } }).kind).toBe("waiting");
  });

  it("is held, not parked, while video is off: nothing can send it", () => {
    expect(clipStatus({ ...base, consent: "withdrawn", entry: parked }).kind).toBe("held");
  });

  it("is the clip worth saying over one that is waiting or moving", () => {
    const park = clipStatus({ ...base, entry: parked });
    const waiting = clipStatus({ ...base, entry });
    const moving = clipStatus({ ...base, progress: { percent: 10, movedAt: NOW } });
    expect(summariseClipStatuses([moving, waiting, park])?.kind).toBe("parked");
  });
});
