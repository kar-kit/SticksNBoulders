import { AUTO_REPLY } from "./copy";
import { escapeHtml, plain } from "./escape";
import { COLOUR, FONT_FILES, MONO, SANS } from "./tokens";
import { wrap } from "./text";

/**
 * The confirmation sent to the person who asked for access.
 *
 * Built for the worst client first and enhanced upward:
 *
 *   - Layout is nested tables with inline styles and bgcolor attributes. Nothing
 *     depends on a <style> block, because Gmail on a non-Google account and
 *     several webmail clients drop it. A ghost table gives Outlook for Windows
 *     its 600px; every other client gets a fluid max-width.
 *   - The hero is an animated GIF with the lettering rendered inside it. Frame 0
 *     is the finished scene, which is all Outlook for Windows ever shows. The
 *     alt text and the live-text heading carry the message with images off.
 *   - Web fonts (Archivo, IBM Plex Mono, from our own domain) and a short
 *     fade-up of the text blocks are in a second <style> block, outside
 *     Outlook's reach. Clients that support them get them; the rest are
 *     already looking at a finished email. Motion is behind
 *     prefers-reduced-motion: no-preference, like the site.
 *   - Dark only, like the product. color-scheme tells Apple Mail and Outlook not
 *     to re-colour it, and every colour is explicit so a client that forces a
 *     scheme has nothing left to guess.
 *
 * Nothing a person typed appears in it. The only variable parts are the asset
 * directory and the reply address, both from configuration and validated there.
 * No tracking pixel, no per-recipient URL, no link to anywhere but a mailto.
 */

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export interface AutoReplyOptions {
  /** Directory the hero and fonts are served from, no trailing slash. `https://www.sticksnboulders.co.uk/email` when sent. */
  assetDir: string;
  /** Where "Reply to this email" points. Already validated (config.ts). */
  replyTo: string;
}

const PREHEADER_FILLER = "&zwnj;&nbsp;".repeat(60);

const p = (style: string) => `margin:0;font-family:${SANS};${style}`;

