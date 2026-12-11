import { escapeHtml } from "@/lib/marketing/email/escape";
import { TARGET_PHRASE, type PrefTarget } from "./prefs";
import { MANAGE_PATH } from "@/lib/marketing/email/kit/layout";

/**
 * The pages /unsubscribe answers with. Plain HTML, no script, no remote file,
 * no cookie: the page is opened from a link in an email, often by a person who
 * is not signed in, and a mail scanner may open it first.
 *
 * GET shows `confirmPage` and changes nothing (scanners prefetch links). Only a
 * POST writes. Copy is plain and British, no marketing, no dashes.
 */

const STYLE = `
:root{color-scheme:light dark}
body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:#f4f4f1;color:#16181b}
main{max-width:30rem;margin:0 auto;padding:2.5rem 1.25rem}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 .75rem}
p{margin:0 0 1rem}
.muted{color:#5b6068;font-size:.9rem}
button{font:inherit;font-weight:600;background:#16181b;color:#fff;border:0;border-radius:.5rem;padding:.75rem 1.25rem;cursor:pointer}
a{color:#0a5bd3}
@media (prefers-color-scheme:dark){body{background:#111315;color:#f1f1ee}.muted{color:#a2a7ae}button{background:#f1f1ee;color:#111315}a{color:#7db0ff}}
`;

function shell(title: string, body: string): string {
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
<p class="muted">Sticks N Boulders</p>
</main>
</body>
</html>
`;
}

const manageLink = `<a href="${escapeHtml(MANAGE_PATH)}">Manage all your email settings in the app</a>`;

/** What a valid link shows on GET: a button, and nothing written. `action` is the same address, token included. */
export function confirmPage(target: PrefTarget, action: string): string {
  return shell(
    "Stop these emails?",
    `<h1>Stop these emails?</h1>
<p>You are about to stop ${escapeHtml(TARGET_PHRASE[target])}.</p>
<form method="post" action="${escapeHtml(action)}">
<button type="submit">Stop these emails</button>
</form>
<p class="muted">Nothing changes until you press the button. ${manageLink}.</p>`,
  );
}

/** After a POST. `already` is a switch that was off before this request, so nothing was written. */
export function donePage(target: PrefTarget, already: boolean): string {
  return shell(
    "Done",
    `<h1>${already ? "Already off" : "Done"}</h1>
<p>${already ? "These emails were already switched off." : `You will not get ${escapeHtml(TARGET_PHRASE[target])} any more.`}</p>
<p class="muted">You can change this at any time in the app, under Me, then Email. ${manageLink}.</p>`,
  );
}

/** A link that is malformed, tampered with, expired or for a key we no longer hold. All read the same to the visitor. */
export function invalidPage(): string {
  return shell(
    "This link does not work",
    `<h1>This link does not work</h1>
<p>It may have expired, or it may have been cut off when it was copied. Nothing has been changed.</p>
<p>You can switch emails off yourself in the app, under Me, then Email. ${manageLink}.</p>`,
  );
}

/** Schema v34 not applied, or the signing key not set. */
export function unavailablePage(): string {
  return shell(
    "Try again later",
    `<h1>We could not do that just now</h1>
<p>Nothing has been changed. Please try again later, or switch emails off in the app, under Me, then Email. ${manageLink}.</p>`,
  );
}
