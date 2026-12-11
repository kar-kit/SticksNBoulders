import { ME_EMAIL_PATH, ME_STATS_PATH, meHashTarget } from "./me-routes";

describe("where the old anchors on /me now go", () => {
  it("sends #email to the Email section of Notifications, keeping the fragment", () => {
    expect(meHashTarget("#email")).toBe("/me/notifications#email");
    expect(ME_EMAIL_PATH).toBe("/me/notifications#email");
  });

  it("sends #best-lifts to /me/stats", () => {
    expect(meHashTarget("#best-lifts")).toBe("/me/stats");
    expect(ME_STATS_PATH).toBe("/me/stats");
  });

  it("accepts the hash with or without its #", () => {
    expect(meHashTarget("email")).toBe(ME_EMAIL_PATH);
  });

  it("leaves Me where it is for no hash or one it does not know", () => {
    expect(meHashTarget("")).toBeNull();
    expect(meHashTarget("#")).toBeNull();
    expect(meHashTarget("#photo")).toBeNull();
  });
});
