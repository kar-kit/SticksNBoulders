import { escapeHtml as e, plain } from "../escape";
import { MONO, SANS } from "../tokens";
import { APP_IMAGE_CAPTION, APP_IMAGE_DIR, appImage } from "./app-images";
import { escapeLines, safeAssetPath, safeUrl } from "./format";
import { MOTION_DIR, motionBand } from "./motion";
import { ACCENT_FILL, CLASS, ON_ACCENT } from "./theme";
import type { Block, EmailContext, Palette, RenderEnv } from "./types";

/**
 * The reusable pieces of a kit email. Each returns a Block: one table row for
 * the layout's 600px column and its plain-text twin, so a template is a list of
 * blocks and cannot forget the text part.
 *
 * Rules every block keeps (the same ones auto-reply.ts is built on):
 *   - Nested tables, inline styles, bgcolor attributes. No flex, grid, float or
 *     position. Nothing depends on a <style> block to look right in light.
 *   - Every palette colour sits next to its class (theme.ts CLASS), so the
 *     layout's dark stylesheet can re-colour it. Dark-only templates get the
 *     dark palette inline instead.
 *   - Every string a person typed goes through escapeHtml (or escapeLines). A
 *     block never takes HTML.
 *   - Images are slots with alt text. A URL given to a block is https, has no
 *     credentials, and is the same for every recipient: nothing here builds a
 *     per-person link or a tracking pixel.
 */

const sans = `font-family:${SANS};`;
const mono = `font-family:${MONO};`;

const block = (text: string, html: (env: RenderEnv) => string): Block => ({ text, html });

/** One row of the column. `padding` is top, sides, bottom: blocks own their space above, never below. */
function row(p: Palette, padding: string, inner: string): string {
  return `<tr><td class="px ${CLASS.bg}" style="padding:${padding};background-color:${p.bg};" bgcolor="${p.bg}">${inner}</td></tr>`;
}

const label = (p: Palette, text: string, extra = "") =>
  `<div class="${CLASS.muted}" style="${mono}font-size:11px;line-height:16px;letter-spacing:0.12em;text-transform:uppercase;color:${p.muted};${extra}">${e(text)}</div>`;

/** A bordered surface. `fill` makes it as tall as the cell it sits in, so tiles in one row come out level. */
function card(p: Palette, inner: string, fill = false): string {
  return `<table role="presentation" width="100%"${fill ? ' height="100%"' : ""} cellpadding="0" cellspacing="0" border="0" class="${CLASS.surface} ${CLASS.border}" bgcolor="${p.surface}" style="width:100%;${fill ? "height:100%;" : ""}background-color:${p.surface};border:1px solid ${p.border};border-radius:8px;">${inner}</table>`;
}

/** A picture the template points at: a file under the asset directory, or a fixed https address. */
export type ImageRef = { asset: string } | { url: string };

export function resolveImage(ref: ImageRef, ctx: EmailContext): string {
  return "asset" in ref ? `${ctx.assetDir}/${safeAssetPath(ref.asset)}` : safeUrl(ref.url);
}

/** Cut at a word, with three full stops, so a long comment cannot take over the email. */
export function clip(text: string, max: number): string {
  const flat = text.replace(/\r\n?/g, "\n").trim();
  if ([...flat].length <= max) return flat;
  const cut = [...flat].slice(0, max).join("");
  const atWord = cut.lastIndexOf(" ");
  return `${(atWord > max * 0.6 ? cut.slice(0, atWord) : cut).trimEnd()}...`;
}

// --- Text ------------------------------------------------------------------

export function headline(text: string): Block {
  return block(text, ({ p }) =>
    row(p, "28px 36px 0 36px", `<h1 class="h1 ${CLASS.text}" style="margin:0;${sans}font-size:28px;line-height:34px;font-weight:600;letter-spacing:-0.01em;color:${p.text};">${e(text)}</h1>`),
  );
}

