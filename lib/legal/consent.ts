import {
  CONSENT_KINDS,
  CURRENT_VERSIONS,
  REQUIRED_KINDS,
  isConsentKind,
  isConsentSource,
  type ConsentKind,
  type ConsentSource,
} from "./versions";

/**
 * What the `consents` rows add up to. Pure: the route, the re-consent gate,
 * the welcome steps and Me all decide from here, and every rule is tested
 * without a network.
 *
 * The table is append-only. Nothing is ever updated or deleted, so the full
 * history is the evidence, and the current state is the latest row per kind.
 * A withdrawal is a row with `granted: false`, not the removal of a grant.
 */

export interface ConsentRecord {
  id: string;
  kind: ConsentKind;
  version: string;
  granted: boolean;
  source: ConsentSource;
  /** ISO instant, stamped by the server. */
  acceptedAt: string;
}

export type ConsentState = Readonly<Record<ConsentKind, ConsentRecord | null>>;

export const NO_CONSENT: ConsentState = { terms: null, privacy: null, age18: null, health: null };

/** A stored row as a record, or null for anything that is not one. */
export function recordFromRow(row: Record<string, unknown>): ConsentRecord | null {
  const { kind, version, granted, source, accepted_at: acceptedAt, $id: id } = row;
  if (!isConsentKind(kind) || !isConsentSource(source)) return null;
  if (typeof version !== "string" || !version) return null;
  if (typeof granted !== "boolean") return null;
  if (typeof acceptedAt !== "string" || Number.isNaN(Date.parse(acceptedAt))) return null;
  return { id: typeof id === "string" ? id : "", kind, version, granted, source, acceptedAt };
}

/**
 * The latest record per kind. Later `acceptedAt` wins; on an exact tie the one
 * that comes later in the input wins, so a caller that lists rows in write
 * order gets the last write.
 */
export function latestPerKind(records: readonly ConsentRecord[]): ConsentState {
  const out: Record<ConsentKind, ConsentRecord | null> = { ...NO_CONSENT };
  for (const record of records) {
    const current = out[record.kind];
    if (!current || Date.parse(record.acceptedAt) >= Date.parse(current.acceptedAt)) out[record.kind] = record;
  }
  return out;
}

/** Rows straight from Appwrite to state, dropping anything malformed. */
export function stateFromRows(rows: ReadonlyArray<Record<string, unknown>>): ConsentState {
  return latestPerKind(rows.map(recordFromRow).filter((r): r is ConsentRecord => r !== null));
}

/** Granted, and granted to the wording in force today. */
export function holds(state: ConsentState, kind: ConsentKind, versions = CURRENT_VERSIONS): boolean {
  const latest = state[kind];
  return latest !== null && latest.granted && latest.version === versions[kind];
}

/**
 * Which of terms, privacy and 18+ are missing or out of date. Empty means the
 * app is open; anything else is the re-consent screen. A version bump shows up
 * here as the bumped kind, so one new Terms re-asks for terms and 18+ (which
 * follows the Terms) and not for privacy.
 */
export function missingRequired(state: ConsentState, versions = CURRENT_VERSIONS): ConsentKind[] {
  return REQUIRED_KINDS.filter((kind) => !holds(state, kind, versions));
}

export const needsRequired = (state: ConsentState, versions = CURRENT_VERSIONS): boolean =>
  missingRequired(state, versions).length > 0;

export type HealthStatus = "granted" | "withdrawn" | "never" | "outdated";

/**
 * Where health-data consent stands. "outdated" is a grant to older wording:
 * treated as not held, and Me says so rather than showing the switch on.
 */
export function healthStatus(state: ConsentState, versions = CURRENT_VERSIONS): HealthStatus {
  const latest = state.health;
  if (!latest) return "never";
  if (!latest.granted) return "withdrawn";
  return latest.version === versions.health ? "granted" : "outdated";
}

export interface ConsentChange {
  kind: ConsentKind;
  version: string;
  granted: boolean;
}

/**
 * Whether writing `change` would say anything the history does not already
 * say as its latest word. A repeated identical grant (a double tap, a retry on
 * gym wifi) writes nothing; a re-grant after a withdrawal, or a grant to a new
 * version, does.
 */
export function changesState(state: ConsentState, change: ConsentChange): boolean {
  const latest = state[change.kind];
  return !latest || latest.granted !== change.granted || latest.version !== change.version;
}

/** Every kind, for exhaustive iteration in callers that render all four. */
export const ALL_KINDS: readonly ConsentKind[] = CONSENT_KINDS;
