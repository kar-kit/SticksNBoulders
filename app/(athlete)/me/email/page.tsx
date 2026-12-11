import { redirect } from "next/navigation";
import { ME_EMAIL_PATH } from "@/lib/ui/me-routes";

export const metadata = { title: "Email notifications - Sticks N Boulders" };

/**
 * The address every email's "Manage email notifications" line points at
 * (lib/marketing/email/kit/layout.ts MANAGE_PATH, pinned by the email tests).
 * The settings themselves live in the Email section of Notifications, which
 * needs the signed-in person's state, so this lands there. The address is its
 * own page, not a fragment, because an email link carries no fragment
 * (registry.test.ts) and a signed-out visitor goes through sign-in the way any
 * (athlete) page does. Before the Me tab was split into sub-pages this
 * redirected to `/me#email`; that anchor is still sent on, client-side, by
 * the Me page itself (lib/ui/me-routes.ts).
 */
export default function EmailPage(): never {
  redirect(ME_EMAIL_PATH);
}
