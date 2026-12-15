import { PARK_AFTER_DAYS, PARK_AFTER_MS, ageAnchor, isParked, shouldPark } from "./park";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);

describe("the park limit", () => {
  it("is 14 days, from one named constant", () => {
    expect(PARK_AFTER_DAYS).toBe(14);
    expect(PARK_AFTER_MS).toBe(14 * DAY);
  });
});

describe("shouldPark", () => {
  it("keeps a clip younger than the limit retrying", () => {
    expect(shouldPark({ startedAt: NOW - 13 * DAY }, NOW)).toBe(false);
    expect(shouldPark({ startedAt: NOW }, NOW)).toBe(false);
  });

  it("parks a clip at or over the limit", () => {
    expect(shouldPark({ startedAt: NOW - PARK_AFTER_MS }, NOW)).toBe(true);
    expect(shouldPark({ startedAt: NOW - 30 * DAY }, NOW)).toBe(true);
  });

  it("does not park a clip that is already parked", () => {
    expect(shouldPark({ startedAt: NOW - 30 * DAY, parkedAt: NOW - DAY }, NOW)).toBe(false);
  });

  it("counts age from the last retry-now, so an old clip the athlete just retried is not parked again", () => {
    const entry = { startedAt: NOW - 30 * DAY, unparkedAt: NOW - DAY };
    expect(shouldPark(entry, NOW)).toBe(false);
    expect(shouldPark(entry, NOW + PARK_AFTER_MS)).toBe(true);
  });

  it("counts age from the last time the clip was held for consent", () => {
    const entry = { startedAt: NOW - 30 * DAY, heldAt: NOW };
    expect(shouldPark(entry, NOW)).toBe(false);
    expect(shouldPark(entry, NOW + PARK_AFTER_MS)).toBe(true);
  });

  /**
   * Entries written by an older build, or damaged, may have no usable start.
   * The safe default is to never park on missing data: the caller starts the
   * clock instead.
   */
  it("never parks an entry with no usable start time", () => {
    expect(shouldPark({}, NOW)).toBe(false);
    expect(shouldPark({ startedAt: undefined }, NOW)).toBe(false);
    expect(shouldPark({ startedAt: Number.NaN }, NOW)).toBe(false);
    expect(shouldPark({ startedAt: "yesterday" as unknown as number }, NOW)).toBe(false);
    expect(shouldPark({ startedAt: null as unknown as number }, NOW)).toBe(false);
  });

  it("does not park a clip whose start time is in the future", () => {
    expect(shouldPark({ startedAt: NOW + 5 * DAY }, NOW)).toBe(false);
  });

  it("takes the limit as a parameter", () => {
    expect(shouldPark({ startedAt: NOW - 2 * DAY }, NOW, DAY)).toBe(true);
    expect(shouldPark({ startedAt: NOW - 2 * DAY }, NOW, 3 * DAY)).toBe(false);
  });
});

describe("isParked", () => {
  it("reads the parked field", () => {
    expect(isParked({ startedAt: NOW })).toBe(false);
    expect(isParked({ startedAt: NOW, parkedAt: NOW })).toBe(true);
  });
});

describe("ageAnchor", () => {
  it("is the later of the start and the last retry-now, or null when neither is usable", () => {
    expect(ageAnchor({ startedAt: 10 })).toBe(10);
    expect(ageAnchor({ startedAt: 10, unparkedAt: 50 })).toBe(50);
    expect(ageAnchor({ unparkedAt: 50 })).toBe(50);
    expect(ageAnchor({ startedAt: 10, heldAt: 70 })).toBe(70);
    expect(ageAnchor({})).toBeNull();
    expect(ageAnchor({ startedAt: Number.NaN })).toBeNull();
  });
});
