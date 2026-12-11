import { describe, expect, it } from "vitest";
import { HEALTH_COPY, PRIVACY_COPY } from "@/components/consent/copy";
import { HEALTH_CONSENT_VERSION, PRIVACY_VERSION, TERMS_VERSION } from "./versions";
import { BACKUPS_GONE_SENTENCE, BACKUP_WINDOW_SHORT } from "./backup-window";
import { HEALTH_DELETE_COPY, HEALTH_GATE_COPY, HEALTH_SWITCH_COPY } from "./health-gate-copy";

/**
 * Mr. Mackey, 3 Dec 2026: the switch copy must not say more than the product
 * does. Withdrawal holds the data for 90 days, it stays in backups and in the
 * export, and the coach may keep what they saw. Joey, 8 Dec 2026: sick-day
 * notes and the athlete's replies are part of the switch; the call-in and the
 * coach's own comments are not; only a withdrawal starts the 90 days.
 */
const all = (value: unknown): string[] =>
  typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(all) : [];

describe("health switch copy", () => {
  it("does not say the coach can no longer see it, which leaves out backups, the export and what they already kept", () => {
    expect(HEALTH_SWITCH_COPY.doneOff).not.toMatch(/no longer see/i);
    expect(HEALTH_SWITCH_COPY.doneOff).toMatch(/in the app/);
    expect(HEALTH_SWITCH_COPY.doneOff).toMatch(/90 days/);
    expect(HEALTH_SWITCH_COPY.doneOff).toMatch(/data export/);
    expect(HEALTH_SWITCH_COPY.doneOff).toMatch(/Backups of your account/);
    // Built from the one backup-window constant, never a hard-coded figure (round 3, item 8).
    expect(HEALTH_SWITCH_COPY.doneOff).toContain(`${BACKUPS_GONE_SENTENCE} of deletion.`);
    expect(HEALTH_SWITCH_COPY.doneOff).not.toMatch(/30 days|14 days/);
    // Round-4 N3: what the athlete is told they can still see is what the product does
    // (the privacy page, docs/health-consent-gate.md and the bodyweight screen agree).
    expect(HEALTH_SWITCH_COPY.doneOff).not.toMatch(/won't see them there either/);
    expect(HEALTH_SWITCH_COPY.doneOff).toMatch(/You can still see your own weigh-ins and replies/);
    expect(HEALTH_SWITCH_COPY.doneOff).toMatch(/Held notes and clips are no longer shown on your sets, sessions and not-training days/);
    expect(HEALTH_SWITCH_COPY.doneOff).toMatch(/may still have what they saw before/);
  });

  it("takes the backup window from the one constant in every string that mentions it, and hard-codes no figure", () => {
    expect(BACKUP_WINDOW_SHORT).not.toMatch(/30|14/);
    expect(HEALTH_DELETE_COPY.confirmBody).toContain(`${BACKUPS_GONE_SENTENCE}.`);
    expect(HEALTH_DELETE_COPY.done).toContain(`${BACKUPS_GONE_SENTENCE}.`);
    // Only the sentences about backups or snapshots: the never-agreed plan's 30-day warning email
    // (round 5, Joey 2026-12-09) is a different 30 days and must not trip this.
    for (const text of [...all(HEALTH_SWITCH_COPY), ...all(HEALTH_DELETE_COPY), ...all(HEALTH_GATE_COPY)]) {
      const backupSentences = text.split(/(?<=[.!?])\s+/).filter((x) => /backup|snapshot/i.test(x));
      expect(backupSentences.join(" ")).not.toMatch(/30 days|thirty days|14 days|fourteen days/i);
    }
  });

  it("says what is held and for how long before the switch is used", () => {
    expect(HEALTH_SWITCH_COPY.offEffect).toMatch(/for 90 days, then deleted/);
    expect(HEALTH_COPY.optional).toMatch(/hold them for 90 days, then delete them/);
  });

  it("says plainly that notes on not-training days and the athlete's replies are part of the switch, and the days marked as not training and a coach's comments are not", () => {
    expect(PRIVACY_COPY.healthHint).toMatch(/notes on sets, sessions and days you mark as not training, your replies on clips/);
    expect(PRIVACY_COPY.healthHint).toMatch(/marked days as not training, and your coach's own comments, are not part of this switch/);
  });

  it("says on the consent screen and on Me that clip and reply notifications reach the coach by email, and that a sent email cannot be taken back (Mackey F1, Art. 9(2)(a) scope)", () => {
    const sentence = /Notifications about your clips and replies reach your coach by email through our email provider, and an email already sent cannot be taken back\./;
    expect(HEALTH_COPY.body).toMatch(sentence);
    expect(PRIVACY_COPY.healthHint).toMatch(sentence);
    expect(HEALTH_COPY.agree).toMatch(/including by email/);
    // The sentence does not claim more than the privacy page: bodyweight and notes are never in an email.
    expect(HEALTH_COPY.body).not.toMatch(/bodyweight[^.]*email|notes[^.]*email/i);
    // The old wording is not the one on record: the version moved the day the sentence was added.
    expect(HEALTH_CONSENT_VERSION).toBe("2026-12-12");
    expect(PRIVACY_VERSION).toBe("2026-12-12");
    expect(TERMS_VERSION).toBe("2026-12-09");
  });

  it("says nothing is auto-deleted for someone who never agreed or is outdated, and 90 days only after a withdrawal", () => {
    expect(HEALTH_SWITCH_COPY.offEffectNever).not.toMatch(/90 days/);
    for (const key of ["bodyweight", "notes", "video", "sickNote", "replies"] as const) {
      expect(HEALTH_GATE_COPY[key].never).not.toMatch(/90 days/);
      expect(HEALTH_GATE_COPY[key].outdated).not.toMatch(/90 days/);
      expect(HEALTH_GATE_COPY[key].withdrawn).toMatch(/deleted 90 days after you turned this off/);
    }
    expect(HEALTH_COPY.optional).toMatch(/nothing of yours is deleted yet/);
    // Round 5 (Joey, 2026-12-09): the never-agreed plan is stated, as a plan, wherever "nothing is deleted" is said.
    const plan = /If you never agree, or do not agree to a new version, we plan to delete what is hidden 12 months after we first hid it, and we will email you 30 days before/;
    expect(HEALTH_COPY.optional).toMatch(plan);
    expect(HEALTH_SWITCH_COPY.offEffectNever).toMatch(/Nothing is deleted yet/);
    expect(HEALTH_SWITCH_COPY.offEffectNever).toMatch(plan);
  });

  it("gives every closed line the caveat that the coach may still have what they saw", () => {
    for (const key of ["bodyweight", "notes", "video", "sickNote", "replies"] as const) {
      for (const text of Object.values(HEALTH_GATE_COPY[key])) expect(text).toMatch(/may still have what they saw before/);
    }
  });

  it("states the backups retention for the account, not for every backup", () => {
    for (const text of [HEALTH_SWITCH_COPY.doneOff, HEALTH_DELETE_COPY.confirmBody, HEALTH_DELETE_COPY.done]) {
      expect(text).toMatch(/Backups of your account/);
      expect(text).not.toMatch(/all (our )?backups/i);
    }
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
