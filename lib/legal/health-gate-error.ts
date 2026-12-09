/**
 * The health gate's refusal, on its own with no imports, because the offline
 * runner and the weigh-in store read it and they are in the athlete app's
 * shared code: pulling the registry (and the consent rules behind it) in with
 * it would change what the build ships with the consent flow off.
 */

/** The refusal's message. A string, so it survives IndexedDB like the queue's other refusals. */
export const HEALTH_CONSENT_REQUIRED = "health-consent-required";

/** What was refused. */
export type HealthFeature = "bodyweight" | "notes" | "video" | "sick-note" | "replies";

/**
 * Thrown when a write is health data and the athlete does not hold the
 * consent. Code 400 on purpose: the offline queue treats a 400 as the shape of
 * the request, not the state of the world, keeps the op as evidence and moves
 * on. A 403 would be retried forever (lib/offline/queue.ts `classify`),
 * wedging every write queued behind it.
 */
export class HealthConsentRequiredError extends Error {
  readonly code = 400;
  constructor(readonly feature: HealthFeature) {
    super(HEALTH_CONSENT_REQUIRED);
    this.name = "HealthConsentRequiredError";
  }
}

export const isHealthConsentRequired = (error: unknown): error is HealthConsentRequiredError =>
  error instanceof HealthConsentRequiredError || (error as { message?: unknown } | null)?.message === HEALTH_CONSENT_REQUIRED;
