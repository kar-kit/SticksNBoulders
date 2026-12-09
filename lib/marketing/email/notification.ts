import { bandLabel, NOTIFICATION } from "./copy";
import { escapeHtml, plain } from "./escape";
import type { RenderedEmail } from "./auto-reply";
import { MONO, SANS } from "./tokens";
import { wrap } from "./text";

/**
 * The notification to Joey: someone asked for access, and here is everything
 * that was stored about them. Nothing else. No IP address, no user agent, no
 * referrer, no count of other requests, no link into the dashboard (its address
 * is a private tailnet name and does not belong in a mailbox), no image.
 *
 * Plain and functional on purpose. It is for one reader, in his own inbox, so
 * it follows the system's light or dark setting (the one place in either email
 * where a scheme is chosen for the reader), in system fonts, and carries no
 * remote asset of any kind: opening it fetches nothing.
 *
 * Every field comes from a person or from the form, so every field is escaped
 * (escape.ts). The address is shown as text, not a link: it is validated
 * (leads.ts isSafeEmail), but a link adds an attribute to get wrong and the mail
 * client linkifies it anyway.
 */

export interface NotificationLead {
  email: string;
  athletes: string | null;
  source: string;
  createdAt: string;
  consentVersion: string;
}

const LIGHT = { bg: "#ffffff", surface: "#f4f3f1", border: "#dcdad6", text: "#1d1c22", muted: "#5d5c62" };
const DARK = { bg: "#1d1c22", surface: "#26252c", border: "#3a3840", text: "#f2f1ef", muted: "#a5a4a9" };

/** "9 Dec 2026, 18:42 UK time", from an ISO instant. The instant itself is printed under it. */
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

export function renderNotification(lead: NotificationLead): RenderedEmail {
  const c = NOTIFICATION;
  const rows: Array<[string, string, string?]> = [
    ["Email", lead.email],
    ["Athletes coached", bandLabel(lead.athletes)],
    ["Form", lead.source],
    ["Received", ukTime(lead.createdAt), lead.createdAt],
    ["Consent wording", `Version ${lead.consentVersion}`],
  ];

  const tableRows = rows
    .map(
      ([label, value, sub]) => `<tr>
<td class="label" style="padding:12px 16px;border-bottom:1px solid ${LIGHT.border};width:38%;vertical-align:top;font-family:${MONO};font-size:11px;line-height:18px;letter-spacing:0.08em;text-transform:uppercase;color:${LIGHT.muted};">${escapeHtml(label)}</td>
<td class="value" style="padding:12px 16px;border-bottom:1px solid ${LIGHT.border};vertical-align:top;font-family:${SANS};font-size:16px;line-height:22px;color:${LIGHT.text};word-break:break-word;">${escapeHtml(value)}${sub ? `<div style="font-family:${MONO};font-size:12px;line-height:18px;color:${LIGHT.muted};">${escapeHtml(sub)}</div>` : ""}</td>
</tr>`,
    )
    .join("\n");

  const html = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(c.subject)}</title>
<style>
:root { color-scheme: light dark; supported-color-schemes: light dark; }
@media (prefers-color-scheme: dark) {
  body, .page { background-color: ${DARK.bg} !important; }
  .card { background-color: ${DARK.surface} !important; border-color: ${DARK.border} !important; }
  .label { color: ${DARK.muted} !important; border-color: ${DARK.border} !important; }
  .value { color: ${DARK.text} !important; border-color: ${DARK.border} !important; }
  .value div { color: ${DARK.muted} !important; }
  .h1, .lead { color: ${DARK.text} !important; }
  .note { color: ${DARK.muted} !important; }
}
@media only screen and (max-width: 520px) {
  .label, .value { display: block !important; width: 100% !important; box-sizing: border-box; }
  .label { padding-bottom: 0 !important; border-bottom: 0 !important; }
}
</style>
</head>
<body class="page" style="margin:0;padding:0;width:100%;background-color:${LIGHT.bg};" bgcolor="${LIGHT.bg}">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(c.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="page" bgcolor="${LIGHT.bg}" style="width:100%;background-color:${LIGHT.bg};">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;">
<tr><td style="padding:0 0 16px 0;">
<h1 class="h1" style="margin:0;font-family:${SANS};font-size:22px;line-height:28px;font-weight:600;color:${LIGHT.text};">${escapeHtml(c.heading)}</h1>
<p class="lead" style="margin:8px 0 0;font-family:${SANS};font-size:16px;line-height:24px;color:${LIGHT.text};">${escapeHtml(c.intro)}</p>
</td></tr>
<tr><td>
<table role="presentation" class="card" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${LIGHT.surface}" style="width:100%;background-color:${LIGHT.surface};border:1px solid ${LIGHT.border};border-radius:8px;">
${tableRows}
</table>
</td></tr>
<tr><td style="padding:16px 0 0 0;">
<p class="note" style="margin:0;font-family:${SANS};font-size:13px;line-height:20px;color:${LIGHT.muted};">${escapeHtml(c.footer)}</p>
</td></tr>
</table>
</td></tr>
</table>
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
        ...rows.map(([label, value, sub]) => `${label}: ${value}${sub ? ` (${sub})` : ""}`),
        "",
        c.footer,
        "",
      ].join("\n"),
    ),
  );

  return { subject: c.subject, html, text };
}
