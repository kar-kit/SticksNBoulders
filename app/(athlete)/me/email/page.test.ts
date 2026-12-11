import { MANAGE_PATH } from "@/lib/marketing/email/kit";

const redirect = vi.hoisted(() =>
  vi.fn((to: string): never => {
    throw new Error(`NEXT_REDIRECT:${to}`);
  }),
);
vi.mock("next/navigation", () => ({ redirect }));

import EmailPage from "./page";

/**
 * Every email footer links to MANAGE_PATH. That address must keep working
 * whatever Me looks like: it lands on the Email section of Notifications.
 */
describe("the address every email footer points at", () => {
  it("is still /me/email, which the email kit pins", () => {
    expect(MANAGE_PATH).toBe("/me/email");
  });

  it("redirects to the Email section on the Notifications page", () => {
    expect(() => EmailPage()).toThrow("NEXT_REDIRECT:/me/notifications#email");
    expect(redirect).toHaveBeenCalledWith("/me/notifications#email");
  });
});
