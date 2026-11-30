import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type RequestListener, type Server } from "node:http";
import type {
  AccessCodeView,
  AccessStatus,
  PersonView,
} from "../appwrite/documents/access-code-admin";

/**
 * The request handling for the early-access dashboard, with no I/O of its own.
 *
 * It lives apart from server.mts for the same reason invite-admin.ts lives
 * apart from its route: everything that decides whether a request is allowed,
 * and everything that decides what leaves the process, is a pure function of
 * (request, injected core), so it is tested with fakes and never with the live
 * Appwrite project. server.mts is the only file that knows about an API key.
 *
 * The dashboard has no password. It is reachable only because it binds to
 * loopback and `tailscale serve` is the one thing that forwards to it, so the
 * tailnet is the authentication, narrowed to one person by the mandatory
 * `Tailscale-User-Login` check. Everything below is the second line behind
 * that: checks that still hold if a browser on the tailnet is tricked into
 * talking to it (DNS rebinding, cross-site POSTs), and a response shape that
 * cannot carry personal data even if the layer underneath starts returning more.
 */

/**
 * The slice of access-code-admin.ts the dashboard uses, with the tables and
 * database id already bound. Injecting it (rather than importing the module)
 * is what lets the handler tests run against fakes, and keeps this file out of
 * the guard test's business: it cannot reach a row mutator because it is never
 * handed one.
 */
export interface AdminCore {
  listCoaches(): Promise<Array<{ coachId: string; name: string }>>;
  listAccessCodes(): Promise<AccessCodeView[]>;
  listPeople(): Promise<PersonView[]>;
  issueAccessCode(input: {
    coachId: string | null;
    label?: string;
    expiresInDays: number;
  }): Promise<{ code: string; expiresAt: string }>;
  revokeAccessCode(code: string): Promise<"revoked" | "already-claimed" | "not-found">;
}

export interface AdminDeps {
  core: AdminCore;
  /** The page, served verbatim. Its inline script and style are hashed into the CSP. */
  html: string;
  /** Typed input to canonical form, or null. Injected so this file needs no module from lib/. */
  normaliseCode: (typed: string) => string | null;
  /**
   * `Tailscale-User-Login` must equal this, on every request. Mandatory: with no
   * login the dashboard would accept any tailnet user who can reach the serve
   * port, and it can mint codes that let strangers into the app. A handler is
   * not built without one (createAdminHandler throws), so there is no
   * configuration in which the check is silently skipped.
   */
  requiredLogin: string;
  /** Hostnames accepted in the Host header beyond loopback and `*.ts.net`. Lowercase, no port. */
  extraHosts?: string[];
  log?: (line: string) => void;
}

export interface AdminRequest {
  method: string;
  /** Path only; the query string is not used by any route. */
  path: string;
  /** Lowercase header names, as node supplies them. */
  headers: Record<string, string | undefined>;
  body: string;
}

export interface AdminResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** An issue or revoke request is a few hundred bytes. Anything larger is not from the page. */
export const MAX_BODY_BYTES = 4096;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/**
 * `tailscale serve` terminates TLS on the machine's MagicDNS name, so the Host
 * header a real request carries is `<machine>.<tailnet>.ts.net[:port]`. Any
 * other Host is a name an attacker pointed at this machine's loopback, which
 * is the DNS-rebinding shape: a page on evil.example resolves to 127.0.0.1
 * after the browser has already decided it is same-origin.
 */
const TAILNET_SUFFIX = ".ts.net";

export const MAX_LABEL_LENGTH = 64;
export const MIN_EXPIRY_DAYS = 1;
export const MAX_EXPIRY_DAYS = 90;

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
} as const;