export type Tone = "normal" | "muted" | "small";

export function paragraph(text: string, tone: Tone = "normal"): Block {
  return block(text, ({ p }) => {
    const size = tone === "small" ? "font-size:13px;line-height:20px;" : "font-size:16px;line-height:26px;";
    const cls = tone === "normal" ? CLASS.text : CLASS.muted;
    const colour = tone === "normal" ? p.text : p.muted;
    return row(p, "16px 36px 0 36px", `<p class="${cls}" style="margin:0;${sans}${size}color:${colour};">${escapeLines(text)}</p>`);
  });
}

/**
 * A sentence with one bold run in it: `before`, the bold text, `after`. For a
 * line that names a person (the coach), where the name should stand out. The
 * text part is the same words with no markup, because plain text cannot be bold.
 */
export function strongParagraph(options: { before: string; strong: string; after?: string }, tone: Tone = "normal"): Block {
  const after = options.after ?? "";
  return block(`${options.before}${options.strong}${after}`, ({ p }) => {
    const size = tone === "small" ? "font-size:13px;line-height:20px;" : "font-size:16px;line-height:26px;";
    const cls = tone === "normal" ? CLASS.text : CLASS.muted;
    const colour = tone === "normal" ? p.text : p.muted;
    return row(
      p,
      "16px 36px 0 36px",
      `<p class="${cls}" style="margin:0;${sans}${size}color:${colour};">${escapeLines(options.before)}<strong style="font-weight:700;">${escapeLines(options.strong)}</strong>${escapeLines(after)}</p>`,
    );
  });
}

/**
 * A sentence with one link in it: `before`, the link, `after`. For "write to us
 * at an address" lines, where a whole button would shout. The text part spells
 * the address out (a mailto shows only its label, which is the address).
 */
export function linkParagraph(options: { before: string; label: string; href: string; after?: string }, tone: Tone = "normal"): Block {
  const href = safeUrl(options.href);
  const after = options.after ?? "";
  const text = href.startsWith("mailto:") ? `${options.before}${options.label}${after}` : `${options.before}${options.label} (${href})${after}`;
  return block(text, ({ p }) => {
    const cls = tone === "normal" ? CLASS.text : CLASS.muted;
    const colour = tone === "normal" ? p.text : p.muted;
    const size = tone === "small" ? "font-size:13px;line-height:20px;" : "font-size:16px;line-height:26px;";
    return row(
      p,
      "16px 36px 0 36px",
      `<p class="${cls}" style="margin:0;${sans}${size}color:${colour};">${e(options.before)}<a href="${e(href)}" class="${CLASS.accentText}" style="color:${p.accentText};text-decoration:underline;">${e(options.label)}</a>${e(after)}</p>`,
    );
  });
}

export function signoff(name: string, role?: string): Block {
  return block(role ? `${name}\n${role}` : name, ({ p }) =>
    row(
      p,
      "28px 36px 0 36px",
      `<p class="${CLASS.text}" style="margin:0;${sans}font-size:16px;line-height:24px;font-weight:600;color:${p.text};">${e(name)}</p>${
        role ? `<p class="${CLASS.muted}" style="margin:0;${sans}font-size:14px;line-height:20px;color:${p.muted};">${e(role)}</p>` : ""
      }`,
    ),
  );
}

export function spacer(height = 16): Block {
  return block(
    "",
    ({ p }) =>
      `<tr><td class="${CLASS.bg}" height="${height}" style="height:${height}px;line-height:${height}px;font-size:1px;mso-line-height-rule:exactly;background-color:${p.bg};" bgcolor="${p.bg}">&nbsp;</td></tr>`,
  );
}

export function divider(): Block {
  return block("", ({ p }) =>
    row(p, "28px 36px 0 36px", `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="${CLASS.border}" style="border-top:1px solid ${p.border};font-size:1px;line-height:1px;height:1px;mso-line-height-rule:exactly;">&nbsp;</td></tr></table>`),
  );
}

