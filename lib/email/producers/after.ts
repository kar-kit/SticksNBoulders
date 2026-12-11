import { after } from "next/server";

/**
 * Runs `task` once the response has gone, so queuing an email adds nothing to
 * the request's latency. `after()` only works inside a request scope; anywhere
 * else (a unit test, a script) it throws, and the task then runs inline and is
 * awaited, which keeps those callers deterministic.
 *
 * The task must handle its own errors: nothing here observes a rejection.
 */
export async function afterResponse(task: () => Promise<void>): Promise<void> {
  try {
    after(task);
  } catch {
    await task();
  }
}
