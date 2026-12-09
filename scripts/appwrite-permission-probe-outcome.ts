/**
 * The last lines and exit code of `appwrite:probe`. A run is a success only
 * when every check passed AND the teardown removed everything it made: a
 * probe that leaves throwaway users and rows on the instance has not passed,
 * whatever its checks said (round-6 R6-2).
 */
export function probeOutcome(results: ReadonlyArray<{ ok: boolean; label: string }>, strays: readonly string[]): { line: string; exitCode: 0 | 1 } {
  const failed = results.filter((r) => !r.ok);
  if (failed.length > 0) return { line: `\n${failed.length} FAILED: ${failed.map((f) => f.label).join("; ")}`, exitCode: 1 };
  if (strays.length > 0) {
    return { line: `\n${results.length}/${results.length} passed, but the teardown left ${strays.length} behind (listed above). Not a clean run.`, exitCode: 1 };
  }
  return { line: `\n${results.length}/${results.length} passed. Probe users, teams and rows removed.`, exitCode: 0 };
}
