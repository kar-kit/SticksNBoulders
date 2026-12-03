import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SignInForm } from "./sign-in-form";
import { enabledProviders } from "@/lib/auth/providers";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

const session = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  signUpWithPassword: vi.fn(),
  signUpWithAccessCode: vi.fn(),
  verifyAccessCode: vi.fn(),
  fetchMethodHint: vi.fn(),
  startOAuth: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => session);

const context = vi.hoisted(() => ({
  state: { status: "signed-out" } as { status: string },
  refresh: vi.fn(),
}));
vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({ state: context.state, refresh: context.refresh }),
}));

const GOOGLE_ONLY = enabledProviders();
const BOTH = enabledProviders({ appleSignIn: "on" });

function setup(providers = GOOGLE_ONLY) {
  return render(<SignInForm providers={providers} destination="/" />);
}

async function submitCredentials(email = "joey@example.com", password = "hunter2222") {
  await userEvent.type(screen.getByLabelText("Email"), email);
  await userEvent.type(screen.getByLabelText("Password"), password);
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

// Everything above this line is the form as it was before the early-access
// gate existed: Google and Apple in create mode, the browser sign-up, no popup.
// The gate is on by default now, so those tests run with the emergency kill
// switch set. The gated form has its own suites below, which unset it.
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_ACCESS_CODE_GATE", "off");
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/sign-in");
  context.state = { status: "signed-out" };
  context.refresh.mockResolvedValue(undefined);
  session.fetchMethodHint.mockResolvedValue(null);
  session.verifyAccessCode.mockResolvedValue({ ok: true, value: true });
});
afterEach(() => vi.unstubAllEnvs());

describe("the three routes in", () => {
  it("offers Google and the email form", () => {
    setup();
    expect(screen.getByRole("button", { name: /Continue with Google/ })).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
  });

  it("hides Apple until it is configured", () => {
    setup();
    expect(screen.queryByRole("button", { name: /Continue with Apple/ })).not.toBeInTheDocument();
  });

  it("shows Apple above Google when enabled", () => {
    setup(BOTH);
    const buttons = screen.getAllByRole("button", { name: /Continue with/ });
    expect(buttons.map((b) => b.textContent)).toEqual(["Continue with Apple", "Continue with Google"]);
  });

  it("starts the OAuth redirect on tap", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: /Continue with Google/ }));
    expect(session.startOAuth).toHaveBeenCalledWith("google", expect.any(String));
  });

  it("sets the autocomplete attributes password managers need", () => {
    // This is what actually removes password friction, not the absence of one.
    setup();
    expect(screen.getByLabelText("Email")).toHaveAttribute("autocomplete", "email");
    expect(screen.getByLabelText("Password")).toHaveAttribute("autocomplete", "current-password");
  });
});

describe("signing in", () => {
  it("lands on the destination when it works", async () => {
    session.signInWithPassword.mockResolvedValue({ ok: true, value: {} });
    setup();
    await submitCredentials();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
  });

  it("shows a wrong password inline, never as a toast", async () => {
    session.signInWithPassword.mockResolvedValue({ ok: false, failure: { kind: "invalid-credentials" } });
    setup();
    await submitCredentials();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("That email and password don't match.");
  });

  it("never reveals whether the email exists", async () => {
    session.signInWithPassword.mockResolvedValue({ ok: false, failure: { kind: "invalid-credentials" } });
    setup();
    await submitCredentials();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.toLowerCase()).not.toMatch(/no account|not found|doesn't exist/);
  });

  it("offers the reset link beside a failed password", async () => {
    session.signInWithPassword.mockResolvedValue({ ok: false, failure: { kind: "invalid-credentials" } });
    setup();
    await submitCredentials();
    expect(await screen.findByRole("link", { name: /Forgot your password/ })).toBeInTheDocument();
  });

  it("says plainly when the problem is being offline", async () => {
    session.signInWithPassword.mockResolvedValue({ ok: false, failure: { kind: "offline" } });
    setup();
    await submitCredentials();
    expect(await screen.findByRole("alert")).toHaveTextContent(/offline/i);
  });
});

