/**
 * The last lines and exit code of `e2e:health-gate`.
 *
 * Exit 0: every check passed. Exit 1: any check failed, or the run stopped
 * early. Exit 3: nothing failed, but checks could not be made (NOT RUN), so
 * the run is not a pass and must not read like one. (Exit 2 is the
 * preflight's: the server or the schema is not ready.)
 */
export function healthGateSummary(results: readonly boolean[], notRun: readonly string[], stoppedEarly: boolean): { lines: string[]; exitCode: 0 | 1 | 3 } {
  const failed = results.filter((ok) => !ok).length;
  const lines: string[] = [];
  let exitCode: 0 | 1 | 3;
  if (failed > 0 || stoppedEarly) {
    exitCode = 1;
    lines.push(`\n${failed} of ${results.length} FAILED${stoppedEarly ? " and the run stopped early" : ""}.`);
  } else if (notRun.length > 0) {
    exitCode = 3;
    lines.push(`\n${results.length} passed, ${notRun.length} not run. Throwaway accounts, rows and files removed.`);
  } else {
    exitCode = 0;
    lines.push(`\n${results.length}/${results.length} passed. Throwaway accounts, rows and files removed.`);
  }
  if (notRun.length > 0) lines.push(`${notRun.length} check(s) NOT RUN, so not passed: ${notRun.join("; ")}.`);
  return { lines, exitCode };
}
