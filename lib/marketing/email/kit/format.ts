import { escapeHtml, headerValue } from "../escape";

/** "9 Dec 2026, 18:42 UK time", from an ISO instant. "Unknown time" for one it cannot read. */
export function ukTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown time";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("day")} ${get("month")} ${get("year")}, ${get("hour")}:${get("minute")} UK time`;
}

/** "9 Dec 2026", the UK calendar day of an ISO instant. "Unknown date" for one it cannot read. */
export function ukDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", year: "numeric" }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("day")} ${get("month")} ${get("year")}`;
}

/**
 * The part of a display name an email greets by: the first word, one line, no
 * angle brackets, at most 40 characters. The caller supplies the fallback
 * ("there", "A new athlete") for a name that is empty once cleaned. Escaping is
 * still the block's job; this only keeps a long or odd name from running over
 * the layout.
 */
export function firstName(name: string | null | undefined, fallback: string): string {
  const first = headerValue(name ?? "").split(" ")[0] ?? "";
  const cut = [...first].slice(0, 40).join("");
  return cut === "" ? fallback : cut;
}

/**
 * A subject line: one line, no control characters or angle brackets, at most
 * 100 characters. Build it from fixed words and, at most, a first name.
 * Never put a comment, a sick-day note or a bodyweight in one: subjects show in
 * lock-screen previews, notification banners and other people's screens.
 */
export function subjectLine(subject: string): string {
  const clean = headerValue(subject);
  return [...clean].length <= 100 ? clean : `${[...clean].slice(0, 97).join("").trimEnd()}...`;
}

/**
 * A link or image address from code, not from a person: https or mailto, no
 * credentials, nothing that could break out of an attribute or run script.
 * Throws, because a bad one is a bug in a template, caught by its test, not a
 * runtime condition to render around.
 */
export function safeUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`email kit: "${value}" is not an absolute URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "mailto:") throw new Error(`email kit: ${url.protocol} links are not allowed`);
  if (url.username || url.password) throw new Error("email kit: a URL with credentials is not allowed");
  if (/[\s"'<>`\\]/.test(value)) throw new Error("email kit: a URL with whitespace, quotes or angle brackets is not allowed");
  return value;
}

/** A path under the asset directory: segments of letters, digits, dot, hyphen and underscore. No traversal. */
export function safeAssetPath(value: string): string {
  if (!/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(value) || value.split("/").includes("..")) throw new Error(`email kit: "${value}" is not a safe asset path`);
  return value;
}

/** Text for a multi-line value: escaped, with line breaks as <br>. */
export function escapeLines(value: string): string {
  return escapeHtml(value.replace(/\r\n?/g, "\n")).replace(/\n/g, "<br>");
}

/** A file name from a generated manifest: letters, digits, dot, hyphen, underscore and the "@" of "@2x". Never a path. */
export function safeFileName(file: string): string {
  if (!/^[A-Za-z0-9._@-]+$/.test(file) || file.startsWith(".")) throw new Error(`email kit: "${file}" is not a safe picture file name`);
  return file;
}