// --- Actions ---------------------------------------------------------------

/** A bulletproof button: a filled table cell with the link inside, so it works with images off and in Outlook (square corners there). */
export function button(options: { label: string; href: string }): Block {
  const href = safeUrl(options.href);
  const line = `${options.label}: ${href}`;
  return block(line.length <= 72 ? line : `${options.label}:\n${href}`, ({ p }) =>
    row(
      p,
      "24px 36px 0 36px",
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${ACCENT_FILL}" style="background-color:${ACCENT_FILL};border-radius:5px;"><a href="${e(href)}" style="display:inline-block;padding:15px 24px;${sans}font-size:16px;line-height:16px;font-weight:700;color:${ON_ACCENT};text-decoration:none;border-radius:5px;">${e(options.label)}</a></td></tr></table>`,
    ),
  );
}

// --- Data ------------------------------------------------------------------

export interface StatTile {
  label: string;
  value: string;
  note?: string;
}

/** Two to four tiles in a row. Four stack on a phone; two and three stay side by side. */
export function statTiles(tiles: readonly StatTile[], options: { stack?: boolean } = {}): Block {
  if (tiles.length < 1 || tiles.length > 4) throw new Error("email kit: statTiles takes one to four tiles");
  const stack = options.stack ?? tiles.length === 4;
  const width = Math.floor(100 / tiles.length);
  const text = tiles.map((t) => `${t.label}: ${t.value}${t.note ? ` (${t.note})` : ""}`).join("\n");
  return block(text, ({ p }) => {
    const cells = tiles
      .map(
        (t, i) =>
          `<td${stack ? ' class="k-stack"' : ""} width="${width}%" valign="top" style="width:${width}%;padding:${i === 0 ? "0" : "0 0 0 8px"};">${card(
            p,
            `<tr><td style="padding:14px;">${label(p, t.label)}<div class="${CLASS.text}" style="margin-top:4px;${sans}font-size:22px;line-height:28px;font-weight:600;color:${p.text};">${e(t.value)}</div>${
              t.note ? `<div class="${CLASS.muted}" style="${sans}font-size:13px;line-height:18px;color:${p.muted};">${e(t.note)}</div>` : ""
            }</td></tr>`,
            true,
          )}</td>`,
      )
      .join("");
    return row(p, "24px 36px 0 36px", `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${cells}</tr></table>`);
  });
}

export interface PrBadge {
  /** "Squat". */
  lift: string;
  /** "180 kg", with the unit. */
  result: string;
  /** "Estimated max 195 kg". */
  note?: string;
}

/** One line per personal record, each with a PR badge. */
export function prBadges(prs: readonly PrBadge[]): Block {
  if (prs.length < 1) throw new Error("email kit: prBadges needs at least one record");
  const text = prs.map((r) => `PR: ${r.lift}, ${r.result}${r.note ? ` (${r.note})` : ""}`).join("\n");
  return block(text, ({ p }) => {
    const rows = prs
      .map(
        (r, i) =>
          `<tr><td class="${CLASS.border}" style="padding:12px 16px;${i < prs.length - 1 ? `border-bottom:1px solid ${p.border};` : ""}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td width="44" valign="middle" style="width:44px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${ACCENT_FILL}" style="background-color:${ACCENT_FILL};border-radius:4px;padding:4px 8px;${mono}font-size:11px;line-height:14px;font-weight:700;letter-spacing:0.08em;color:${ON_ACCENT};">PR</td></tr></table></td>
<td valign="middle" style="padding-left:8px;"><div class="${CLASS.text}" style="${sans}font-size:16px;line-height:22px;font-weight:600;color:${p.text};">${e(r.lift)}, ${e(r.result)}</div>${
            r.note ? `<div class="${CLASS.muted}" style="${sans}font-size:13px;line-height:18px;color:${p.muted};">${e(r.note)}</div>` : ""
          }</td></tr></table></td></tr>`,
      )
      .join("\n");
    return row(p, "24px 36px 0 36px", card(p, rows));
  });
}