function statusCard(): string {
  const rows = AUTO_REPLY.status
    .map(({ label, value }, i) => {
      const last = i === AUTO_REPLY.status.length - 1;
      const dot =
        i === 0
          ? `<span aria-hidden="true" style="color:${COLOUR.success};">&#9679;</span>&nbsp;`
          : "";
      return `<tr><td style="padding:16px 20px;${last ? "" : `border-bottom:1px solid ${COLOUR.border};`}background-color:${COLOUR.surface};" bgcolor="${COLOUR.surface}">
<div style="font-family:${MONO};font-size:11px;line-height:16px;letter-spacing:0.12em;text-transform:uppercase;color:${COLOUR.muted2};">${escapeHtml(label)}</div>
<div style="margin-top:4px;font-family:${SANS};font-size:17px;line-height:24px;font-weight:600;color:${COLOUR.foreground};">${dot}${escapeHtml(value)}</div>
</td></tr>`;
    })
    .join("\n");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${COLOUR.surface}" style="width:100%;background-color:${COLOUR.surface};border:1px solid ${COLOUR.border};border-radius:8px;">
${rows}
</table>`;
}

export function renderAutoReply({ assetDir, replyTo }: AutoReplyOptions): RenderedEmail {
  const c = AUTO_REPLY;
  const dir = escapeHtml(assetDir);
  const mailto = `mailto:${escapeHtml(replyTo)}?subject=${encodeURIComponent(c.buttonSubject)}`;
  const cell = (padding: string, extraClass = "") =>
    `<td class="px${extraClass ? ` ${extraClass}` : ""}" style="padding:${padding};background-color:${COLOUR.background};" bgcolor="${COLOUR.background}">`;

  const html = `<!doctype html>
<html lang="en-GB" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no">
<meta name="color-scheme" content="dark only">
<meta name="supported-color-schemes" content="dark">
<title>${escapeHtml(c.subject)}</title>
<!--[if mso]>
<noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript>
<style>* { font-family: Arial, Helvetica, sans-serif !important; }</style>
<![endif]-->
<style>
:root { color-scheme: dark only; supported-color-schemes: dark; }
body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
table, td { mso-table-lspace: 0; mso-table-rspace: 0; }
img { -ms-interpolation-mode: bicubic; border: 0; outline: none; text-decoration: none; }
a[x-apple-data-detectors], u + #body a, #MessageViewBody a { color: inherit !important; text-decoration: none !important; font-size: inherit !important; font-family: inherit !important; font-weight: inherit !important; line-height: inherit !important; }
@media only screen and (max-width: 620px) {
  .px { padding-left: 20px !important; padding-right: 20px !important; }
  .h1 { font-size: 28px !important; line-height: 34px !important; }
}
</style>
<!--[if !mso]><!-->
<style>
@font-face { font-family: 'Archivo'; font-style: normal; font-weight: 400 700; font-display: swap; src: url(${dir}/${FONT_FILES.archivo}) format('woff2'); }
@font-face { font-family: 'IBM Plex Mono'; font-style: normal; font-weight: 500; font-display: swap; src: url(${dir}/${FONT_FILES.plexMono}) format('woff2'); }
@media (prefers-reduced-motion: no-preference) {
  @keyframes ea-rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
  .ea-rise { animation: ea-rise 600ms cubic-bezier(0.2, 0, 0, 1) both; }
  .ea-d1 { animation-delay: 120ms; }
  .ea-d2 { animation-delay: 240ms; }
  .ea-d3 { animation-delay: 360ms; }
  .ea-d4 { animation-delay: 480ms; }
}
</style>
<!--<![endif]-->
</head>
<body id="body" style="margin:0;padding:0;width:100%;background-color:${COLOUR.background};" bgcolor="${COLOUR.background}">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(c.preheader)}${PREHEADER_FILLER}</div>
<div role="article" aria-roledescription="email" aria-label="${escapeHtml(c.subject)}" lang="en-GB">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${COLOUR.background}" style="width:100%;background-color:${COLOUR.background};">
<tr><td align="center" style="padding:24px 12px;background-color:${COLOUR.background};" bgcolor="${COLOUR.background}">
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${COLOUR.background}" style="width:100%;max-width:600px;background-color:${COLOUR.background};border:1px solid ${COLOUR.border};">
<tr><td style="padding:0;line-height:0;font-size:0;background-color:${COLOUR.background};" bgcolor="${COLOUR.background}">
<img src="${dir}/hero.gif" width="600" height="260" alt="${escapeHtml(c.heroAlt)}" style="display:block;width:100%;max-width:600px;height:auto;border:0;font-family:${SANS};font-size:14px;line-height:20px;color:${COLOUR.foreground};">
</td></tr>
<tr>${cell("36px 36px 0 36px", "ea-rise")}
<h1 class="h1" style="${p(`font-size:32px;line-height:38px;font-weight:600;letter-spacing:-0.01em;color:${COLOUR.foreground};`)}">${escapeHtml(c.heading)}</h1>
</td></tr>
<tr>${cell("16px 36px 0 36px", "ea-rise ea-d1")}
<p style="${p(`font-size:16px;line-height:26px;color:${COLOUR.foreground};`)}">${escapeHtml(c.intro)}</p>
</td></tr>
<tr>${cell("24px 36px 0 36px", "ea-rise ea-d2")}
${statusCard()}
</td></tr>
<tr>${cell("24px 36px 0 36px", "ea-rise ea-d3")}
<p style="${p(`font-size:16px;line-height:26px;color:${COLOUR.muted};`)}">${escapeHtml(c.promise)}</p>
</td></tr>
<tr>${cell("16px 36px 0 36px", "ea-rise ea-d3")}
<p style="${p(`font-size:16px;line-height:26px;color:${COLOUR.muted};`)}">${escapeHtml(c.help)}</p>
</td></tr>
<tr>${cell("24px 36px 0 36px", "ea-rise ea-d4")}
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td bgcolor="${COLOUR.accentFill}" style="background-color:${COLOUR.accentFill};border-radius:5px;">
<a href="${mailto}" style="display:inline-block;padding:15px 24px;font-family:${SANS};font-size:16px;line-height:16px;font-weight:700;color:${COLOUR.onAccent};text-decoration:none;border-radius:5px;">${escapeHtml(c.button)}</a>
</td></tr></table>
</td></tr>
<tr>${cell("28px 36px 0 36px", "ea-rise ea-d4")}
<p style="${p(`font-size:16px;line-height:24px;font-weight:600;color:${COLOUR.foreground};`)}">${escapeHtml(c.signoff)}</p>
<p style="${p(`font-size:14px;line-height:20px;color:${COLOUR.muted2};`)}">${escapeHtml(c.signoffRole)}</p>
</td></tr>
<tr>${cell("32px 36px 36px 36px")}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:1px solid ${COLOUR.border};padding:20px 0 0 0;">
<p style="${p(`font-size:13px;line-height:20px;color:${COLOUR.muted2};`)}">${escapeHtml(c.footer)}</p>
<p style="${p(`margin-top:8px;font-size:13px;line-height:20px;color:${COLOUR.muted2};`)}">${escapeHtml(c.identity)}</p>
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

  const text = wrap(
    plain(
      [
        c.heading,
        "",
        c.intro,
        "",
        ...c.status.map(({ label, value }) => `${label}: ${value}`),
        "",
        c.promise,
        "",
        c.help,
        "",
        c.signoff,
        c.signoffRole,
        "",
        "--",
        c.footer,
        c.identity,
        "",
      ].join("\n"),
    ),
  );

  return { subject: c.subject, html, text };
}
