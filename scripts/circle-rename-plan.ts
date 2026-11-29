import { athleteIdFromCircle, circleTeamName, isCircleTeamId } from "../appwrite/documents/circle";

/**
 * Renaming circle teams that carry an email address -- the logic of
 * `npm run circles:rename`.
 *
 * Until this branch, /api/circle named a new circle after the athlete's
 * account name, or their email address when they had no name. Every member of
 * a team can read its name, and a linked coach is a member, so an unnamed
 * athlete's email reached their coach. New circles are now named from the
 * athlete id alone (circleTeamName); this brings existing ones into line.
 *
 * Only circle teams (`circle_` ids) whose name contains something shaped like
 * an email are touched. Other teams, `library` included, are never renamed.
 *
 * Idempotent: a renamed team carries no email, so a second run plans nothing.
 * Races: the team is re-read right before the write and skipped if its name
 * changed in between.
 *
 * Pure orchestration over an injected client, tested without a server;
 * scripts/circle-rename.mts wires the real one.
 */

export interface CircleTeam {
  $id: string;
  name: string;
}

export interface CircleRenameClient {
  /** One page of teams in a stable order, after the cursor (a team id) if given. */
  listTeams(cursor: string | null, limit: number): Promise<CircleTeam[]>;
  getTeam(teamId: string): Promise<CircleTeam>;
  updateName(teamId: string, name: string): Promise<unknown>;
}

export interface RenamePlan {
  teamId: string;
  to: string;
}

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;

/** True when the name contains anything shaped like an email address. */
export function looksLikeEmail(name: string): boolean {
  return EMAIL.test(name);
}

/** Every circle team whose name gives away an email, and what it becomes. */
export async function planCircleRenames(client: CircleRenameClient, pageSize = 100): Promise<RenamePlan[]> {
  const plans: RenamePlan[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await client.listTeams(cursor, pageSize);
    if (page.length === 0) break;
    for (const team of page) {
      if (!isCircleTeamId(team.$id) || !looksLikeEmail(team.name)) continue;
      const athleteId = athleteIdFromCircle(team.$id);
      if (!athleteId) continue;
      plans.push({ teamId: team.$id, to: circleTeamName(athleteId) });
    }
    if (page.length < pageSize) break;
    cursor = page[page.length - 1].$id;
  }
  return plans;
}

export interface RenameResult {
  renamed: number;
  changed: number;
  failed: number;
}

export async function applyCircleRenames(
  plans: readonly RenamePlan[],
  client: CircleRenameClient,
  log: (line: string) => void = () => {},
): Promise<RenameResult> {
  const result: RenameResult = { renamed: 0, changed: 0, failed: 0 };
  for (const plan of plans) {
    try {
      const now = await client.getTeam(plan.teamId);
      if (!looksLikeEmail(now.name)) {
        result.changed += 1;
        log(`  skipped ${plan.teamId}: no longer carries an email`);
        continue;
      }
      await client.updateName(plan.teamId, plan.to);
      result.renamed += 1;
    } catch (error) {
      result.failed += 1;
      // The id only, never the old name: it is the email being removed.
      log(`  failed ${plan.teamId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}
