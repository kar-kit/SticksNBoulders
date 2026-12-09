/**
 * Escaping for the two emails. Every string that came from a person (today: the
 * address, and the athlete band and form name, which the parser has already
 * narrowed) passes through here before it reaches HTML, an attribute, a plain
 * text part or a header. The templates call nothing else to put data in a page.
 */

// Control characters other than tab and newline. They have no business in an
// email body, and in a header value they are how a second header is smuggled in.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/g;

const HTML_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "`": "&#96;",
};

/** Text for an HTML element or a quoted attribute. Escapes the five characters that matter, plus the backtick old IE read as a quote. */
export function escapeHtml(value: string): string {
  return value.replace(CONTROL, "").replace(/[&<>"'`]/g, (c) => HTML_ENTITIES[c]);
}

/** Text for the plain-text part: control characters out, nothing else touched. */
export function plain(value: string): string {
  return value.replace(CONTROL, "");
}

/**
 * A value that is going into a header (a subject, a name): one line, no control
 * characters, no angle brackets. Not a validator for an address, which has its
 * own (leads.ts isSafeEmail).
 */
export function headerValue(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(CONTROL, "").replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
}

/** True when a string contains a character that could end a header line. */
export function hasLineBreak(value: string): boolean {
  return /[\r\n\u2028\u2029]/.test(value);
}