describe("the account-created-with-Google trap", () => {
  it("asks the server only after a password attempt has already failed", async () => {
    session.signInWithPassword.mockResolvedValue({ ok: false, failure: { kind: "invalid-credentials" } });
    setup();
    expect(session.fetchMethodHint).not.toHaveBeenCalled();
    await submitCredentials();
    await waitFor(() => expect(session.fetchMethodHint).toHaveBeenCalledWith("joey@example.com"));
  });

  it("names the provider and puts its button right there", async () => {
    session.signInWithPassword.mockResolvedValue({ ok: false, failure: { kind: "invalid-credentials" } });
    session.fetchMethodHint.mockResolvedValue("google");
    setup();
    await submitCredentials();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("You signed up with Google. Continue with Google.");
    expect(within(alert).getByRole("button", { name: /Continue with Google/ })).toBeInTheDocument();
  });

  it("does not offer a password reset for an account with no password", async () => {
    // That email is a dead end: there is nothing to reset.
    session.signInWithPassword.mockResolvedValue({ ok: false, failure: { kind: "invalid-credentials" } });
    session.fetchMethodHint.mockResolvedValue("google");
    setup();
    await submitCredentials();
    const alert = await screen.findByRole("alert");
    expect(within(alert).queryByRole("link", { name: /Forgot your password/ })).not.toBeInTheDocument();
  });

  it("keeps the generic message when the server has no hint", async () => {
    session.signInWithPassword.mockResolvedValue({ ok: false, failure: { kind: "invalid-credentials" } });
    session.fetchMethodHint.mockResolvedValue(null);
    setup();
    await submitCredentials();
    expect(await screen.findByRole("alert")).toHaveTextContent("That email and password don't match.");
  });

  it("does not ask for a hint on the create-account path", async () => {
    // The same failure kind the sign-in path asks about, so only the mode
    // guard stands between this and a hint lookup. A failed sign-up is not a
    // failed password on an existing account, which is the only thing the
    // hint is allowed to explain.
    session.signUpWithPassword.mockResolvedValue({ ok: false, failure: { kind: "invalid-credentials" } });
    session.fetchMethodHint.mockResolvedValue("google");
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    await userEvent.type(screen.getByLabelText("Email"), "joey@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "hunter2222");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That email and password don't match.");
    expect(session.fetchMethodHint).not.toHaveBeenCalled();
  });
});

describe("creating an account", () => {
  it("toggles to the create form on the same screen", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toHaveAttribute("autocomplete", "new-password");
  });

  it("states the password requirement before submission, not after", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByText(/At least 8 characters/)).toBeInTheDocument();
  });

  it("clears a stale error when switching mode", async () => {
    session.signInWithPassword.mockResolvedValue({ ok: false, failure: { kind: "invalid-credentials" } });
    setup();
    await submitCredentials();
    await screen.findByRole("alert");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says so when the email is already taken", async () => {
    session.signUpWithPassword.mockResolvedValue({ ok: false, failure: { kind: "email-taken" } });
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    await userEvent.type(screen.getByLabelText("Email"), "joey@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "hunter2222");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/already an account/i);
  });
});

describe("already signed in", () => {
  it("skips the screen entirely", async () => {
    context.state = { status: "signed-in" };
    setup();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
  });

  it("stays put while the session is still resolving", () => {
    context.state = { status: "loading" };
    setup();
    expect(replace).not.toHaveBeenCalled();
  });

  it("stays put when there is no session", () => {
    setup();
    expect(replace).not.toHaveBeenCalled();
  });

  it("tells the provider before navigating, so the shell does not bounce back", async () => {
    // Two sources of session truth once had this screen and the athlete shell
    // redirecting at each other about thirty times a second.
    session.signInWithPassword.mockResolvedValue({ ok: true, value: {} });
    setup();
    await submitCredentials();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(context.refresh).toHaveBeenCalled();
    expect(context.refresh.mock.invocationCallOrder[0]).toBeLessThan(
      replace.mock.invocationCallOrder[0],
    );
  });
});

