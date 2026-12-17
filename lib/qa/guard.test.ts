import { createHash } from "node:crypto";
import { PRODUCTION_PROJECT_SHA256, assertQaProject, checkQaProject } from "./guard";

// An invented project id stands in for production. The real id is never in the
// repo: the guard holds only its hash, so these tests inject another hash.
const FAKE_PROD_ID = "fake-production-project";
const FAKE_PROD_SHA = createHash("sha256").update(FAKE_PROD_ID).digest("hex");

const qa = (projectId: string | undefined) => ({
  NEXT_PUBLIC_SNB_QA: "1",
  NEXT_PUBLIC_APPWRITE_PROJECT_ID: projectId,
});

describe("checkQaProject", () => {
  it("refuses a QA build pointed at the production project", () => {
    expect(checkQaProject(qa(FAKE_PROD_ID), FAKE_PROD_SHA).status).toBe("fail");
  });

  it("tolerates stray whitespace around the id, which would otherwise slip through", () => {
    expect(checkQaProject(qa(`  ${FAKE_PROD_ID}\n`), FAKE_PROD_SHA).status).toBe("fail");
  });

  it("never puts either id in its message", () => {
    const result = checkQaProject(qa(FAKE_PROD_ID), FAKE_PROD_SHA);
    expect(result.status).toBe("fail");
    const message = result.status === "fail" ? result.message : "";
    expect(message).not.toContain(FAKE_PROD_ID);
    expect(message).not.toContain(FAKE_PROD_SHA);
  });

  it("allows a different project", () => {
    expect(checkQaProject(qa("some-qa-project"), FAKE_PROD_SHA)).toEqual({ status: "ok" });
  });

  it.each([undefined, "", "   "])("refuses a QA build with no project id (%j)", (id) => {
    expect(checkQaProject(qa(id), FAKE_PROD_SHA).status).toBe("fail");
  });

  it("does nothing at all when the QA flag is off, even for the production project", () => {
    expect(
      checkQaProject({ NEXT_PUBLIC_APPWRITE_PROJECT_ID: FAKE_PROD_ID }, FAKE_PROD_SHA),
    ).toEqual({ status: "ok" });
    expect(
      checkQaProject({ NEXT_PUBLIC_SNB_QA: "0", NEXT_PUBLIC_APPWRITE_PROJECT_ID: FAKE_PROD_ID }, FAKE_PROD_SHA),
    ).toEqual({ status: "ok" });
    expect(checkQaProject({}, FAKE_PROD_SHA)).toEqual({ status: "ok" });
  });

  it("holds the production id only as a SHA-256 hex digest", () => {
    expect(PRODUCTION_PROJECT_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("assertQaProject", () => {
  it("throws when the check fails and returns quietly when it passes", () => {
    expect(() => assertQaProject(qa(FAKE_PROD_ID), FAKE_PROD_SHA)).toThrow(/production project/);
    expect(() => assertQaProject(qa("some-qa-project"), FAKE_PROD_SHA)).not.toThrow();
    expect(() => assertQaProject({}, FAKE_PROD_SHA)).not.toThrow();
  });
});
