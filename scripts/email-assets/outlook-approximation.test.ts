// @vitest-environment node
import { describe, expect, it } from "vitest";
import { renderAutoReply } from "@/lib/marketing/email/auto-reply";
import { outlookWindowsApproximation } from "./outlook-approximation";

const mail = renderAutoReply({ assetDir: "assets", replyTo: "hello@example.com" });

describe("the Outlook for Windows approximation", () => {
  const out = outlookWindowsApproximation(mail.html);

  it("drops the web fonts and the fade-up, which Outlook never reads", () => {
    expect(mail.html).toContain("@font-face");
    expect(mail.html).toContain("@keyframes");
    expect(out).not.toContain("@font-face");
    expect(out).not.toContain("@keyframes");
  });

  it("shows the still first frame instead of the animation", () => {
    expect(mail.html).toContain("assets/hero.gif");
    expect(out).not.toContain("hero.gif");
    expect(out).toContain("assets/hero-frame0.png");
  });

  it("forces Arial and square corners", () => {
    expect(out).toMatch(/font-family: Arial[^}]*border-radius: 0/);
  });

  it("leaves the content and layout alone", () => {
    expect(out).toContain("You are on the list");
    expect(out.match(/<table\b/g)?.length).toBe(mail.html.match(/<table\b/g)?.length);
  });
});
