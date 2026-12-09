/**
 * The early-access dashboard: issue codes, see who claimed them, revoke.
 *
 *   npm run snb-admin            # listens on 127.0.0.1:8788 (SNB_ADMIN_PORT overrides the port)
 *
 * Runs with the Appwrite API key, so it is started the way the nightly backup
 * is: through ~/personal/snb-ops/with-snb-env.sh, which decrypts the key into
 * this process's environment and logs the use. The key never touches disk and
 * this file never prints it. docs/access-code-dashboard.md has the systemd unit
 * and the one `tailscale serve` command that makes it reachable.
 *
 * It is deliberately not part of the Next app. The app is public; this is an
 * admin surface with no login of its own, safe only because it binds to
 * loopback and the tailnet is what reaches it. Keeping it in a separate
 * process means a bug in the public app cannot expose it, and the API key it
 * needs is never in the Vercel environment.
 *
 * All reads and writes go through appwrite/documents/access-code-admin.ts. This
 * file holds no row mutator and constructs no TablesDB, so the guard test has
 * nothing to object to.
 *
 * It also serves the early-access requests (the Requests section, with a
 * Resend button and Delete) and a read-only preview of the two email templates
 * at /emails. Resend needs the Resend settings in THIS process's environment as
 * well as the app's: RESEND_API_KEY, EARLY_ACCESS_FROM, EARLY_ACCESS_NOTIFY_TO
 * (and optionally EARLY_ACCESS_REPLY_TO, EARLY_ACCESS_ASSET_BASE). Without them
 * the list and Delete still work and Resend says what is missing. See
 * docs/early-access.md.
 *
 * Environment (beyond the Appwrite variables the other scripts read):
 *   SNB_ADMIN_PORT          default 8788
 *   SNB_ADMIN_LOGIN         REQUIRED. `Tailscale-User-Login` must equal it; the
 *                           process exits without it rather than run open to
 *                           the whole tailnet
 *   SNB_ADMIN_HOSTS         extra Host names to accept, comma separated
 *                           (loopback and *.ts.net are always accepted)
 *   SNB_ADMIN_PEOPLE_LIMIT  newest N people to list, default 200
 *   SNB_ADMIN_LEAD_LIMIT    newest N early-access requests to list, default 200 (at most 500)
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Users } from "node-appwrite";
import { createServerClient } from "../appwrite/server-client";
import { serverAppwriteConfig } from "../appwrite/env";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import {
  adminAccessTables,
  issueAccessCode,
  listAccessCodes,
  listCoaches,
  listPeople,
  revokeAccessCode,
} from "../appwrite/documents/access-code-admin";
import {
  adminEarlyAccessTables,
  getEarlyAccessRequest,
  listEarlyAccessRequests,
  recordEmailState,
  removeEarlyAccessRequest,
} from "../appwrite/documents/early-access-admin";
import { normaliseAccessCode } from "../lib/access/access-code";
import { emailConfigFromEnv } from "../lib/marketing/email/config";
import { createResendMailer } from "../lib/marketing/email/send";
import {
  BIND_ADDRESS,
  createAdminHandler,
  createAdminServer,
  listenLoopback,
  type AdminCore,
} from "./handler";
import { createEmailPreviews } from "./email-previews";
import { createLeadsCore } from "./leads";

dedupeSdkWarnings();

function intFromEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    console.error(`${name} must be a whole number from ${min} to ${max}.`);
    process.exit(1);
  }
  return value;
}

// Before anything that reads the API key. The dashboard can mint codes that let
// strangers into the app, so "any tailnet user may use it" is not a mode it runs in.
const requiredLogin = (process.env.SNB_ADMIN_LOGIN ?? "").trim();
if (requiredLogin === "") {
  console.error(
    "SNB_ADMIN_LOGIN is required: set it to the Tailscale login that may use the dashboard (see docs/access-code-dashboard.md).",
  );
  process.exit(1);
}

const port = intFromEnv("SNB_ADMIN_PORT", 8788, 1, 65535);
const peopleLimit = intFromEnv("SNB_ADMIN_PEOPLE_LIMIT", 200, 1, 1000);
const leadLimit = intFromEnv("SNB_ADMIN_LEAD_LIMIT", 200, 1, 500);

const config = serverAppwriteConfig();
const client = createServerClient(config);
const tables = adminAccessTables(client, new Users(client));
const { databaseId } = config;

const earlyAccess = adminEarlyAccessTables(client);
const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

const leads = createLeadsCore({
  store: {
    list: () => listEarlyAccessRequests(earlyAccess, databaseId, { limit: leadLimit }),
    get: (id) => getEarlyAccessRequest(earlyAccess, databaseId, id),
    remove: (id) => removeEarlyAccessRequest(earlyAccess, databaseId, id),
    record: (id, patch) => recordEmailState(earlyAccess, databaseId, id, patch),
  },
  emailConfig: () => emailConfigFromEnv(),
  mailerFor: (apiKey) => createResendMailer({ apiKey }),
  log,
});

const core: AdminCore = {
  listCoaches: () => listCoaches(tables, databaseId),
  listAccessCodes: () => listAccessCodes(tables, databaseId),
  listPeople: () => listPeople(tables, databaseId, { limit: peopleLimit }),
  issueAccessCode: (input) => issueAccessCode(tables, databaseId, input),
  revokeAccessCode: (code) => revokeAccessCode(tables, databaseId, code),
  leads,
};

const emails = createEmailPreviews({
  html: readFileSync(new URL("./emails.html", import.meta.url), "utf8"),
  assetDir: fileURLToPath(new URL("../public/email/", import.meta.url)),
});

const handle = createAdminHandler({
  core,
  html: readFileSync(new URL("./index.html", import.meta.url), "utf8"),
  normaliseCode: normaliseAccessCode,
  emails,
  requiredLogin,
  extraHosts: (process.env.SNB_ADMIN_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
  log,
});

const server = createAdminServer(handle, log);
await listenLoopback(server, port);

log(`snb-admin listening on http://${BIND_ADDRESS}:${port} (project ${config.projectId}, database ${databaseId})`);
log("login check on: Tailscale-User-Login must match SNB_ADMIN_LOGIN");

// systemd stops the unit with SIGTERM; finish in-flight requests rather than cut a revoke in half.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    log(`${signal}: shutting down`);
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
