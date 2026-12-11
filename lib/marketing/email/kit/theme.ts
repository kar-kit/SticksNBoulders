import { COLOUR } from "../tokens";
import type { Palette } from "./types";

/**
 * The two palettes a kit email is drawn in. Dark is the product's own
 * (tokens.ts, tested against app/globals.css). Light is for readers whose
 * client does not pass on a dark setting, and it is the default: Gmail and
 * Yahoo ignore prefers-color-scheme, so a template that only worked dark would
 * show them something the designer never saw.
 *
 * The brand accent fill and the text on it are the same in both: a button is a
 * button either way, and the pair is tested for contrast.
 */
export const LIGHT: Palette = {
  page: "#f4f3f1",
  bg: "#ffffff",
  surface: "#f4f3f1",
  border: "#dcdad6",
  text: "#1d1c22",
  muted: "#5d5c62",
  accentText: "#8a5a2b",
  success: "#2d7048",
  bar: "#d9d3ca",
};

export const DARK: Palette = {
  page: "#141318",
  bg: COLOUR.background,
  surface: COLOUR.surface,
  border: COLOUR.border,
  text: COLOUR.foreground,
  muted: COLOUR.muted,
  accentText: COLOUR.accentFill,
  success: COLOUR.success,
  bar: "#4a4750",
};

export const ACCENT_FILL = COLOUR.accentFill;
export const ON_ACCENT = COLOUR.onAccent;

/**
 * The class each palette slot hangs on. Blocks put the class on the element
 * next to its inline light (or dark) colour; the layout's dark stylesheet
 * re-colours by class. A block that uses a palette colour without its class
 * would stay light in dark mode, which the kit's tests catch.
 */
export const CLASS = {
  page: "k-page",
  bg: "k-bg",
  surface: "k-surface",
  border: "k-border",
  text: "k-text",
  muted: "k-muted",
  accentText: "k-accent",
  success: "k-success",
  bar: "k-bar",
} as const;

type Kind = "bg" | "fg" | "line";

const OVERRIDES: ReadonlyArray<readonly [cls: string, value: string, kind: Kind]> = [
  [CLASS.page, DARK.page, "bg"],
  [CLASS.bg, DARK.bg, "bg"],
  [CLASS.surface, DARK.surface, "bg"],
  [CLASS.bar, DARK.bar, "bg"],
  [CLASS.border, DARK.border, "line"],
  [CLASS.text, DARK.text, "fg"],
  [CLASS.muted, DARK.muted, "fg"],
  [CLASS.accentText, DARK.accentText, "fg"],
  [CLASS.success, DARK.success, "fg"],
];

const PROPERTY: Record<Kind, string> = { bg: "background-color", fg: "color", line: "border-color" };

/**
 * The dark overrides for the layout's adaptive stylesheet: one block for
 * clients that pass on prefers-color-scheme (Apple Mail, Outlook apps and
 * Outlook.com, Samsung), one for Outlook.com's own attribute selectors
 * ([data-ogsc] text, [data-ogsb] background). Gmail and Yahoo ignore both and
 * show the light inline colours, which is why light is the default.
 */
export function darkStyles(): string {
  const rule = (prefix: string) => (cls: string, value: string, kind: Kind) => `${prefix}.${cls} { ${PROPERTY[kind]}: ${value} !important; }`;
  const media = OVERRIDES.map(([c, v, k]) => rule("")(c, v, k)).join("\n  ");
  const outlook = OVERRIDES.filter(([, , k]) => k !== "line")
    .map(([c, v, k]) => rule(k === "bg" ? "[data-ogsb] " : "[data-ogsc] ")(c, v, k))
    .join("\n");
  return `@media (prefers-color-scheme: dark) {\n  ${media}\n}\n${outlook}`;
}