function json(status: number, value: unknown): AdminResponse {
  return {
    status,
    headers: { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(value),
  };
}

const fail = (status: number, error: string, extra: Record<string, string> = {}): AdminResponse => ({
  ...json(status, { error }),
  headers: {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    ...extra,
  },
});

/** `EA-4F7K2X9M` becomes `EA-4F******`: enough to match a log line to a code on screen, not to use it. */
export function maskCode(code: string): string {
  return code.length <= 5 ? "*****" : `${code.slice(0, 5)}${"*".repeat(code.length - 5)}`;
}

/**
 * A Content-Security-Policy that allows exactly the one inline script and the
 * one inline style in the page, by hash. The page is a single static file with
 * no build step, so a nonce would need templating; hashing the shipped bytes
 * needs nothing and means an injected <script> (say, from a label that slipped
 * past escaping) simply does not run.
 */
export function contentSecurityPolicy(html: string): string {
  const hash = (content: string) => `'sha256-${createHash("sha256").update(content).digest("base64")}'`;
  const hashes = (tag: "script" | "style") =>
    [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => hash(m[1]));
  const scripts = hashes("script");
  const styles = hashes("style");
  return [
    "default-src 'none'",
    `script-src ${scripts.join(" ") || "'none'"}`,
    `style-src ${styles.join(" ") || "'none'"}`,
    "connect-src 'self'",
    "img-src 'self' data:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

function hostnameOf(hostHeader: string): string {
  // `[::1]:8788` has colons inside the host; everything else splits at the last colon.
  if (hostHeader.startsWith("[")) {
    const end = hostHeader.indexOf("]");
    return end === -1 ? hostHeader : hostHeader.slice(0, end + 1);
  }
  return hostHeader.split(":")[0];
}

function hostAllowed(hostHeader: string | undefined, extra: string[]): boolean {
  if (!hostHeader) return false;
  const name = hostnameOf(hostHeader.trim().toLowerCase());
  return LOOPBACK_HOSTS.has(name) || name.endsWith(TAILNET_SUFFIX) || extra.includes(name);
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a.toLowerCase());
  const right = Buffer.from(b.toLowerCase());
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Same-origin for a state-changing request. A browser always sends `Origin` on
 * a cross-origin POST and on a fetch() POST, so its absence means a non-browser
 * client; the dashboard's own page is the only caller that should exist, so
 * that is refused too. `X-Forwarded-Host` is accepted alongside `Host` because
 * whether `tailscale serve` rewrites Host to the upstream is unverified (see
 * docs/access-code-dashboard.md); both values are already held to the Host
 * allow-list before this runs.
 */
function sameOrigin(headers: AdminRequest["headers"]): boolean {
  const site = headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin") return false;
  const origin = headers.origin;
  if (!origin) return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const candidates = [headers.host, headers["x-forwarded-host"]]
    .filter((v): v is string => Boolean(v))
    .map((v) => v.trim().toLowerCase());
  return candidates.includes(originHost);
}

/** True for a string that can only be a real address, so a display name that is one is not echoed. */
const LOOKS_LIKE_EMAIL = /\S+@\S+/;

/**
 * The page's name for a coach: an HMAC of the id under a key made when the
 * handler was built. The page needs something to post back to say which coach a
 * code is for, but an internal id must not leave the process (the doc promises
 * no user id or coach id), and a bare index would be wrong: a coach joining
 * between the overview and the issue would shift every index, and the code
 * would be issued for somebody else without any error. A keyed digest is stable
 * for the life of the process, says nothing about the id, and cannot be
 * computed by a caller who was not shown it. A page left open across a restart
 * posts a key nobody recognises and gets "unknown coach", which is the safe way
 * to be wrong.
 */
function coachKeyer(): (coachId: string) => string {
  const secret = randomBytes(32);
  return (coachId) => createHmac("sha256", secret).update(coachId).digest("base64url").slice(0, 22);
}

/**
 * Whitelisted copies, field by field. The contract in access-code-admin.ts says
 * a PersonView never holds an email, but "never" is a promise made one module
 * away; spreading the object into the response would let a future field (or a
 * mistake) cross this boundary unnoticed. Naming every field means a new one
 * has to be added here on purpose. The tests hand in objects carrying extra
 * email and phone properties and assert none survive.
 *
 * userId and coachId are dropped as well: the page identifies things by code
 * and by name, and an internal id is no use to it.
 */
function personOut(person: PersonView) {
  const displayName = LOOKS_LIKE_EMAIL.test(person.displayName)
    ? "(name hidden)"
    : person.displayName;
  return {
    displayName,
    registeredAt: person.registeredAt,
    lastAccessedAt: person.lastAccessedAt,
    accountStatus: person.accountStatus,
    role: person.role,
    coachName: person.coachName,
    viaCode: person.viaCode,
  };
}

function codeOut(view: AccessCodeView) {
  return {
    code: view.code,
    label: view.label,
    status: view.status satisfies AccessStatus,
    coachName: view.coachName,
    createdAt: view.createdAt,
    expiresAt: view.expiresAt,
    claimedAt: view.claimedAt,
    claimant: view.claimant ? personOut(view.claimant) : null,
  };
}

type IssueInput = { coachKey: string | null; label?: string; expiresInDays: number };

/** The parsed body of an issue request, or the message that says what was wrong with it. */
function parseIssue(raw: string): IssueInput | string {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return "body must be JSON";
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "body must be an object";
  const { coach, coachId, label, expiresInDays } = body as Record<string, unknown>;

  // Refused, not ignored: an old page posting `coachId` would otherwise issue a
  // code for no coach and say 201, and nobody would notice until a claimant
  // was not linked.
  if (coachId !== undefined) return "coachId is not accepted; send the coach key from the overview as coach";
  if (coach !== undefined && coach !== null && (typeof coach !== "string" || coach === "")) {
    return "coach must be a coach key or null";
  }
  if (
    typeof expiresInDays !== "number" ||
    !Number.isInteger(expiresInDays) ||
    expiresInDays < MIN_EXPIRY_DAYS ||
    expiresInDays > MAX_EXPIRY_DAYS
  ) {
    return `expiresInDays must be a whole number from ${MIN_EXPIRY_DAYS} to ${MAX_EXPIRY_DAYS}`;
  }

  let cleanLabel: string | undefined;
  if (label !== undefined && label !== null) {
    if (typeof label !== "string") return "label must be text";
    const trimmed = label.trim();
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) return "label must not contain control characters";
    if (trimmed.length > MAX_LABEL_LENGTH) return `label is limited to ${MAX_LABEL_LENGTH} characters`;
    // The label sits in a table beside a person's claim for as long as the row
    // lives, and rows are in the backups. A first name or initials is the
    // guidance; an address is the one thing the page can cheaply refuse.
    if (trimmed.includes("@")) return "label must not contain an email address";
    if (trimmed) cleanLabel = trimmed;
  }

  return {
    coachKey: typeof coach === "string" ? coach : null,
    ...(cleanLabel ? { label: cleanLabel } : {}),
    expiresInDays,
  };
}

const REVOKE_PATH = /^\/api\/codes\/([^/]+)\/revoke$/;

/** Builds the handler. Every response, allowed or refused, leaves through here. */
export function createAdminHandler(deps: AdminDeps): (req: AdminRequest) => Promise<AdminResponse> {
  const { core, html, normaliseCode } = deps;
  const extraHosts = (deps.extraHosts ?? []).map((h) => h.toLowerCase());
  // The type already says string; this is for a caller that reads an unset
  // environment variable and passes it on anyway.
  const requiredLogin = typeof deps.requiredLogin === "string" ? deps.requiredLogin.trim() : "";
  if (requiredLogin === "") {
    throw new Error("createAdminHandler: requiredLogin is mandatory (set SNB_ADMIN_LOGIN to the Tailscale login that may use the dashboard)");
  }
  const coachKey = coachKeyer();
  const log = deps.log ?? (() => {});
  const csp = contentSecurityPolicy(html);

  const page = (): AdminResponse => ({
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": csp,
    },
    body: html,
  });

  /** Names the error class and Appwrite's code, never the message: it can quote ids and filters. */
  const logFailure = (what: string, error: unknown) => {
    const e = error as { name?: string; code?: number | string; type?: string };
    log(`${what} failed: ${e?.name ?? "Error"} code=${e?.code ?? "-"} type=${e?.type ?? "-"}`);
  };

  async function overview(): Promise<AdminResponse> {
    try {
      const [coaches, codes, people] = await Promise.all([
        core.listCoaches(),
        core.listAccessCodes(),
        core.listPeople(),
      ]);
      return json(200, {
        coaches: coaches.map((c) => ({ key: coachKey(c.coachId), name: c.name })),
        codes: codes.map(codeOut),
        people: people.map(personOut),
      });
    } catch (error) {
      logFailure("overview", error);
      return fail(502, "could not read from Appwrite");
    }
  }

  async function issue(raw: string): Promise<AdminResponse> {
    const input = parseIssue(raw);
    if (typeof input === "string") return fail(400, input);

    try {
      // The key is resolved against the coaches as they are now. A typo'd,
      // stale or invented key would otherwise mint a code that links every
      // claimant to nobody, silently. The dropdown cannot produce one, so this
      // only fires for a hand-made request or a page left open across a restart.
      let coachId: string | null = null;
      if (input.coachKey !== null) {
        const match = (await core.listCoaches()).find((c) => coachKey(c.coachId) === input.coachKey);
        if (!match) return fail(400, "unknown coach");
        coachId = match.coachId;
      }
      const issued = await core.issueAccessCode({
        coachId,
        ...(input.label ? { label: input.label } : {}),
        expiresInDays: input.expiresInDays,
      });
      log(`issued ${maskCode(issued.code)} coach=${coachId ? "yes" : "no"} days=${input.expiresInDays}`);
      return json(201, { code: issued.code, expiresAt: issued.expiresAt });
    } catch (error) {
      logFailure("issue", error);
      return fail(502, "could not issue a code");
    }
  }

  async function revoke(param: string): Promise<AdminResponse> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(param);
    } catch {
      return fail(400, "invalid code");
    }
    const code = normaliseCode(decoded);
    if (!code) return fail(400, "invalid code");

    try {
      const result = await core.revokeAccessCode(code);
      log(`revoke ${maskCode(code)} -> ${result}`);
      if (result === "revoked") return json(200, { status: "revoked" });
      if (result === "already-claimed") return json(409, { status: "already-claimed" });
      return json(404, { status: "not-found" });
    } catch (error) {
      logFailure("revoke", error);
      return fail(502, "could not revoke the code");
    }
  }

  return async function handle(req: AdminRequest): Promise<AdminResponse> {
    const { headers, method, path } = req;

    // 1. Who may talk to this at all. Host before login: a rebinding request
    // carries no Tailscale identity, and the cheapest refusal goes first.
    if (!hostAllowed(headers.host, extraHosts)) return fail(403, "forbidden");
    if (headers["x-forwarded-host"] && !hostAllowed(headers["x-forwarded-host"], extraHosts)) {
      return fail(403, "forbidden");
    }
    const login = headers["tailscale-user-login"];
    if (!login || !sameText(login, requiredLogin)) return fail(403, "forbidden");

    // 2. Routes. Anything that is not a known path is a 404 whatever the method,
    // so a probe learns nothing about which verbs exist.
    const revokeMatch = REVOKE_PATH.exec(path);
    const isIssue = path === "/api/codes";
    const isRead = path === "/" || path === "/index.html" || path === "/api/overview";
    if (!isIssue && !revokeMatch && !isRead) {
      if (path === "/favicon.ico") return { status: 204, headers: { ...SECURITY_HEADERS }, body: "" };
      return fail(404, "not found");
    }

    if (isRead) {
      if (method !== "GET") return fail(405, "method not allowed", { Allow: "GET" });
      return path === "/api/overview" ? overview() : page();
    }

    // 3. State changes. A custom header forces a CORS preflight the server
    // never answers, JSON forces it too, and the origin check is the one that
    // still holds if the first two are somehow satisfied from another site.
    if (method !== "POST") return fail(405, "method not allowed", { Allow: "POST" });
    if (headers["x-snb-admin"] !== "1") return fail(403, "forbidden");
    if (!sameOrigin(headers)) return fail(403, "forbidden");
    if (!/^application\/json\s*(;|$)/i.test(headers["content-type"] ?? "")) {
      return fail(415, "content type must be application/json");
    }
    if (Buffer.byteLength(req.body) > MAX_BODY_BYTES) return fail(413, "body too large");

    return revokeMatch ? revoke(revokeMatch[1]) : issue(req.body);
  };
}

