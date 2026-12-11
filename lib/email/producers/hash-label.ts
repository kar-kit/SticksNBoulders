import { createHash } from "node:crypto";

/** A stable 32-hex label for a value that must not be stored as typed (an access code). */
export function hashLabel(namespace: string, value: string): string {
  return createHash("sha256").update(`${namespace}|${value}`).digest("hex").slice(0, 32);
}
