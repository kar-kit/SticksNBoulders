/**
 * Moves an athlete's programme lines from "one load cell listing a value per
 * set" ("67.5% 72.5% 75%", "@7/8/9") to explicit per-set rows, the shape the
 * programme builder writes. Read docs/programs.md, "Per-set rows migration".
 *
 *   npm run programs:per-set -- --athlete <userId>                      # dry run, reads only
 *   npm run programs:per-set -- --athlete <userId> --apply --i-have-a-typed-go
 *   npm run programs:per-set -- --rollback <backup.json> --apply --i-have-a-typed-go
 *
 * The configured project is checked before any client exists: the production
 * project is refused, dry run included, unless --production is also given.
 * Output carries labels and values only, never a name, email or id beyond an
 * 8-character hash.
 */
import { appendFile, mkdir, open, readFile } from "node:fs/promises";
import { ID } from "node-appwrite";
import { adminProgramTables } from "../appwrite/documents/program-admin";
import { createServerClient } from "../appwrite/server-client";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import { runCli, type Files } from "./migrate-per-set-run";

dedupeSdkWarnings();

const files: Files = {
  mkdir: async (dir) => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  },
  writeNew: async (path, content) => {
    // "wx": refuses to overwrite. fsync before returning: the backup must be on disk before any write.
    const handle = await open(path, "wx", 0o600);
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
  },
  append: (path, line) => appendFile(path, line),
  read: async (path) => readFile(path, "utf8").catch(() => null),
};

const code = await runCli(process.argv.slice(2), process.env, {
  makeTables: (config) => adminProgramTables(createServerClient(config)),
  files,
  log: (line) => console.log(line),
  now: () => new Date(),
  newId: () => ID.unique(),
});
process.exit(code);