class BodyTooLarge extends Error {}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        // Stop buffering but keep reading to the end: destroying the socket
        // mid-upload can eat the 413 before the client sees it, and a body
        // this size costs nothing to discard.
        req.removeAllListeners("data");
        req.resume();
        reject(new BodyTooLarge());
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** Node's request/response objects around the pure handler. Nothing here decides anything. */
export function nodeListener(
  handle: (req: AdminRequest) => Promise<AdminResponse>,
  log: (line: string) => void = () => {},
): RequestListener {
  return async (req, res) => {
    const send = (r: AdminResponse) => {
      res.writeHead(r.status, { ...r.headers, "Content-Length": Buffer.byteLength(r.body) });
      res.end(r.body);
    };
    try {
      const rawUrl = req.url ?? "/";
      if (!rawUrl.startsWith("/")) return send(fail(400, "bad request"));
      const headers: AdminRequest["headers"] = {};
      for (const [name, value] of Object.entries(req.headers)) {
        headers[name] = Array.isArray(value) ? value[0] : value;
      }
      let body = "";
      if (req.method === "POST") body = await readBody(req);
      const response = await handle({
        method: req.method ?? "GET",
        path: rawUrl.split("?")[0],
        headers,
        body,
      });
      send(response);
    } catch (error) {
      if (error instanceof BodyTooLarge) return send(fail(413, "body too large"));
      log(`unhandled: ${(error as Error)?.name ?? "Error"}`);
      send(fail(500, "internal error"));
    }
  };
}

/**
 * The only way this server is ever bound, and the address is not a parameter.
 * Reaching it from anywhere but this machine is `tailscale serve`'s job, which
 * is what makes the tailnet the access control; listening on 0.0.0.0 would put
 * an unauthenticated admin page on the LAN.
 */
export const BIND_ADDRESS = "127.0.0.1";

export function createAdminServer(handle: (req: AdminRequest) => Promise<AdminResponse>, log?: (line: string) => void): Server {
  const server = createServer(nodeListener(handle, log));
  // Slow-loris and stuck-client limits, tight because the only client is one browser.
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  return server;
}

export function listenLoopback(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, BIND_ADDRESS, () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : port);
    });
  });
}
