/**
 * A rough stand-in for how Outlook for Windows (the Word engine) treats the
 * auto-reply, for the preview folder only. It is an approximation done in
 * Chromium, NOT Outlook: it removes what that client is known not to read and
 * swaps in the still first frame. It cannot reproduce Word's own layout
 * quirks, so the real thing still needs one look in a real Outlook.
 *
 * What it applies, and the basis (caniemail.com data, 2026-09-16):
 *   - the `<!--[if !mso]>` block (web fonts, fade-up) is dropped, because
 *     Outlook skips everything inside that conditional;
 *   - the hero is the finished first frame (GIF animation is not supported);
 *   - Arial everywhere, which the template's own `<!--[if mso]>` rule sets;
 *   - square corners (border-radius is not supported).
 */
export function outlookWindowsApproximation(html: string, stillName = "hero-frame0.png"): string {
  const withoutEnhancements = html.replace(/<!--\[if !mso\]><!-->[\s\S]*?<!--<!\[endif\]-->/, "");
  const still = withoutEnhancements.replaceAll("hero.gif", stillName);
  return still.replace(
    "</head>",
    `<style>* { font-family: Arial, Helvetica, sans-serif !important; border-radius: 0 !important; }</style>\n</head>`,
  );
}
