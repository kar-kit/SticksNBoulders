import { LEGAL } from "../../config";
import { escapeHtml, plain } from "../escape";
import { FONT_FILES, MONO, SANS } from "../tokens";
import { wrap } from "../text";
import { blocksText } from "./blocks";
import { BRAND_DIR, BRAND_MARK, BRAND_NAME } from "./brand";
import { safeUrl, subjectLine } from "./format";
import { CLASS, DARK, LIGHT, darkStyles } from "./theme";
import type { Block, EmailContext, RenderedEmail } from "./types";

/**
 * The shell every kit email sits in: preheader, a logo header (the app's own mark, linked to the site, with the name beside it), the
 * template's blocks, and a footer with the reason the person is getting it and
 * the controller's details. A "Manage email notifications" line sits between
 * them (MANAGE_NOTIFICATIONS_LIVE, below), pointing at the settings page in the app.
 *
 * Built for the worst client first, like auto-reply.ts: nested tables with
 * inline styles and bgcolor attributes, a ghost table so Outlook for Windows
 * gets its 600px, a fluid max-width everywhere else, no <style> dependence for
 * the light design. Two schemes:
 *
 *   "adaptive"  light inline, dark by class override in a <style> block for
 *               clients that pass on prefers-color-scheme (and Outlook.com's
 *               attribute selectors). Gmail and Yahoo show the light design.
 *   "dark"      the product's own look, dark inline, told not to be re-coloured.
 *
 * No tracking pixel, no per-recipient URL, no script. The asset requests an email
 * can make (the web fonts, and the app pictures and animations a template may use)
 * are each one address, the same for everyone.
 */

export type LayoutScheme = "adaptive" | "dark";

export interface LayoutOptions {
  subject: string;
  /** The hidden line after the subject in the inbox. Fixed words and, at most, a first name. */
  preheader: string;
  scheme: LayoutScheme;
  ctx: EmailContext;
  blocks: readonly Block[];
  /** Why this person is getting it, one sentence, shown first in the footer. */
  reason?: string;
  /**
   * The manage line. A template may leave it out (an email that is not a
   * notification). It never renders while MANAGE_NOTIFICATIONS_LIVE is false,
   * whatever this says.
   */
  manage?: boolean;
  /**
   * Test seam for the kit switch. Production code never passes it, and
   * defineBlockEmail does not forward it. It exists so a test can show what the
   * switch does either way.
   */
  manageLive?: boolean;
  /** Load Archivo and IBM Plex Mono from the asset directory. On by default; the fallback stacks cover a client that cannot. */
  webFonts?: boolean;
}

/**
 * The kit-level switch for the footer's manage line. ON.
 *
 * It was off while the line promised a control that did not exist (council
 * finding, Mackey 1, Wendy 1 and 2). It is on now because the control does: the
 * Email section in Me, on its own page at MANAGE_PATH, backed by `email_prefs`
 * and `/api/email-prefs` (docs/email-notifications.md), and every notification
 * email carries a signed one-click unsubscribe in its headers (kit/headers.ts,
 * `/unsubscribe`). Turning it off again hides the line from every email at once.
 *
 * Both halves hold until schema v34 is applied and the unsubscribe secret is
 * set: no email sends before then (the flusher's live switch is off), so the line
 * is not seen by anyone while it could not work.
 */
export const MANAGE_NOTIFICATIONS_LIVE = true;

/**
 * Where the manage line goes: the Email page in the app (`app/(athlete)/me/email`).
 * No query and no fragment, and the same address for every recipient: an email
 * that has to be opened by a signed-in person needs no token in the link. The
 * app sends a signed-out visitor to sign in first.
 */
export const MANAGE_PATH = "/me/email";

const PREHEADER_FILLER = "&zwnj;&nbsp;".repeat(60);

/** The controller line, from the same constant the legal pages print. */
export function controllerLine(): string {
  const name = LEGAL.entityName ?? "Sticks N Boulders";
  const address = LEGAL.address ? ` ${LEGAL.address}.` : "";
  const ico = LEGAL.icoNumber && LEGAL.icoNumber !== "pending" ? ` ICO registration ${LEGAL.icoNumber}.` : "";
  return `${name}.${address}${ico}`;
}

