import { Account, Client, ID } from "node-appwrite";
import { NextResponse } from "next/server";
import { serverAppwriteConfig } from "@/appwrite/env";
import { createServerClient } from "@/appwrite/server-client";
import { adminProgramTables, runProgramOp } from "@/appwrite/documents/program-admin";
import { afterResponse } from "@/lib/email/producers/after";
import { adminEmailOutbox } from "@/appwrite/documents/email-outbox-producer-admin";
import { emailProducersOn } from "@/lib/email/producers/flag";
import { classifyProgramOp, enqueueProgramUpdate, readProgramFacts } from "@/lib/email/producers/program-events";
import { readProgramOp } from "@/lib/programming/program";

/**
 * Every write to a program: create, edit, reorder, remove a line. Order 19.
 *
 * One endpoint taking one validated op, rather than a route per table, because
 * the checks are identical for all of them and live in program-admin.ts: the
 * caller is whoever the JWT says -- never an id from the body -- and they must
 * be the program's coach, still actively linked to its athlete.
 *
 * No editor calls this yet; the Program Editor screen is blocked on Ruairi.
 * The seed script and the e2e drive it, and it exists now so the boundary is
 * tested before a screen leans on it -- the same call Order 17 made.
 */

export const runtime = "nodejs";

async function callerFrom(request: Request): Promise<string | null> {
  const header = request.headers.get("authorization") ?? "";
  const jwt = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!jwt) return null;

  const config = serverAppwriteConfig();
  try {
    const asCaller = new Client().setEndpoint(config.endpoint).setProject(config.projectId).setJWT(jwt);
    return (await new Account(asCaller).get()).$id;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const callerId = await callerFrom(request);
  if (!callerId) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad-request" }, { status: 400 });
  }

  const config = serverAppwriteConfig();
  try {
    const admin = createServerClient(config);
    const tables = adminProgramTables(admin);

    // Notification email (design 2). Off unless EMAIL_OUTBOX_PRODUCERS=on. The
    // write is judged on the state before it ran, so the facts are read first,
    // and an unreadable state means no email, never a failed write.
    // None of the email half may fail the write or turn its answer into a 500: each step has its own catch.
    const parsed = emailProducersOn() ? readProgramOp(body) : null;
    let facts: Awaited<ReturnType<typeof readProgramFacts>> | null = null;
    if (parsed?.ok) {
      try {
        facts = await readProgramFacts(tables, config.databaseId, parsed.op);
      } catch (error) {
        console.error("[program] email facts unreadable, no email planned", error);
      }
    }

    const result = await runProgramOp(tables, config.databaseId, callerId, body, { newId: () => ID.unique(), now: () => new Date() });

    if (result.status === "ok" && parsed?.ok && facts) {
      try {
        const decision = classifyProgramOp(parsed.op, facts, callerId);
        if ("send" in decision) {
          const outbox = adminEmailOutbox(admin, config.databaseId);
          const log = (message: string, error?: unknown) => (error === undefined ? console.error(message) : console.error(message, error));
          await afterResponse(() => enqueueProgramUpdate(outbox, decision.send, new Date(), log));
        }
      } catch (error) {
        // The write has succeeded. A planning failure is logged and never reaches the caller.
        console.error("[program] email not planned", error);
      }
    }
    switch (result.status) {
      case "invalid":
        return NextResponse.json({ error: "invalid", reason: result.reason }, { status: 400 });
      case "not-found":
        return NextResponse.json({ error: "not-found" }, { status: 404 });
      case "not-allowed":
        return NextResponse.json({ error: "not-allowed" }, { status: 403 });
      case "ok":
        return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
    }
  } catch (error) {
    console.error("[program] write failed", error);
    return NextResponse.json({ error: "failed" }, { status: 500 });
  }
}