export interface SummaryRow {
  label: string;
  value: string;
}

/** Labelled facts in a card, one per line: a code label, a date, a count. */
export function summaryCard(rows: readonly SummaryRow[]): Block {
  if (rows.length < 1) throw new Error("email kit: summaryCard needs at least one row");
  return block(rows.map((r) => `${r.label}: ${r.value}`).join("\n"), ({ p }) =>
    row(
      p,
      "24px 36px 0 36px",
      card(
        p,
        rows
          .map(
            (r, i) =>
              `<tr><td class="${CLASS.border}" style="padding:14px 18px;${i < rows.length - 1 ? `border-bottom:1px solid ${p.border};` : ""}">${label(p, r.label)}<div class="${CLASS.text}" style="margin-top:2px;${sans}font-size:16px;line-height:24px;font-weight:600;color:${p.text};">${e(r.value)}</div></td></tr>`,
          )
          .join("\n"),
      ),
    ),
  );
}

export interface Step {
  title: string;
  body?: string;
}

/** A numbered list: what happens next, how to log a first session. */
export function steps(items: readonly Step[]): Block {
  if (items.length < 1) throw new Error("email kit: steps needs at least one step");
  const text = items.map((s, i) => `${i + 1}. ${s.title}${s.body ? `\n   ${s.body}` : ""}`).join("\n");
  return block(text, ({ p }) => {
    const rows = items
      .map(
        (s, i) =>
          `<tr><td width="36" valign="top" style="width:36px;padding:${i === 0 ? "0" : "16px"} 0 0 0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="28" height="28" align="center" valign="middle" bgcolor="${ACCENT_FILL}" style="width:28px;height:28px;background-color:${ACCENT_FILL};border-radius:14px;${mono}font-size:13px;line-height:28px;font-weight:700;color:${ON_ACCENT};">${i + 1}</td></tr></table></td>
<td valign="top" style="padding:${i === 0 ? "0" : "16px"} 0 0 0;"><div class="${CLASS.text}" style="${sans}font-size:16px;line-height:24px;font-weight:600;color:${p.text};">${e(s.title)}</div>${
            s.body ? `<div class="${CLASS.muted}" style="${sans}font-size:15px;line-height:23px;color:${p.muted};">${e(s.body)}</div>` : ""
          }</td></tr>`,
      )
      .join("\n");
    return row(p, "24px 36px 0 36px", `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table>`);
  });
}

// --- Media -----------------------------------------------------------------

/**
 * A clip: a poster with a play badge over it, the title and a line of detail
 * under it, the whole card pointing at one address.
 *
 * The poster is a background image on the cell, so the play badge sits on it
 * in every client that draws backgrounds, and in the ones that do not (Outlook
 * for Windows, images off) the dark tile and the badge are all there is. The
 * poster is decoration: the title carries the meaning. A poster must be the
 * same address for every recipient and carry no token, because the address is
 * the only thing the template can promise about it. With no poster the tile is
 * plain.
 */
