import { redirect } from "next/navigation";

export const metadata = { title: "Email notifications - Sticks N Boulders" };

/**
 * The address every email's "Manage email notifications" line points at
 * (lib/marketing/email/kit/layout.ts MANAGE_PATH). The settings themselves live
 * in the Email section of Me, which needs the signed-in person's state, so this
 * lands there. The address is its own page, not `/me#email`, because an email
 * link carries no fragment (registry.test.ts) and a signed-out visitor goes
 * through sign-in the way any (athlete) page does.
 */
export default function EmailPage(): never {
  redirect("/me#email");
}
