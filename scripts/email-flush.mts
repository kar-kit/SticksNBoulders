/**
 * The flusher, wired to the real Appwrite (scripts/email-flush-core.ts has the
 * logic and the explanation). Run on forge by the systemd unit in
 * deploy/systemd, through the admin-key wrapper, like health:prune.
 *
 *   npm run email:flush -- --demo   nothing real: an in-memory outbox and a fake mailer
 *   npm run email:flush             a read-only dry run until EMAIL_NOTIFICATIONS_LIVE=on
 *
 * NEVER run this against the live project to "try it" without the switch off:
 * with EMAIL_NOTIFICATIONS_LIVE unset it reads and writes nothing and sends
 * nothing, which is the point.
 */
import { serverAppwriteConfig } from "../appwrite/env";
import { createServerClient } from "../appwrite/server-client";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import { adminContentReader, adminContentTables } from "../appwrite/documents/email-content-admin";
import { appwriteWeeklySource } from "../appwrite/documents/weekly-source-admin";
import { adminOutboxStore, adminOutboxTables } from "../appwrite/documents/email-outbox-admin";
import { adminEmailPrefsTables, readEmailPrefs } from "../appwrite/documents/email-prefs-admin";
import { consentHeld, restPort } from "../appwrite/documents/health-gate-fn";
import { restTables } from "../appwrite/documents/rest-tables";
import { createContentPort } from "../lib/email/content/port";
import { createResendMailer } from "../lib/marketing/email/send";
import { execFile } from "node:child_process";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runEmailFlush, type BudgetNotice, type RealPorts } from "./email-flush-core";

dedupeSdkWarnings();

/**
 * The once-a-day budget line: one Telegram message through the forge notifier the backup and unit alerts already use. The script is
 * run by PATH and given the message as its one argument; it sources its own telegram.env, which this file never opens. The per-date
 * marker lives in the unit's StateDirectory (systemd sets STATE_DIRECTORY); with none, there is nothing to throttle with, so no notice.
 */
const TG_NOTIFY = process.env.SNB_TG_NOTIFY || "/home/websprint-server/personal/snb-ops/tg-notify.sh";
const MARKER = /^budget-notice-\d{4}-\d{2}-\d{2}$/;
const budgetNotice = (): BudgetNotice | null => {
  const dir = process.env.STATE_DIRECTORY?.split(":")[0];
  if (!dir) return null;
  const path = (name: string) => {
    if (!MARKER.test(name)) throw new Error("budget notice: bad marker name");
    return join(dir, name);
  };
  return {
    notify: (message) =>
      new Promise<void>((resolve, reject) => {
        execFile(TG_NOTIFY, [message], { timeout: 30_000 }, (error) => (error ? reject(error) : resolve()));
      }),
    has: async (name) => stat(path(name)).then(() => true, () => false),
    mark: async (name) => {
      await mkdir(dir, { recursive: true });
      await writeFile(path(name), "", { flag: "w" });
    },
    unmark: async (name) => void (await rm(path(name), { force: true })),
  };
};

const real = async (): Promise<RealPorts> => {
  const config = serverAppwriteConfig();
  const client = createServerClient(config);
  const now = () => new Date();
  const outbox = { tables: adminOutboxTables(client), databaseId: config.databaseId, now };
  const prefsCtx = { tables: adminEmailPrefsTables(client), databaseId: config.databaseId, now };
  const rest = restTables({ endpoint: config.endpoint, project: config.projectId, key: config.apiKey, databaseId: config.databaseId });
  // The same wording the Functions judge consent against (docs/health-consent-gate.md, "Deploy order").
  const port = restPort(rest, config.databaseId, process.env.HEALTH_CONSENT_VERSION || undefined);
  return {
    store: adminOutboxStore(outbox),
    // v34 is live: a missing prefs table is an error (the row is left pending), never "every switch is on".
    prefs: (userId) => readEmailPrefs(prefsCtx, userId),
    held: (athleteId) => consentHeld(port, athleteId),
    // Read-only: names, a program, a session, a comment, and the address from Users.get at send time.
    content: createContentPort({ reader: adminContentReader(adminContentTables(client), config.databaseId), weekly: appwriteWeeklySource(client, config.databaseId), now }),
    makeMailer: (apiKey) => createResendMailer({ apiKey }),
    budgetNotice: budgetNotice(),
  };
};

process.exitCode = await runEmailFlush({ argv: process.argv.slice(2), env: process.env, log: (line) => console.log(line), real });
