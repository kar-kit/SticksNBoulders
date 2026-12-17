import { PARKED_CAPTION, andMore, clipRowText, noticeBody, noticeClipName, parkedClipText, shortDate } from "./parked-copy";

// 09:00 UTC on a fixed day is the same calendar day in London, Los Angeles
// (01:00) and Auckland (22:00), the zones CI runs, so these dates hold in all.
const DEC_12 = Date.UTC(2026, 11, 12, 9, 0, 0);
const DEC_29 = Date.UTC(2026, 11, 29, 9, 0, 0);

describe("parked-clip wording", () => {
  it("says the caption Mr. Mackey set, the same for the card and the popup", () => {
    expect(PARKED_CAPTION).toBe(
      "If a clip still won't send after many more tries, we'll remove it from this phone and tell you. Your coach won't get it.",
    );
  });

  it("never says the clip is deleted from our servers", () => {
    for (const text of [PARKED_CAPTION, noticeBody({ exerciseName: "Back squat", setNumber: 3, at: DEC_12 }, DEC_29)]) {
      expect(text).not.toMatch(/server|deleted|gone/i);
    }
  });

  it("prints a short day", () => {
    expect(shortDate(DEC_12)).toBe("12 Dec");
    expect(shortDate(null)).toBe("");
    expect(shortDate(Number.NaN)).toBe("");
  });

  it("names the card's status with the day the upload started", () => {
    expect(parkedClipText(DEC_12)).toBe("This clip didn't send. Waiting since 12 Dec.");
    expect(parkedClipText(null)).toBe("This clip didn't send.");
  });

  it("names a row with what is known, and never leaves a blank", () => {
    expect(clipRowText({ exerciseName: "Back squat", setNumber: 3, at: DEC_12 })).toBe("Back squat, set 3, 12 Dec");
    expect(clipRowText({ at: DEC_12 })).toBe("A clip, 12 Dec");
    expect(clipRowText({})).toBe("A clip");
    expect(clipRowText({ exerciseName: " ", setNumber: 0, at: DEC_12 })).toBe("A clip, 12 Dec");
  });

  it("counts the rows left out", () => {
    expect(andMore(2)).toBe("and 2 more");
  });

  it("writes the one-clip notice: our action, the reason, the date, and what the coach got", () => {
    expect(noticeBody({ exerciseName: "Back squat", setNumber: 3, at: DEC_12 }, DEC_29)).toBe(
      "We couldn't send your clip for Back squat, set 3 (12 Dec) after many tries, so we removed it from your phone on 29 Dec. Your coach didn't get it.",
    );
    expect(noticeClipName({ at: DEC_12 })).toBe("a set (12 Dec)");
  });
});
