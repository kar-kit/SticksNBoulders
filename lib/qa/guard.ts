import { createHash } from "node:crypto";

/**
 * A QA build must never run against the production Appwrite project.
 *
 * The production project id is held here only as its SHA-256, so the repo
 * never contains the id and no message below can print it. The configured id is
 * hashed and compared; neither value is ever put in an error.
 */
export const PRODUCTION_PROJECT_SHA256 = "4abc1efc042ed9a63d2181763c68755d8b00be93c30ca62d638c72aa87f9d2dc";

export type QaProjectCheck = { status: "ok" } | { status: "fail"; message: string };

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Checks the project id a QA build is configured with. It only applies when the
 * QA flag is on; a flag-off build is never touched by it.
 *
 * Fails when the id equals the production one, and also when it is missing,
 * because a QA build with no project id could be completed from somewhere else.
 *
 * `forbiddenSha256` exists so a test can use an invented id. Production code
 * never passes it.
 */
export function checkQaProject(
  env: Record<string, string | undefined>,
  forbiddenSha256: string = PRODUCTION_PROJECT_SHA256,
): QaProjectCheck {
  if (env.NEXT_PUBLIC_SNB_QA !== "1") return { status: "ok" };

  const projectId = (env.NEXT_PUBLIC_APPWRITE_PROJECT_ID ?? "").trim();
  if (projectId === "") {
    return {
      status: "fail",
      message: "QA build refused: NEXT_PUBLIC_APPWRITE_PROJECT_ID is not set. Run it through the QA env wrapper.",
    };
  }
  if (sha256(projectId) === forbiddenSha256) {
    return {
      status: "fail",
      message: "QA build refused: the configured Appwrite project is the production project.",
    };
  }
  return { status: "ok" };
}

/** Throws on a failed check. For next.config.ts and the start-up hook. */
export function assertQaProject(
  env: Record<string, string | undefined>,
  forbiddenSha256: string = PRODUCTION_PROJECT_SHA256,
): void {
  const result = checkQaProject(env, forbiddenSha256);
  if (result.status === "fail") throw new Error(result.message);
}