export function renderEmail(options: LayoutOptions): RenderedEmail {
  const { ctx, scheme } = options;
  const p = scheme === "dark" ? DARK : LIGHT;
  const subject = subjectLine(options.subject);
  const dir = escapeHtml(ctx.assetDir);
  const manageHref = safeUrl(`${ctx.appUrl}${MANAGE_PATH}`);
  const showManage = (options.manageLive ?? MANAGE_NOTIFICATIONS_LIVE) && (options.manage ?? true);
  const identity = controllerLine();
  const adaptive = scheme === "adaptive";

  const colourMeta = adaptive
    ? `<meta name="color-scheme" content="light dark">\n<meta name="supported-color-schemes" content="light dark">`
    : `<meta name="color-scheme" content="dark only">\n<meta name="supported-color-schemes" content="dark">`;
  const rootScheme = adaptive ? "light dark" : "dark only";
  const fonts =
    options.webFonts === false
      ? ""
      : `<!--[if !mso]><!-->
<style>
@font-face { font-family: 'Archivo'; font-style: normal; font-weight: 400 700; font-display: swap; src: url(${dir}/${FONT_FILES.archivo}) format('woff2'); }
@font-face { font-family: 'IBM Plex Mono'; font-style: normal; font-weight: 500; font-display: swap; src: url(${dir}/${FONT_FILES.plexMono}) format('woff2'); }
</style>
<!--<![endif]-->`;

  const env = { p, ctx };
  const body = options.blocks.map((b) => b.html(env)).join("\n");

  const footerParagraph = (inner: string, top: string) =>
    `<p class="${CLASS.muted}" style="margin:${top} 0 0 0;font-family:${SANS};font-size:13px;line-height:20px;color:${p.muted};">${inner}</p>`;
  const footer = [
    options.reason ? footerParagraph(escapeHtml(options.reason), "0") : "",
    showManage
      ? footerParagraph(`You can change which emails you get in the app. <a href="${escapeHtml(manageHref)}" class="${CLASS.accentText}" style="color:${p.accentText};text-decoration:underline;">Manage email notifications</a>`, options.reason ? "8px" : "0")
      : "",
    footerParagraph(escapeHtml(identity), options.reason || showManage ? "8px" : "0"),
  ]
    .filter((s) => s !== "")
    .join("\n");

  // The header: the app's own mark, top left, linked to the site root (same address for everyone), then
  // the name as live text. The mark's alt says the name, so the text beside it is hidden from screen readers.
  const home = safeUrl(`${ctx.appUrl}/`);
  const logoSrc = `${dir}/${BRAND_DIR}/${BRAND_MARK.file}`;
  const logoSrc2x = `${dir}/${BRAND_DIR}/${BRAND_MARK.file2x}`;
  const logoHeader = `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle" width="${BRAND_MARK.width}" style="width:${BRAND_MARK.width}px;"><a href="${escapeHtml(home)}" style="text-decoration:none;"><img src="${logoSrc}" srcset="${logoSrc} 1x, ${logoSrc2x} 2x" width="${BRAND_MARK.width}" height="${BRAND_MARK.height}" alt="${escapeHtml(BRAND_MARK.alt)}" style="display:block;width:${BRAND_MARK.width}px;height:${BRAND_MARK.height}px;border:0;outline:none;text-decoration:none;font-family:${MONO};font-size:12px;line-height:16px;color:${p.text};"></a></td>
<td valign="middle" class="${CLASS.text}" aria-hidden="true" style="padding-left:12px;font-family:${MONO};font-size:12px;line-height:16px;letter-spacing:0.14em;text-transform:uppercase;color:${p.text};">${escapeHtml(BRAND_NAME)}</td>
</tr></table>`;

  const html = `<!doctype html>
<html lang="en-GB" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no">
${colourMeta}
<title>${escapeHtml(subject)}</title>
<!--[if mso]>
<noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript>
<style>* { font-family: Arial, Helvetica, sans-serif !important; }</style>
<![endif]-->
<style>
:root { color-scheme: ${rootScheme}; supported-color-schemes: ${adaptive ? "light dark" : "dark"}; }
body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
table, td { mso-table-lspace: 0; mso-table-rspace: 0; }
img { -ms-interpolation-mode: bicubic; border: 0; outline: none; text-decoration: none; }
a[x-apple-data-detectors], u + #body a, #MessageViewBody a { color: inherit !important; text-decoration: none !important; font-size: inherit !important; font-family: inherit !important; font-weight: inherit !important; line-height: inherit !important; }
@media only screen and (max-width: 620px) {
  .px { padding-left: 20px !important; padding-right: 20px !important; }
  .h1 { font-size: 24px !important; line-height: 30px !important; }
  .k-stack { display: block !important; width: 100% !important; box-sizing: border-box; padding: 0 0 8px 0 !important; }
}
${adaptive ? darkStyles() : ""}
</style>
${fonts}
</head>
<body id="body" class="${CLASS.page}" style="margin:0;padding:0;width:100%;background-color:${p.page};" bgcolor="${p.page}">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(options.preheader)}${PREHEADER_FILLER}</div>
<div role="article" aria-roledescription="email" aria-label="${escapeHtml(subject)}" lang="en-GB">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="${CLASS.page}" bgcolor="${p.page}" style="width:100%;background-color:${p.page};">
<tr><td align="center" class="${CLASS.page}" style="padding:24px 12px;background-color:${p.page};" bgcolor="${p.page}">
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="${CLASS.bg} ${CLASS.border}" bgcolor="${p.bg}" style="width:100%;max-width:600px;background-color:${p.bg};border:1px solid ${p.border};border-radius:8px;">
<tr><td class="px ${CLASS.bg}" style="padding:24px 36px 0 36px;background-color:${p.bg};" bgcolor="${p.bg}">
${logoHeader}
</td></tr>
${body}
<tr><td class="px ${CLASS.bg}" style="padding:32px 36px 32px 36px;background-color:${p.bg};" bgcolor="${p.bg}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="${CLASS.border}" style="border-top:1px solid ${p.border};padding:20px 0 0 0;">
${footer}
</td></tr></table>
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</div>
</body>
</html>
`;

  const footerText = [
    "--",
    ...(options.reason ? [options.reason] : []),
    ...(showManage ? [`Manage email notifications: ${manageHref}`] : []),
    identity,
  ].join("\n");
  const text = wrap(plain(`${BRAND_NAME}\n\n${blocksText(options.blocks)}\n\n${footerText}\n`).replace(/\r\n?/g, "\n"));

  return { subject, html, text };
}