export function clipCard(options: { title: string; meta?: string; href: string; poster?: ImageRef }): Block {
  const href = safeUrl(options.href);
  const text = `${options.title}${options.meta ? `\n${options.meta}` : ""}\nWatch: ${href}`;
  return block(text, (env) => {
    const { p } = env;
    const poster = options.poster ? resolveImage(options.poster, env.ctx) : null;
    const tile = "#141318";
    const bg = poster ? ` background="${e(poster)}"` : "";
    const bgStyle = poster ? `background-image:url(${e(poster)});background-size:cover;background-position:center;` : "";
    return row(
      p,
      "24px 36px 0 36px",
      card(
        p,
        `<tr><td align="center" valign="middle" height="190"${bg} bgcolor="${tile}" style="height:190px;background-color:${tile};${bgStyle}border-radius:8px 8px 0 0;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center"><tr><td width="56" height="56" align="center" valign="middle" bgcolor="${ACCENT_FILL}" style="width:56px;height:56px;background-color:${ACCENT_FILL};border-radius:28px;"><a href="${e(href)}" aria-label="Play clip: ${e(options.title)}" style="display:block;width:56px;height:56px;${sans}font-size:22px;line-height:56px;text-align:center;color:${ON_ACCENT};text-decoration:none;">&#9658;</a></td></tr></table>
</td></tr>
<tr><td style="padding:14px 16px;"><a href="${e(href)}" class="${CLASS.text}" style="${sans}font-size:16px;line-height:22px;font-weight:600;color:${p.text};text-decoration:none;">${e(options.title)}</a>${
          options.meta ? `<div class="${CLASS.muted}" style="${sans}font-size:13px;line-height:18px;color:${p.muted};">${e(options.meta)}</div>` : ""
        }</td></tr>`,
      ),
    );
  });
}

/** A picture in the column, full width. `alt` is required: say what it shows, or pass "" for a picture that only decorates. */
export function image(options: { src: ImageRef; alt: string; width: number; height: number }): Block {
  return block(options.alt ? `[${options.alt}]` : "", (env) =>
    row(
      env.p,
      "24px 36px 0 36px",
      `<img src="${e(resolveImage(options.src, env.ctx))}" width="${options.width}" height="${options.height}" alt="${e(options.alt)}" style="display:block;width:100%;max-width:${options.width}px;height:auto;border:0;${sans}font-size:14px;line-height:20px;color:${env.p.text};">`,
    ),
  );
}

/** A file name from the manifest: letters, digits, dot, hyphen, underscore and the "@" of "@2x". Never a path. */
function appFile(file: string): string {
  if (!/^[A-Za-z0-9._@-]+$/.test(file) || file.startsWith(".")) throw new Error(`email kit: "${file}" is not a safe picture file name`);
  return file;
}

/**
 * A real-app picture from public/email/app, by its manifest name ("app-today"). The
 * real UI over invented data, never a real athlete or clip frame (docs/email-media.md).
 *
 *   - Alt text, size and the 2x file come from the manifest (kit/app-images.ts), not from
 *     the template, so they cannot be mistyped or drift.
 *   - A picture that shows fixture figures always prints the fixed example caption under
 *     it, so nothing in it reads as the recipient's own result. A template cannot turn it off.
 *   - The address is `${ctx.assetDir}/app/<file>`: https, the same for every recipient, no
 *     query and no token. `href` makes the picture a link to one of the template's own
 *     addresses (the same one its button uses).
 *   - The picture is an optional slot. `ctx.appImages === false` leaves the whole row out; with
 *     images off in a client the alt text shows in a bordered tile of the same size. The plain
 *     text never carries it (the facts are all in the text blocks), so a render without it differs
 *     only by this row.
 *   - Dark: the app is dark only, so the picture is the same in both schemes. A 1px border from the
 *     palette's border slot (it re-colours in dark) sets it off from the card in either.
 *
 * One of these per email, and not beside a poster-backed clip card: the kit allows one large
 * picture an email (media.test.ts).
 */
