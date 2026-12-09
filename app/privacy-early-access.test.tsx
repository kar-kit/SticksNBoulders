import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";

vi.stubEnv("NEXT_PUBLIC_PUBLIC_SITE", "on");

import PrivacyPage from "./privacy/page";

afterEach(cleanup);

const privacyText = () => {
  const { container } = render(<PrivacyPage />);
  return (container.textContent ?? "").replace(/\s+/g, " ");
};

describe("the privacy page describes the early-access sign-up form as built (Mackey round 7, W7's wording)", () => {
  it("collects: a stored request, the form, the consent wording, and no IP or browser in the record", () => {
    const text = privacyText();
    expect(text).toMatch(/When you ask for founding-coach access on our website, we store the email address you give, how many athletes you coach if you choose to say, which form on the site you used, the time, and the exact wording of the promise the form showed you when you sent it/);
    expect(text).toMatch(/This request record does not hold your IP address or your browser; our hosting providers keep ordinary logs, which the section How long we keep it covers/);
    expect(text).not.toMatch(/We do not store your IP address/);
    expect(text).toMatch(/whether the two emails described below reached you and, if one did not, a short reason such as .rejected. or .timeout./);
  });

  it("no longer says asking for access opens an email, or that a form is planned", () => {
    const text = privacyText();
    expect(text).not.toMatch(/opens an email to us/);
    expect(text).not.toMatch(/a waiting-list form is planned/);
  });
});
