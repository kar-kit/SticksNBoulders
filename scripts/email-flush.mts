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
import { adminOutboxStore, adminOutboxTables } from "../appwrite/documents/email-outbox-admin";
import { adminEmailPrefsTables, isMissingPrefsTable, readEmailPrefs } from "../appwrite/documents/email-prefs-admin";
import { consentHeld, restPort } from "../appwrite/documents/health-gate-fn";
import { restTables } from "../appwrite/documents/rest-tables";
import { createContentPort } from "../lib/email/content/port";
import { defaultEmailPrefs } from "../lib/email/prefs";
import { createResendMailer } from "../lib/marketing/email/send";
import { runEmailFlush, type RealPorts } from "./email-flush-core";

dedupeSdkWarnings();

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
    prefs: async (userId) => {
      try {
        return await readEmailPrefs(prefsCtx, userId);
      } catch (error) {
        // v34 not applied somewhere: no row means every switch is on.
        if (isMissingPrefsTable(error)) return defaultEmailPrefs();
        throw error;
      }
    },
    held: (athleteId) => consentHeld(port, athleteId),
    // Read-only: names, a program, a session, a comment, and the address from Users.get at send time.
    content: createContentPort({ reader: adminContentReader(adminContentTables(client), config.databaseId), now }),
    makeMailer: (apiKey) => createResendMailer({ apiKey }),
  };
};

process.exitCode = await runEmailFlush({ argv: process.argv.slice(2), env: process.env, log: (line) => console.log(line), real });
