import { readFileSync } from "node:fs";

/**
 * The browser writes that can carry bodyweight, a note or a clip must hand the
 * write helper a user id, or `browserWriteDeps` builds no gate and the helper
 * trims nothing. A new call site that forgets is exactly the quiet hole this
 * catches; the server's Function is the backstop, not the first line.
 */

const runner = readFileSync("lib/offline/runner.ts", "utf8");
const bodyweight = readFileSync("lib/bodyweight/store.ts", "utf8");

/** The `case "<op>": { ... }` block of the runner. */
function block(op: string): string {
  const start = runner.indexOf(`case "${op}":`);
  expect(start, op).toBeGreaterThan(-1);
  const next = runner.indexOf("\n    case ", start + 1);
  return runner.slice(start, next === -1 ? undefined : next);
}

describe("the gate reaches every browser write that carries health data", () => {
  it.each(["set.update", "session.update", "set.attachVideo"])("%s passes the athlete to browserWriteDeps", (op) => {
    expect(block(op)).toMatch(/browserWriteDeps\(\(\) => [^,]+, undefined, actor\.userId\)/);
  });

  it("the weigh-in write does too", () => {
    expect(bodyweight).toMatch(/browserWriteDeps\([^\n]*, athleteId\)/);
  });

  it("no browser write of a note, clip or weigh-in builds its deps without a user", () => {
    for (const op of ["session.create", "session.finish", "set.create"]) {
      // These ops carry no note or clip today. If one starts to, it must pass the user.
      expect(block(op)).not.toMatch(/notes|videoFileId/);
    }
  });
});