describe("the password field", () => {
  it("can be revealed and hidden again", async () => {
    setup();
    const field = screen.getByLabelText("Password");
    expect(field).toHaveAttribute("type", "password");
    await userEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(field).toHaveAttribute("type", "text");
    await userEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(field).toHaveAttribute("type", "password");
  });
});

describe("an account with no password and no nameable provider", () => {
  it("says so, and offers no reset", async () => {
    session.signInWithPassword.mockResolvedValue({ ok: false, failure: { kind: "invalid-credentials" } });
    session.fetchMethodHint.mockResolvedValue("other");
    setup();
    await submitCredentials();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("That account doesn't use a password.");
    expect(within(alert).queryByRole("link", { name: /Forgot your password/ })).not.toBeInTheDocument();
  });
});

describe("coming back from Google or Apple without a session", () => {
  function arriveWith(search: string, providers = GOOGLE_ONLY) {
    window.history.replaceState(null, "", `/sign-in${search}`);
    return setup(providers);
  }

  it("says so instead of silently staying put", async () => {
    arriveWith("?error=no-session&provider=google");
    expect(await screen.findByRole("alert")).toHaveTextContent(/Google said yes, but this browser didn't keep the session/);
  });

  it("reads Appwrite's own failure redirect", async () => {
    const error = encodeURIComponent(
      JSON.stringify({ message: "The Google OAuth2 provider returned an error: access_denied", type: "user_oauth2_provider_error", code: 400 }),
    );
    arriveWith(`?error=${error}&provider=google`);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Google was cancelled/);
  });

  it("shows something for the bare placeholder too", async () => {
    arriveWith("?error=oauth");
    expect(await screen.findByRole("alert")).toHaveTextContent(/didn't work/);
  });

  it("clears the message and the query once they use the email form instead", async () => {
    session.signInWithPassword.mockResolvedValue({ ok: false, failure: { kind: "invalid-credentials" } });
    arriveWith("?error=expired&provider=google");
    expect(await screen.findByRole("alert")).toHaveTextContent(/took too long/);
    await submitCredentials();
    expect(window.location.search).toBe("");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("That email and password don't match."));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("does not mark the email fields as wrong, because they were not used", async () => {
    arriveWith("?error=failed&provider=google");
    await screen.findByRole("alert");
    expect(screen.getByLabelText("Email")).not.toHaveAttribute("aria-invalid", "true");
  });

  it("clears the query when they try again", async () => {
    arriveWith("?error=cancelled&provider=google");
    await screen.findByRole("alert");
    await userEvent.click(screen.getByRole("button", { name: /Continue with Google/ }));
    expect(window.location.search).toBe("");
    expect(session.startOAuth).toHaveBeenCalledWith("google", expect.any(String));
  });

  it("shows nothing on a plain visit", () => {
    setup();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("with the kill switch set (NEXT_PUBLIC_ACCESS_CODE_GATE=off)", () => {
  it("is the form it always was: no popup, no code field, providers in create mode, the browser sign-up", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Early access code")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Continue with Google/ })).toBeInTheDocument();

    session.signUpWithPassword.mockResolvedValue({ ok: true, value: {} });
    await userEvent.type(screen.getByLabelText("Email"), "joey@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "hunter2222");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    // Still the old stand-in name: the name rule belongs to the gated route.
    expect(session.signUpWithPassword).toHaveBeenCalledWith("joey@example.com", "hunter2222", "joey");
    expect(session.signUpWithAccessCode).not.toHaveBeenCalled();
    expect(session.verifyAccessCode).not.toHaveBeenCalled();
  });

  it("ignores ?mode=create: the page opens in sign-in mode as it always did", () => {
    window.history.replaceState(null, "", "/sign-in?mode=create");
    setup();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("keeps the generic message for a Google return that the user cap refused, since the cap is not in play", () => {
    const refused = encodeURIComponent(JSON.stringify({ message: "Maximum number of users reached.", type: "user_count_exceeded", code: 501 }));
    window.history.replaceState(null, "", `/sign-in?error=${refused}&provider=google`);
    setup();
    expect(screen.getByRole("alert")).toHaveTextContent(/Signing in with Google didn't work/);
  });
});

describe("with the early-access gate on, which is the default", () => {
  const CODE = "EA-4F7K2X9M";
  const TITLE = "Enter your early-access code";
  const INVALID = "That code isn't valid or has expired. Ask your coach for a new one.";

  // Nothing set: the default is what is under test.
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_ACCESS_CODE_GATE", undefined));

  const openCreate = () => userEvent.click(screen.getByRole("button", { name: "Create account" }));
  const dialog = () => screen.getByRole("dialog", { name: TITLE });
  const codeBox = () => within(dialog()).getByLabelText("Early access code");

  async function passPopup(code = CODE) {
    await userEvent.type(codeBox(), code);
    await userEvent.click(within(dialog()).getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  }

  async function fillAndSubmit({ email = "joey@example.com", password = "hunter2222", name = "Joey Pang" } = {}) {
    if (name) await userEvent.type(screen.getByLabelText("Name"), name);
    await userEvent.type(screen.getByLabelText("Email"), email);
    await userEvent.type(screen.getByLabelText("Password"), password);
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
  }

  describe("signing in", () => {
    it("is unchanged: providers stay for existing accounts, no popup and no code field", () => {
      setup(BOTH);
      expect(screen.getAllByRole("button", { name: /Continue with/ })).toHaveLength(2);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Early access code")).not.toBeInTheDocument();
    });

    it("still signs in with a password", async () => {
      session.signInWithPassword.mockResolvedValue({ ok: true, value: {} });
      setup();
      await submitCredentials();
      await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    });
  });

  describe("the popup", () => {
    it("opens when they choose Create account, before anything else can be used", async () => {
      setup();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      await openCreate();
      expect(dialog()).toBeInTheDocument();
    });

    it("opens when they arrive on /sign-in?mode=create, as if they had chosen it", () => {
      window.history.replaceState(null, "", "/sign-in?mode=create");
      setup();
      expect(dialog()).toBeInTheDocument();
      expect(screen.getByLabelText("Name")).toBeInTheDocument();
    });

    it("does not open for any other way of arriving", () => {
      window.history.replaceState(null, "", "/sign-in?mode=signin");
      setup();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("is a labelled dialog that says in one plain sentence what it is for, with Continue and a way back", async () => {
      setup();
      await openCreate();
      const box = dialog();
      expect(within(box).getByRole("heading", { name: TITLE })).toBeInTheDocument();
      expect(within(box).getByText("Sticks N Boulders is early access, and your coach gave you a code to get in.")).toBeInTheDocument();
      expect(within(box).getByRole("button", { name: "Continue" })).toBeInTheDocument();
      expect(within(box).getByRole("button", { name: "I already have an account" })).toBeInTheDocument();
      expect(within(box).getByLabelText("Early access code")).toBeInTheDocument();
    });

    it("describes the field by its sentence, and by the error once there is one", async () => {
      session.verifyAccessCode.mockResolvedValue({ ok: true, value: false });
      setup();
      await openCreate();
      const sentence = screen.getByText(/Sticks N Boulders is early access/);
      expect(codeBox().getAttribute("aria-describedby")).toBe(sentence.id);
      await userEvent.type(codeBox(), CODE);
      await userEvent.click(screen.getByRole("button", { name: "Continue" }));
      const alert = await within(dialog()).findByRole("alert");
      expect(codeBox().getAttribute("aria-describedby")).toContain(alert.id);
    });

    it("blocks name, email, password and the submit button until a code has been accepted", async () => {
      setup();
      await openCreate();
      for (const label of ["Name", "Email", "Password"]) expect(screen.getByLabelText(label)).toBeDisabled();
      expect(screen.getByRole("button", { name: "Create account" })).toBeDisabled();
    });

    it("sends nothing if the form is submitted anyway while the popup is up", async () => {
      setup();
      await openCreate();
      fireEvent.submit(screen.getByLabelText("Email").closest("form")!);
      expect(session.signUpWithAccessCode).not.toHaveBeenCalled();
      expect(session.signUpWithPassword).not.toHaveBeenCalled();
      expect(dialog()).toBeInTheDocument();
    });

    it("hides Google and Apple, and the OR divider that only separated them", async () => {
      setup(BOTH);
      await openCreate();
      expect(screen.queryByRole("button", { name: /Continue with/ })).not.toBeInTheDocument();
      expect(screen.queryByText("OR")).not.toBeInTheDocument();
    });

    it("sets the code field up for a code: no autofill, no autocorrect, capitals, plain text", async () => {
      setup();
      await openCreate();
      const field = codeBox();
      expect(field).toHaveAttribute("autocomplete", "off");
      expect(field).toHaveAttribute("autocapitalize", "characters");
      expect(field).toHaveAttribute("autocorrect", "off");
      expect(field).toHaveAttribute("spellcheck", "false");
      expect(field).toHaveAttribute("inputmode", "text");
      expect(field.className).toMatch(/\buppercase\b/);
    });

    it("tidies a typed code into the normal form when they leave the field", async () => {
      setup();
      await openCreate();
      await userEvent.type(codeBox(), "ea 4f7k2x9m");
      await userEvent.tab();
      expect(codeBox()).toHaveValue(CODE);
    });

    it("leaves something that is not a code exactly as typed, so the mistake stays visible", async () => {
      setup();
      await openCreate();
      await userEvent.type(codeBox(), "ea 4f7k2x9");
      await userEvent.tab();
      expect(codeBox()).toHaveValue("ea 4f7k2x9");
    });

    it("normalises a pasted code on the spot", async () => {
      setup();
      await openCreate();
      await userEvent.click(codeBox());
      await userEvent.paste("  ea-4f7k2x9m \n");
      expect(codeBox()).toHaveValue(CODE);
    });

    it("submits with Enter, like a form", async () => {
      setup();
      await openCreate();
      await userEvent.type(codeBox(), `${CODE}{Enter}`);
      await waitFor(() => expect(session.verifyAccessCode).toHaveBeenCalledWith(CODE));
    });
  });

  describe("a code that checks out", () => {
    it("asks the server about the normalised code, then closes and opens the fields", async () => {
      setup();
      await openCreate();
      await passPopup("ea 4f7k2x9m");
      expect(session.verifyAccessCode).toHaveBeenCalledWith(CODE);
      for (const label of ["Name", "Email", "Password"]) expect(screen.getByLabelText(label)).toBeEnabled();
      expect(screen.getByRole("button", { name: "Create account" })).toBeEnabled();
    });

    it("shows the code locked in, as text rather than a field, with a way to change it", async () => {
      setup();
      await openCreate();
      await passPopup();
      expect(screen.getByTestId("locked-code")).toHaveTextContent(CODE);
      expect(screen.queryByLabelText("Early access code")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Change code" })).toBeInTheDocument();
    });

    it("moves focus to the Name field, not back to the toggle", async () => {
      setup();
      await openCreate();
      await passPopup();
      await waitFor(() => expect(screen.getByLabelText("Name")).toHaveFocus());
    });

    it("keeps Google and Apple hidden once the fields are open", async () => {
      setup(BOTH);
      await openCreate();
      await passPopup();
      expect(screen.queryByRole("button", { name: /Continue with/ })).not.toBeInTheDocument();
    });

    it("does not sign anyone up by passing the popup: only the form does that", async () => {
      setup();
      await openCreate();
      await passPopup();
      expect(session.signUpWithAccessCode).not.toHaveBeenCalled();
    });

    it("disables Continue while the answer is on its way, so it cannot be sent twice", async () => {
      let answer!: (value: unknown) => void;
      session.verifyAccessCode.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      setup();
      await openCreate();
      await userEvent.type(codeBox(), CODE);
      await userEvent.click(screen.getByRole("button", { name: "Continue" }));
      expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
      answer({ ok: true, value: true });
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(session.verifyAccessCode).toHaveBeenCalledTimes(1);
    });
  });

  describe("a code that does not", () => {
    it("says so in the popup, stays there, and keeps every field blocked", async () => {
      session.verifyAccessCode.mockResolvedValue({ ok: true, value: false });
      setup();
      await openCreate();
      await userEvent.type(codeBox(), CODE);
      await userEvent.click(screen.getByRole("button", { name: "Continue" }));
      expect(await within(dialog()).findByRole("alert")).toHaveTextContent(INVALID);
      expect(codeBox()).toHaveAttribute("aria-invalid", "true");
      expect(codeBox()).toHaveValue(CODE);
      expect(screen.getByLabelText("Email")).toBeDisabled();
    });

    it("lets them type another and try again", async () => {
      session.verifyAccessCode.mockResolvedValueOnce({ ok: true, value: false });
      setup();
      await openCreate();
      await userEvent.type(codeBox(), "EA-ZZZZZZZZ");
      await userEvent.click(screen.getByRole("button", { name: "Continue" }));
      await within(dialog()).findByRole("alert");
      await userEvent.clear(codeBox());
      await userEvent.type(codeBox(), CODE);
      await userEvent.click(screen.getByRole("button", { name: "Continue" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.getByTestId("locked-code")).toHaveTextContent(CODE);
    });

    it("gives the same answer for something that is not a code, without asking the server", async () => {
      setup();
      await openCreate();
      await userEvent.type(codeBox(), "nope");
      await userEvent.click(screen.getByRole("button", { name: "Continue" }));
      expect(await within(dialog()).findByRole("alert")).toHaveTextContent(INVALID);
      expect(session.verifyAccessCode).not.toHaveBeenCalled();
    });

    it("gives the same answer for an empty code", async () => {
      setup();
      await openCreate();
      await userEvent.click(screen.getByRole("button", { name: "Continue" }));
      expect(await within(dialog()).findByRole("alert")).toHaveTextContent(INVALID);
      expect(session.verifyAccessCode).not.toHaveBeenCalled();
    });

    it("does not call a real code wrong because the check could not be made", async () => {
      session.verifyAccessCode.mockResolvedValue({ ok: false, failure: { kind: "offline" } });
      setup();
      await openCreate();
      await userEvent.type(codeBox(), CODE);
      await userEvent.click(screen.getByRole("button", { name: "Continue" }));
      const alert = await within(dialog()).findByRole("alert");
      expect(alert).toHaveTextContent(/offline/i);
      expect(alert).not.toHaveTextContent(/isn't valid/);
      expect(screen.getByLabelText("Email")).toBeDisabled();
    });

    it("says so when it has been asked too often", async () => {
      session.verifyAccessCode.mockResolvedValue({ ok: false, failure: { kind: "rate-limited" } });
      setup();
      await openCreate();
      await userEvent.type(codeBox(), CODE);
      await userEvent.click(screen.getByRole("button", { name: "Continue" }));
      expect(await within(dialog()).findByRole("alert")).toHaveTextContent(/Too many attempts/);
    });
  });

  describe("getting out of it", () => {
    const expectSignInMode = (providers = true) => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
      expect(screen.getByLabelText("Password")).toHaveAttribute("autocomplete", "current-password");
      if (providers) expect(screen.getAllByRole("button", { name: /Continue with/ })).toHaveLength(2);
    };

    it("Escape does not bypass it: it goes back to sign-in", async () => {
      setup(BOTH);
      await openCreate();
      fireEvent.keyDown(dialog(), { key: "Escape" });
      expectSignInMode();
      expect(session.signUpWithAccessCode).not.toHaveBeenCalled();
    });

    it("the dialog's own cancel event (the browser's Escape) does the same, and is not left to close it", async () => {
      setup(BOTH);
      await openCreate();
      const cancel = new Event("cancel", { cancelable: true, bubbles: false });
      fireEvent(dialog(), cancel);
      expect(cancel.defaultPrevented).toBe(true);
      expectSignInMode();
    });

    it("a click on the backdrop does the same", async () => {
      setup(BOTH);
      await openCreate();
      fireEvent.click(dialog());
      expectSignInMode();
    });

    it("a click inside it does not", async () => {
      setup();
      await openCreate();
      await userEvent.click(within(dialog()).getByRole("heading", { name: TITLE }));
      expect(dialog()).toBeInTheDocument();
    });

    it("I already have an account goes back to sign-in", async () => {
      setup(BOTH);
      await openCreate();
      await userEvent.click(within(dialog()).getByRole("button", { name: "I already have an account" }));
      expectSignInMode();
    });

    it("choosing Create account again opens the popup again: nothing was carried across", async () => {
      setup();
      await openCreate();
      await passPopup();
      await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
      await openCreate();
      expect(dialog()).toBeInTheDocument();
      expect(screen.getByLabelText("Email")).toBeDisabled();
    });

    it("an answer that arrives after they have gone back does not open the fields", async () => {
      let answer!: (value: unknown) => void;
      session.verifyAccessCode.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      setup();
      await openCreate();
      await userEvent.type(codeBox(), CODE);
      await userEvent.click(screen.getByRole("button", { name: "Continue" }));
      await userEvent.click(within(dialog()).getByRole("button", { name: "I already have an account" }));
      answer({ ok: true, value: true });
      await Promise.resolve();
      expect(screen.queryByTestId("locked-code")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    });

    it("keeps what they had typed in the email field when they go back", async () => {
      setup();
      await userEvent.type(screen.getByLabelText("Email"), "joey@example.com");
      await openCreate();
      fireEvent.keyDown(dialog(), { key: "Escape" });
      expect(screen.getByLabelText("Email")).toHaveValue("joey@example.com");
    });
  });

  describe("changing the code", () => {
    it("opens the popup again with the code in it, and blocks the fields until it is accepted", async () => {
      setup();
      await openCreate();
      await passPopup();
      await userEvent.click(screen.getByRole("button", { name: "Change code" }));
      expect(dialog()).toBeInTheDocument();
      expect(codeBox()).toHaveValue(CODE);
      expect(screen.getByLabelText("Email")).toBeDisabled();
    });

    it("locks in the new one, and what was typed in the other fields is still there", async () => {
      setup();
      await openCreate();
      await passPopup();
      await userEvent.type(screen.getByLabelText("Email"), "joey@example.com");
      await userEvent.click(screen.getByRole("button", { name: "Change code" }));
      await userEvent.clear(codeBox());
      await userEvent.type(codeBox(), "ea 8hjq3w2n");
      await userEvent.click(screen.getByRole("button", { name: "Continue" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.getByTestId("locked-code")).toHaveTextContent("EA-8HJQ3W2N");
      expect(screen.getByLabelText("Email")).toHaveValue("joey@example.com");
    });
  });

  describe("submitting", () => {
    it("sends the locked code, address, password and trimmed name through the server route, never the browser sign-up", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: true, value: {} });
      setup();
      await openCreate();
      await passPopup("ea 4f7k2x9m");
      await fillAndSubmit({ name: "  Joey Pang " });
      await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
      expect(session.signUpWithAccessCode).toHaveBeenCalledWith(CODE, "joey@example.com", "hunter2222", "Joey Pang");
      expect(session.signUpWithPassword).not.toHaveBeenCalled();
    });

    it("tells the provider before navigating, as the other sign-ins do", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: true, value: {} });
      setup();
      await openCreate();
      await passPopup();
      await fillAndSubmit();
      await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
      expect(context.refresh.mock.invocationCallOrder[0]).toBeLessThan(replace.mock.invocationCallOrder[0]);
    });

    it("keeps the password manager's attributes on the password and the name", async () => {
      setup();
      await openCreate();
      await passPopup();
      expect(screen.getByLabelText("Password")).toHaveAttribute("autocomplete", "new-password");
      expect(screen.getByLabelText("Name")).toHaveAttribute("autocomplete", "name");
    });

    it("does not ask for a method hint after a failed sign-up", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: false, failure: { kind: "invalid-credentials" } });
      session.fetchMethodHint.mockResolvedValue("google");
      setup();
      await openCreate();
      await passPopup();
      await fillAndSubmit();
      await screen.findByRole("alert");
      expect(session.fetchMethodHint).not.toHaveBeenCalled();
    });
  });

  describe("the name", () => {
    it.each([
      ["no name", ""],
      ["a blank name", "   "],
      ["an email address", "joey@example.com"],
      ["a name with an @ in it", "joey @home"],
    ])("is refused for %s, inline, before anything is sent", async (_label, name) => {
      setup();
      await openCreate();
      await passPopup();
      if (name) await userEvent.type(screen.getByLabelText("Name"), name);
      await userEvent.type(screen.getByLabelText("Email"), "joey@example.com");
      await userEvent.type(screen.getByLabelText("Password"), "hunter2222");
      await userEvent.click(screen.getByRole("button", { name: "Create account" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/Enter your name/);
      expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByLabelText("Email")).not.toHaveAttribute("aria-invalid", "true");
      expect(session.signUpWithAccessCode).not.toHaveBeenCalled();
      expect(session.signUpWithPassword).not.toHaveBeenCalled();
    });

    it("is never filled in from the email address", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: true, value: {} });
      setup();
      await openCreate();
      await passPopup();
      await fillAndSubmit({ name: "" });
      await screen.findByRole("alert");
      expect(session.signUpWithAccessCode).not.toHaveBeenCalled();
    });

    it("is marked required for assistive technology", async () => {
      setup();
      await openCreate();
      expect(screen.getByLabelText("Name")).toHaveAttribute("aria-required", "true");
    });
  });

  describe("when it is refused", () => {
    it("goes back to the popup, with the same message, when the code stopped being good after it was checked", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: false, failure: { kind: "invalid-code" } });
      setup();
      await openCreate();
      await passPopup();
      await fillAndSubmit();
      expect(await within(dialog()).findByRole("alert")).toHaveTextContent(INVALID);
      expect(screen.getByLabelText("Email")).toBeDisabled();
      // What they typed is not thrown away.
      expect(screen.getByLabelText("Email")).toHaveValue("joey@example.com");
    });

    it("says so when the email is already taken, and keeps the code locked and what they typed", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: false, failure: { kind: "email-taken" } });
      setup();
      await openCreate();
      await passPopup();
      await fillAndSubmit();
      expect(await screen.findByRole("alert")).toHaveTextContent(/already an account/i);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByTestId("locked-code")).toHaveTextContent(CODE);
      expect(screen.getByLabelText("Email")).toHaveValue("joey@example.com");
    });

    it("states the password requirement when the password is too weak", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: false, failure: { kind: "weak-password", minimumLength: 8 } });
      setup();
      await openCreate();
      await passPopup();
      await fillAndSubmit();
      expect(await screen.findByRole("alert")).toHaveTextContent("Passwords need at least 8 characters.");
    });

    it("says so plainly when sign-up needs a connection", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: false, failure: { kind: "offline" } });
      setup();
      await openCreate();
      await passPopup();
      await fillAndSubmit();
      expect(await screen.findByRole("alert")).toHaveTextContent(/offline/i);
    });

    it("sends someone whose account was made but whose session was not to Sign in, with their address kept and the spent code dropped", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: false, failure: { kind: "account-created" } });
      setup();
      await openCreate();
      await passPopup();
      await fillAndSubmit();
      expect(await screen.findByRole("alert")).toHaveTextContent(/account was created/);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.queryByTestId("locked-code")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
      expect(screen.getByLabelText("Email")).toHaveValue("joey@example.com");
    });

    it("clears the error when they switch mode", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: false, failure: { kind: "email-taken" } });
      setup();
      await openCreate();
      await passPopup();
      await fillAndSubmit();
      await screen.findByRole("alert");
      await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });

  describe("coming back from Google or Apple for an account that does not exist", () => {
    const refusal = (type: string) =>
      encodeURIComponent(JSON.stringify({ message: "Maximum number of users reached.", type, code: 501 }));

    it("says a code is needed and where to enter it, instead of that signing in didn't work", () => {
      window.history.replaceState(null, "", `/sign-in?error=${refusal("user_count_exceeded")}&provider=google`);
      setup();
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent(/needs an early-access code/);
      expect(alert).toHaveTextContent(/Create account/);
      expect(alert).not.toHaveTextContent(/didn't work/);
      expect(screen.getAllByRole("alert")).toHaveLength(1);
    });

    it("leaves every other provider failure as it was", () => {
      window.history.replaceState(null, "", `/sign-in?error=${refusal("user_already_exists")}&provider=google`);
      setup();
      expect(screen.getByRole("alert")).toHaveTextContent(/already an account with that email/);
    });
  });
});
