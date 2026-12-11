import type { EmailOutbox } from "@/lib/email/producers/ports";
import { memoryOutbox } from "@/lib/email/producers/memory-outbox";
import { demoAthletes, fixtureSource } from "./fixture-source";
import { formatWeeklyResult, runWeekly } from "./generate";
import type { WeeklySource } from "./source";

/**
 * `npm run email:weekly`, the part that can be tested: argument handling and
 * what is printed. scripts/email-weekly.mts only supplies the real Appwrite.
 *
 *   npm run email:weekly                       dry run against Appwrite (the default)
 *   npm run email:weekly -- --dry-run          the same, said out loud
 *   npm run email:weekly -- --yes              queue the rows (still sends nothing)
 *   npm run email:weekly -- --fixture          dry run against the built-in invented athletes
 *   npm run email:weekly -- --week 2026-12-07  a named London Monday instead of the week now implies
 *   npm run email:weekly -- --now 2026-12-13T18:00:00Z   pretend it is then (dry run only)
 *
 * It prints counts and a week label, never a name or an address, and it never
 * sends anything: its only write is an outbox row, and only with --yes.
 */

export interface Live {
  source: WeeklySource;
  outbox: EmailOutbox;
}

export interface CliDeps {
  argv: readonly string[];
  now: () => Date;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Real Appwrite, or null when this environment has no configuration for it. */
  live: () => Live | null;
}

export async function runWeeklyCli(deps: CliDeps): Promise<number> {
  const flags = new Set(deps.argv.filter((a) => a.startsWith("--")));
  const value = (name: string): string | undefined => {
    const at = deps.argv.indexOf(name);
    return at >= 0 ? deps.argv[at + 1] : undefined;
  };
  const known = new Set(["--dry-run", "--yes", "--fixture", "--week", "--now"]);
  for (const f of flags) {
    if (!known.has(f)) {
      deps.err(`unknown option ${f}`);
      return 2;
    }
  }
  const yes = flags.has("--yes");
  const fixture = flags.has("--fixture");
  if (yes && flags.has("--dry-run")) {
    deps.err("--yes and --dry-run contradict each other");
    return 2;
  }
  if (yes && fixture) {
    deps.err("--fixture never writes: drop --yes");
    return 2;
  }
  if (flags.has("--week") && value("--week") === undefined) {
    deps.err("--week needs a Monday, YYYY-MM-DD");
    return 2;
  }
  let now = deps.now();
  if (flags.has("--now")) {
    const given = new Date(value("--now") ?? "");
    if (Number.isNaN(given.getTime())) {
      deps.err("--now needs an ISO instant, e.g. 2026-12-13T18:00:00Z");
      return 2;
    }
    if (yes) {
      deps.err("--now is for dry runs only: a real run uses the real clock");
      return 2;
    }
    now = given;
  }

  // The invented athletes live in one week, so a fixture run with no date says that week.
  const week = value("--week") ?? (fixture && !flags.has("--now") ? "2026-12-07" : undefined);

  let world: Live;
  if (fixture) {
    deps.out("source: built-in fixture (invented athletes, in memory)");
    world = { source: fixtureSource(demoAthletes()), outbox: memoryOutbox() };
  } else {
    const live = deps.live();
    if (live) {
      deps.out(`source: Appwrite${yes ? "" : " (read only)"}`);
      world = live;
    } else if (!yes) {
      deps.out("source: built-in fixture (no Appwrite configuration in this environment)");
      world = { source: fixtureSource(demoAthletes()), outbox: memoryOutbox() };
    } else {
      deps.err("no Appwrite configuration in this environment: nothing queued");
      return 2;
    }
  }

  try {
    const result = await runWeekly({
      source: world.source,
      outbox: world.outbox,
      now,
      dryRun: !yes,
      week,
      log: (message) => deps.err(message),
    });
    deps.out(formatWeeklyResult(result));
    return result.failed > 0 ? 1 : 0;
  } catch (error) {
    deps.err(`could not run: ${error instanceof Error ? error.message : "unknown error"}`);
    return 2;
  }
}
