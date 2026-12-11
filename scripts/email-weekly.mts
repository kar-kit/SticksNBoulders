/**
 * Queues the Sunday "Your week" emails: one outbox row per athlete who finished
 * a session that week. It never sends anything. See lib/email/weekly/cli.ts for
 * the options and docs/email-weekly.md for the schedule.
 *
 *   npm run email:weekly -- --dry-run      counts only, writes nothing
 *   npm run email:weekly -- --yes          queues the rows
 *
 * Scheduled on forge by deploy/systemd/snb-email-weekly.* (not installed by the
 * repo): a dry run unless /etc/snb/email-weekly.env sets
 * SNB_EMAIL_WEEKLY_ENABLE=yes.
 */
import { serverAppwriteConfig } from "../appwrite/env";
import { createServerClient } from "../appwrite/server-client";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import { adminEmailOutbox } from "../appwrite/documents/email-outbox-producer-admin";
import { runWeeklyCli, type Live } from "../lib/email/weekly/cli";
import { appwriteWeeklySource } from "../appwrite/documents/weekly-source-admin";

dedupeSdkWarnings();

const code = await runWeeklyCli({
  argv: process.argv.slice(2),
  now: () => new Date(),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  live: (): Live | null => {
    let config;
    try {
      config = serverAppwriteConfig();
    } catch {
      return null;
    }
    const client = createServerClient(config);
    return { source: appwriteWeeklySource(client, config.databaseId), outbox: adminEmailOutbox(client, config.databaseId) };
  },
});
process.exit(code);
