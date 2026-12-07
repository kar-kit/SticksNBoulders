import { describe, expect, it } from "vitest";
import { HEALTH_COPY, PRIVACY_COPY } from "@/components/consent/copy";
import { HEALTH_DELETE_COPY, HEALTH_GATE_COPY, HEALTH_SWITCH_COPY } from "./health-gate-copy";

/**
 * Mr. Mackey, 3 Dec 2026: the switch copy must not say more than the product
 * does. Withdrawal holds the data for 90 days, it stays in backups and in the
 * export, the coach may keep what they saw, and the sick-day note and clip
 * comments are not part of the switch.
 */
const all = (value: unknown): string[] =>
  typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(all) : [];

describe("health switch copy", () => {
  it("does not say the coach can no longer see it, which leaves out backups, the export and what they already kept", () => {
    expect(HEALTH_SWITCH_COPY.doneOff).not.toMatch(/no longer see/i);
    expect(HEALTH_SWITCH_COPY.doneOff).toMatch(/in the app/);
    expect(HEALTH_SWITCH_COPY.doneOff).toMatch(/90 days/);
    expect(HEALTH_SWITCH_COPY.doneOff).toMatch(/data export/);
    expect(HEALTH_SWITCH_COPY.doneOff).toMatch(/backups/);
    expect(HEALTH_SWITCH_COPY.doneOff).toMatch(/won't see them there either/);
    expect(HEALTH_SWITCH_COPY.doneOff).toMatch(/may still have what they saw before/);
  });

  it("says what is held and for how long before the switch is used", () => {
    expect(HEALTH_SWITCH_COPY.offEffect).toMatch(/held for 90 days, then deleted/);
    expect(HEALTH_COPY.optional).toMatch(/hold them for 90 days, then delete them/);
  });

  it("says plainly that sick-day notes and clip comments are not part of the switch", () => {
    expect(PRIVACY_COPY.healthHint).toMatch(/Sick-day notes and comments on clips are not part of this switch/);
    expect(PRIVACY_COPY.healthHint).toMatch(/still sees them/);
  });

  it("has every string of the delete-what's-held action, saying it is permanent", () => {
    expect(Object.keys(HEALTH_DELETE_COPY).sort()).toEqual(
      ["button", "cancel", "confirm", "confirmBody", "confirmTitle", "done", "failed", "nothing"],
    );
    for (const text of Object.values(HEALTH_DELETE_COPY)) expect(text.trim()).not.toBe("");
    expect(HEALTH_DELETE_COPY.confirmBody).toMatch(/permanently/);
    expect(HEALTH_DELETE_COPY.confirmBody).toMatch(/can't be undone/);
  });

  it("claims no encryption or offsite backup and uses no dash as punctuation", () => {
    const text = [HEALTH_SWITCH_COPY, HEALTH_GATE_COPY.bodyweight, HEALTH_DELETE_COPY, PRIVACY_COPY, HEALTH_COPY].flatMap(all).join("\n");
    expect(text).not.toMatch(/encrypt|offsite|off-site|second machine/i);
    expect(text).not.toMatch(/[–—]/);
  });
});
