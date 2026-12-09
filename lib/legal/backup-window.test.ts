import { describe, expect, it } from "vitest";
import { BACKUPS_GONE_SENTENCE, BACKUP_WINDOW_LONG, BACKUP_WINDOW_SHORT } from "./backup-window";

describe("the backup window (round 3, item 8)", () => {
  it("is the honest placeholder, within about six weeks, and neither 30 nor 14 days", () => {
    expect(BACKUP_WINDOW_SHORT).toBe("within about six weeks");
    for (const text of [BACKUP_WINDOW_SHORT, BACKUP_WINDOW_LONG, BACKUPS_GONE_SENTENCE]) {
      expect(text).not.toMatch(/30 days|14 days|thirty|fourteen/i);
    }
  });
  it("builds the long sentence and the switch sentence from the short phrase, so one edit moves all", () => {
    expect(BACKUP_WINDOW_LONG).toContain(BACKUP_WINDOW_SHORT);
    expect(BACKUPS_GONE_SENTENCE.endsWith(BACKUP_WINDOW_SHORT)).toBe(true);
    expect(BACKUP_WINDOW_LONG).toMatch(/backups of your account/);
  });
});