export function appScreenshot(options: { name: string; href?: string }): Block {
  const img = appImage(options.name);
  const href = options.href ? safeUrl(options.href) : null;
  return block("", (env) => {
    if (env.ctx.appImages === false) return "";
    const { p } = env;
    const base = `${env.ctx.assetDir}/${APP_IMAGE_DIR}`;
    const src = `${base}/${appFile(img.file)}`; // assetDir is configuration: absolute when sent, relative in the previews, like resolveImage
    const srcset = img.file2x ? ` srcset="${e(src)} 1x, ${e(`${base}/${appFile(img.file2x)}`)} 2x"` : "";
    const tag = `<img src="${e(src)}"${srcset} width="${img.width}" height="${img.height}" alt="${e(img.alt)}" class="${CLASS.border}" style="display:block;width:100%;max-width:${img.width}px;height:auto;box-sizing:border-box;border:1px solid ${p.border};border-radius:8px;${sans}font-size:14px;line-height:20px;color:${p.text};">`;
    const picture = href ? `<a href="${e(href)}" style="text-decoration:none;">${tag}</a>` : tag;
    const caption = img.showsFigures
      ? `<tr><td align="center" class="${CLASS.muted}" style="padding:8px 0 0 0;${sans}font-size:13px;line-height:18px;color:${p.muted};">${e(APP_IMAGE_CAPTION)}</td></tr>`
      : "";
    return row(
      p,
      "24px 36px 0 36px",
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center"><table role="presentation" width="${img.width}" align="center" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:${img.width}px;"><tr><td>${picture}</td></tr>${caption}</table></td></tr></table>`,
    );
  });
}

// --- Motion ----------------------------------------------------------------

/**
 * The template's animated header band, by its manifest name (the template's own id:
 * `motion({ name: "athlete-welcome" })`). Put it first in `blocks`: it sits directly
 * under the layout's logo and above the headline. One per email.
 *
 * Generic and shape-only: no text, no recipient data, no figure (so nothing in it can
 * disagree with the live words below it). Frame 1 of the GIF is the finished scene, which
 * is all Outlook for Windows shows, and the GIF stops on that frame after its last loop.
 * The alt text is the manifest's. `ctx.animations === false` sends the still PNG of frame 1
 * instead, so no email moves. Nothing in the plain-text part.
 */
export function motion(options: { name: string }): Block {
  const band = motionBand(options.name);
  return block("", (env) => {
    const { p, ctx } = env;
    const file = ctx.animations === false ? band.still : band.gif;
    const src = `${ctx.assetDir}/${MOTION_DIR}/${appFile(file)}`;
    const tag = `<img src="${e(src)}" width="${band.width}" height="${band.height}" alt="${e(band.alt)}" class="${CLASS.border}" style="display:block;width:100%;max-width:${band.width}px;height:auto;box-sizing:border-box;border:1px solid ${p.border};border-radius:8px;${sans}font-size:14px;line-height:20px;color:${p.text};">`;
    return row(p, "24px 36px 0 36px", tag);
  });
}

// --- Conversation ----------------------------------------------------------

/**
 * One comment, as a bubble. The text is clipped (400 characters by default) so
 * a long reply cannot make the email long. Comment text belongs in the body
 * only: never in the subject or the preheader, which show on lock screens.
 */
export function commentBubble(options: { author: string; text: string; when?: string; maxLength?: number }): Block {
  const body = clip(options.text, options.maxLength ?? 400);
  const head = options.when ? `${options.author}, ${options.when}` : options.author;
  const quoted = body
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
  return block(`${head}:\n${quoted}`, ({ p }) =>
    row(
      p,
      "24px 36px 0 36px",
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="${CLASS.surface} ${CLASS.border}" bgcolor="${p.surface}" style="width:100%;background-color:${p.surface};border:1px solid ${p.border};border-radius:4px 14px 14px 14px;"><tr><td style="padding:14px 16px;">${label(p, head)}<div class="${CLASS.text}" style="margin-top:4px;${sans}font-size:16px;line-height:24px;color:${p.text};">${escapeLines(body)}</div></td></tr></table>`,
    ),
  );
}

/**
 * A batch of comments as bubbles, oldest first: the latest `maxShown` (3 by default), each clipped to
 * `maxLength` (280), then "and N more in the app" for the older ones. Blank entries are dropped.
 * Returns no blocks at all for an empty batch, never an empty bubble or "and 0 more".
 * Body only, like `commentBubble`: never feed it into a subject or preheader.
 */
export function commentBubbles(options: { author: string; texts: readonly string[]; maxShown?: number; maxLength?: number }): Block[] {
  const texts = options.texts.filter((t) => typeof t === "string" && t.trim() !== "");
  const maxShown = Math.max(1, options.maxShown ?? 3);
  const shown = texts.slice(-maxShown);
  const older = texts.length - shown.length;
  return [
    ...shown.map((text) => commentBubble({ author: options.author, text, maxLength: options.maxLength ?? 280 })),
    ...(older > 0 ? [paragraph(`and ${older} more in the app`, "muted")] : []),
  ];
}

// --- Charts ----------------------------------------------------------------

export interface WeekDay {
  /** "Mon". */
  label: string;
  value: number;
  /** What prints above the bar. Defaults to the number. */
  display?: string;
  /** Draws this bar in the accent colour. */
  highlight?: boolean;
}

const BAR_AREA = 80;

/**
 * Seven bars, drawn as table cells, so it works with images off and in Outlook.
 * Or pass `image` to use a rendered picture instead (a server-made PNG): the
 * cells are then left out, and the data still goes in the plain-text part and
 * the alt text.
 */
export function weekChart(options: { title?: string; days: readonly WeekDay[]; image?: { src: ImageRef; width: number; height: number } }): Block {
  const { days } = options;
  if (days.length < 2 || days.length > 7) throw new Error("email kit: weekChart takes two to seven days");
  const summary = days.map((d) => `${d.label} ${d.display ?? d.value}`).join(", ");
  const text = `${options.title ? `${options.title}\n` : ""}${summary}`;
  const max = Math.max(...days.map((d) => d.value), 0);
  return block(text, (env) => {
    const { p } = env;
    const heading = options.title ? `<div style="margin:0 0 10px 0;">${label(p, options.title)}</div>` : "";
    if (options.image) {
      return row(
        p,
        "24px 36px 0 36px",
        `${heading}<img src="${e(resolveImage(options.image.src, env.ctx))}" width="${options.image.width}" height="${options.image.height}" alt="${e(summary)}" style="display:block;width:100%;max-width:${options.image.width}px;height:auto;border:0;">`,
      );
    }
    const width = Math.floor(100 / days.length);
    const cols = days
      .map((d) => {
        const h = d.value <= 0 || max <= 0 ? 3 : Math.max(4, Math.round((d.value / max) * BAR_AREA));
        const fill = d.highlight ? `bgcolor="${ACCENT_FILL}" style="background-color:${ACCENT_FILL};` : `class="${CLASS.bar}" bgcolor="${p.bar}" style="background-color:${p.bar};`;
        return `<td width="${width}%" align="center" valign="bottom" style="width:${width}%;padding:0 3px;">
<div class="${CLASS.muted}" style="${mono}font-size:11px;line-height:16px;color:${p.muted};">${e(d.display ?? String(d.value))}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:36px;"><tr><td height="${h}" ${fill}height:${h}px;font-size:1px;line-height:1px;mso-line-height-rule:exactly;border-radius:3px 3px 0 0;">&nbsp;</td></tr></table>
<div class="${CLASS.muted}" style="margin-top:4px;${mono}font-size:11px;line-height:16px;letter-spacing:0.06em;text-transform:uppercase;color:${p.muted};">${e(d.label)}</div>
</td>`;
      })
      .join("\n");
    return row(
      p,
      "24px 36px 0 36px",
      `${heading}<table role="img" aria-label="${e(summary)}" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;"><tr>${cols}</tr></table>`,
    );
  });
}

/** The plain-text part of a list of blocks: their texts, blank-line separated, control characters out. */
export function blocksText(blocks: readonly Block[]): string {
  return plain(
    blocks
      .map((b) => b.text)
      .filter((t) => t !== "")
      .join("\n\n"),
  );
}
