/**
 * The brand, as an email can carry it: hex values and font stacks, copied from
 * app/globals.css (dark only, "no light variant and there will not be one").
 * Email has no custom properties and no Tailwind, so the tokens are restated
 * here and tested against the stylesheet (templates.test.ts reads globals.css).
 */

export const COLOUR = {
  background: "#1d1c22",
  surface: "#26252c",
  border: "#3a3840",
  foreground: "#f2f1ef",
  muted: "#a5a4a9",
  muted2: "#96969b",
  accentFill: "#bc8c5e",
  onAccent: "#1d1c22",
  success: "#6fa787",
} as const;

/**
 * Archivo and IBM Plex Mono first, because Apple Mail (and a few others) load
 * them from our own domain. Everything else falls through to the system face
 * that sits closest: Helvetica Neue, Helvetica, Arial for the sans, the
 * platform's monospace for the labels.
 */
export const SANS = "'Archivo','Helvetica Neue',Helvetica,Arial,sans-serif";
export const MONO = "'IBM Plex Mono',ui-monospace,'SF Mono',Menlo,Consolas,'Courier New',monospace";

/** The two web-font files, relative to the assets directory. */
export const FONT_FILES = { archivo: "fonts/archivo-var.woff2", plexMono: "fonts/plexmono-500.woff2" } as const;
