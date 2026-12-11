import type { RenderedEmail } from "../auto-reply";

export type { RenderedEmail };

export type Scheme = "light" | "dark";

/** Who a template is for. Groups the dashboard list; the order here is the order shown. */
export type Audience = "athlete" | "coach" | "prospect" | "owner";

export const AUDIENCES: ReadonlyArray<{ id: Audience; label: string }> = [
  { id: "athlete", label: "Athletes" },
  { id: "coach", label: "Coaches" },
  { id: "prospect", label: "Early-access requests" },
  { id: "owner", label: "Joey (internal)" },
];

/** What a render needs from outside. Both values come from configuration, never from a person. */
export interface EmailContext {
  /** Where the fonts and shared images are served from, no trailing slash. `https://www.sticksnboulders.co.uk/email` when sent. */
  assetDir: string;
  /** The app origin that buttons (and, once it is switched on, the manage-notifications link) point at, no trailing slash. */
  appUrl: string;
  /**
   * Draw the real-app pictures (`appScreenshot`). On unless false. Set it false for a
   * send where `${assetDir}/app/` is not deployed yet: every email then renders
   * without its picture, and nothing else changes (the plain-text part never carries one).
   */
  appImages?: boolean;
  /**
   * Draw the animated header band (`motion`) as a GIF. On unless false. Set it false to drop every
   * animation: the band is then its first frame as a still PNG (the same picture Outlook for Windows
   * shows of the GIF), so the design is whole and nothing moves.
   */
  animations?: boolean;
}

/** Colours for one scheme. Every value is a six-digit hex, because email has no custom properties. */
export interface Palette {
  /** Behind the card. */
  page: string;
  /** The card itself. */
  bg: string;
  /** Tiles, bubbles and cards inside the card. */
  surface: string;
  border: string;
  text: string;
  muted: string;
  /** Links and small accents in text. Darker than the fill in light, so it clears 4.5:1 on white. */
  accentText: string;
  success: string;
  /** A chart bar that is not the highlight. */
  bar: string;
}

/** What a block needs at the moment the layout turns it into HTML. */
export interface RenderEnv {
  p: Palette;
  ctx: EmailContext;
}

/**
 * One piece of an email. `html` is a table row (a `<tr>` for the layout's
 * column), `text` is its plain-text twin, so a block cannot exist without both.
 */
export interface Block {
  html(env: RenderEnv): string;
  text: string;
}

/** A named set of sample data. The first sample of a template is the one the dashboard opens on. */
export interface Sample<D> {
  /** Lowercase letters, digits and hyphens: it is part of a dashboard URL. */
  id: string;
  label: string;
  data: D;
}

export interface EmailTemplate<D> {
  /** Lowercase letters, digits and hyphens, starting with a letter. Part of a dashboard URL. */
  id: string;
  title: string;
  audience: Audience;
  /** Who gets it, in words, for the dashboard. */
  sentTo: string;
  /** The schemes the template has a design for: ["light", "dark"] adapts to the reader, ["dark"] is dark only. */
  schemes: readonly Scheme[];
  /** One or two sentences for the dashboard: what is special about this email. */
  note: string;
  /** The hidden line a client shows after the subject. Must be what `render` puts in the page (the registry test checks). */
  preheader(data: D): string;
  samples: readonly [Sample<D>, ...Sample<D>[]];
  render(data: D, ctx: EmailContext): RenderedEmail;
}

/** A template with its data type erased, which is what the registry and the dashboard hold. */
export interface AnyEmailTemplate {
  id: string;
  title: string;
  audience: Audience;
  sentTo: string;
  schemes: readonly Scheme[];
  note: string;
  preheader(data: unknown): string;
  samples: readonly [Sample<unknown>, ...Sample<unknown>[]];
  render(data: unknown, ctx: EmailContext): RenderedEmail;
}

const ID = /^[a-z][a-z0-9-]*$/;

/** The one place a template's data type is erased. Checks the shape rules a URL or a test would trip over later. */
export function defineEmail<D>(template: EmailTemplate<D>): AnyEmailTemplate {
  if (!ID.test(template.id)) throw new Error(`email template id "${template.id}" must be lowercase letters, digits and hyphens`);
  const seen = new Set<string>();
  for (const s of template.samples) {
    if (!ID.test(s.id) || seen.has(s.id)) throw new Error(`email template "${template.id}": sample id "${s.id}" is invalid or repeated`);
    seen.add(s.id);
  }
  if (template.schemes.length === 0) throw new Error(`email template "${template.id}" declares no scheme`);
  return template as unknown as AnyEmailTemplate;
}
