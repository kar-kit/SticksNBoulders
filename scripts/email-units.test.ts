import { readFileSync } from "node:fs";

/**
 * The email flusher's systemd units are never installed by the repo, so the
 * properties that keep them safe are pinned by reading them: they name no
 * secret, never switch the flusher live themselves, read the live switch and
 * the keys only from the root-owned env file, run one at a time, and ask for a
 * dry run when that file is absent.
 */
const service = readFileSync("deploy/systemd/snb-email-flush.service", "utf8");
const timer = readFileSync("deploy/systemd/snb-email-flush.timer", "utf8");
const directives = (text: string) => text.split("\n").filter((line) => line.trim() !== "" && !line.trim().startsWith("#"));

describe("snb-email-flush.service", () => {
  it("reads its settings from the optional root-owned env file, so no file means a dry run", () => {
    expect(directives(service)).toContain("EnvironmentFile=-/etc/snb/email.env");
  });

  it("never sets the live switch, the allowlist, a key or the consent gate itself", () => {
    for (const line of directives(service)) {
      expect(line, line).not.toMatch(/(EMAIL_NOTIFICATIONS_LIVE|EMAIL_NOTIFICATIONS_ALLOWLIST|RESEND_API_KEY|EMAIL_UNSUBSCRIBE_KEYS|HEALTH_CONSENT_GATE|HEALTH_CONSENT_VERSION)=/);
    }
  });

  it("holds no secret-shaped value", () => {
    expect(service).not.toMatch(/re_[A-Za-z0-9]{10,}/);
    expect(service).not.toMatch(/\b[A-Za-z0-9]{32,}\b/);
  });

  it("runs the flusher through the admin-key wrapper, one at a time, and treats a busy lock as success", () => {
    const exec = directives(service).find((line) => line.startsWith("ExecStart="));
    expect(exec).toContain("flock -E 75 -n");
    expect(exec).toContain("with-snb-env.sh npm run email:flush");
    expect(exec).not.toContain("--demo");
    expect(directives(service)).toContain("SuccessExitStatus=75");
    expect(directives(service)).toContain("Type=oneshot");
  });

  it("runs as the service user, without new privileges", () => {
    expect(directives(service)).toContain("User=websprint-server");
    expect(directives(service)).toContain("NoNewPrivileges=true");
  });

  it("says it is not installed by the repo and is a dry run by default", () => {
    expect(service).toMatch(/NOT installed by the repo/);
    expect(service).toMatch(/DRY RUN BY DEFAULT/);
  });
});

describe("snb-email-flush.timer", () => {
  it("runs a minute after each run ends, and starts after boot", () => {
    expect(directives(timer)).toContain("OnUnitInactiveSec=1min");
    expect(directives(timer)).toContain("OnBootSec=2min");
  });

  it("is not a calendar timer: the weekly summary has its own unit later", () => {
    expect(directives(timer).join("\n")).not.toContain("OnCalendar");
  });

  it("says it is not installed by the repo", () => {
    expect(timer).toMatch(/NOT installed by the repo/);
  });
});
