import { appleSignInOn, enabledProviders } from "./providers";

describe("enabledProviders", () => {
  it("shows Google alone by default, because Apple is not configured", () => {
    expect(enabledProviders().map((p) => p.name)).toEqual(["google"]);
  });

  it("shows Apple when NEXT_PUBLIC_APPLE_SIGNIN is on", () => {
    expect(enabledProviders({ appleSignIn: "on" }).map((p) => p.name)).toEqual(["apple", "google"]);
  });

  it.each([[undefined], [""], ["off"], ["true"], ["ON"], ["1"]])("hides Apple when the flag is %p", (appleSignIn) => {
    expect(appleSignInOn(appleSignIn)).toBe(false);
    expect(enabledProviders({ appleSignIn }).map((p) => p.name)).toEqual(["google"]);
  });

  it("puts Apple above Google, which is Apple's own guidance", () => {
    expect(enabledProviders({ appleSignIn: "on" })[0].name).toBe("apple");
  });

  it("uses Apple's and Google's prescribed wording", () => {
    const labels = enabledProviders({ appleSignIn: "on" }).map((p) => p.label);
    expect(labels).toEqual(["Continue with Apple", "Continue with Google"]);
  });
});
