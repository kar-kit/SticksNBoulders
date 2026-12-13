import { rpeToLog } from "./plan";

/** What a tick logs for the RPE: the athlete's pick, else the plan's number, else nothing. */
const row = (over: Record<string, unknown> = {}) => ({ rpe: null, isWarmup: false, ...over }) as Parameters<typeof rpeToLog>[0];

describe("rpeToLog", () => {
  it("is the prescribed RPE when the athlete did not touch the cell", () => {
    expect(rpeToLog(row({ targetRpe: 6 }))).toBe(6);
    expect(rpeToLog(row({ targetRpe: 9.5 }))).toBe(9.5);
  });

  it("is the athlete's own pick when there is one, whatever the plan said", () => {
    expect(rpeToLog(row({ rpe: 7, targetRpe: 6 }))).toBe(7);
    expect(rpeToLog(row({ rpe: 6, rpeAnswered: true, targetRpe: 6 }))).toBe(6);
  });

  it("is null for 'Not sure', which is an answer", () => {
    expect(rpeToLog(row({ rpeAnswered: true, targetRpe: 8 }))).toBeNull();
  });

  it("is null for a row with no prescribed RPE", () => {
    expect(rpeToLog(row())).toBeNull();
  });

  it("is null for a warm-up and for a failed set, even with a target on the row", () => {
    expect(rpeToLog(row({ isWarmup: true, targetRpe: 8 }))).toBeNull();
    expect(rpeToLog(row({ failed: true, targetRpe: 8 }))).toBeNull();
  });
});
