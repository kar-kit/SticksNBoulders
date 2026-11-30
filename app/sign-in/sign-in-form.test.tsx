import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SignInForm } from "./sign-in-form";
import { enabledProviders } from "@/lib/auth/providers";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

const session = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  signUpWithPassword: vi.fn(),
  signUpWithAccessCode: vi.fn(),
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

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/sign-in");
  context.state = { status: "signed-out" };
  context.refresh.mockResolvedValue(undefined);
  session.fetchMethodHint.mockResolvedValue(null);
});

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

describe("with the early-access gate off, which is how production runs", () => {
  it("is the form it always was: no code field, providers in create mode, the browser sign-up", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.queryByLabelText("Early access code")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Continue with Google/ })).toBeInTheDocument();

    session.signUpWithPassword.mockResolvedValue({ ok: true, value: {} });
    await userEvent.type(screen.getByLabelText("Email"), "joey@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "hunter2222");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(session.signUpWithPassword).toHaveBeenCalledWith("joey@example.com", "hunter2222", "joey");
    expect(session.signUpWithAccessCode).not.toHaveBeenCalled();
  });

  it("keeps the generic message for a Google return that the user cap refused, since the cap is not in play", () => {
    const refused = encodeURIComponent(JSON.stringify({ message: "Maximum number of users reached.", type: "user_count_exceeded", code: 501 }));
    window.history.replaceState(null, "", `/sign-in?error=${refused}&provider=google`);
    setup();
    expect(screen.getByRole("alert")).toHaveTextContent(/Signing in with Google didn't work/);
  });
});

describe("with the early-access gate on", () => {
  const CODE = "EA-4F7K2X9M";

  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_ACCESS_CODE_GATE", "on"));
  afterEach(() => vi.unstubAllEnvs());

  const openCreate = () => userEvent.click(screen.getByRole("button", { name: "Create account" }));

  async function fillAndSubmit({ code = CODE, email = "joey@example.com", password = "hunter2222", name = "" } = {}) {
    if (code) await userEvent.type(screen.getByLabelText("Early access code"), code);
    if (name) await userEvent.type(screen.getByLabelText("Name"), name);
    await userEvent.type(screen.getByLabelText("Email"), email);
    await userEvent.type(screen.getByLabelText("Password"), password);
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
  }

  describe("signing in", () => {
    it("is unchanged: providers stay for existing accounts, and there is no code field", () => {
      setup(BOTH);
      expect(screen.getAllByRole("button", { name: /Continue with/ })).toHaveLength(2);
      expect(screen.queryByLabelText("Early access code")).not.toBeInTheDocument();
    });

    it("still signs in with a password", async () => {
      session.signInWithPassword.mockResolvedValue({ ok: true, value: {} });
      setup();
      await submitCredentials();
      await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    });
  });

  describe("the create form", () => {
    it("puts the code first, then name, email and password", async () => {
      setup();
      await openCreate();
      const order = ["Early access code", "Name", "Email", "Password"].map((label) => screen.getByLabelText(label));
      for (let i = 1; i < order.length; i++) {
        expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    });

    it("hides Google and Apple, and the OR divider that only separated them", async () => {
      setup(BOTH);
      await openCreate();
      expect(screen.queryByRole("button", { name: /Continue with/ })).not.toBeInTheDocument();
      expect(screen.queryByText("OR")).not.toBeInTheDocument();
    });

    it("brings the providers back when they switch to signing in", async () => {
      setup(BOTH);
      await openCreate();
      await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
      expect(screen.getAllByRole("button", { name: /Continue with/ })).toHaveLength(2);
      expect(screen.queryByLabelText("Early access code")).not.toBeInTheDocument();
    });

    it("sets the code field up for a code: no autofill, no autocorrect, capitals, plain text", async () => {
      setup();
      await openCreate();
      const field = screen.getByLabelText("Early access code");
      expect(field).toHaveAttribute("autocomplete", "off");
      expect(field).toHaveAttribute("autocapitalize", "characters");
      expect(field).toHaveAttribute("autocorrect", "off");
      expect(field).toHaveAttribute("spellcheck", "false");
      expect(field).toHaveAttribute("inputmode", "text");
    });

    it("keeps the password manager's attributes on the password", async () => {
      setup();
      await openCreate();
      expect(screen.getByLabelText("Password")).toHaveAttribute("autocomplete", "new-password");
    });

    it("tidies a typed code into the normal form when they leave the field", async () => {
      setup();
      await openCreate();
      const field = screen.getByLabelText("Early access code");
      await userEvent.type(field, "ea 4f7k2x9m");
      await userEvent.tab();
      expect(field).toHaveValue(CODE);
    });

    it("leaves something that is not a code exactly as typed, so the mistake stays visible", async () => {
      setup();
      await openCreate();
      const field = screen.getByLabelText("Early access code");
      await userEvent.type(field, "ea 4f7k2x9");
      await userEvent.tab();
      expect(field).toHaveValue("ea 4f7k2x9");
    });

    it("normalises a pasted code on the spot", async () => {
      setup();
      await openCreate();
      await userEvent.click(screen.getByLabelText("Early access code"));
      await userEvent.paste("  ea-4f7k2x9m \n");
      expect(screen.getByLabelText("Early access code")).toHaveValue(CODE);
    });
  });

  describe("submitting", () => {
    it("sends the code, address, password and name through the server route, never the browser sign-up", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: true, value: {} });
      setup();
      await openCreate();
      await fillAndSubmit({ name: "  Joey Pang " });
      await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
      expect(session.signUpWithAccessCode).toHaveBeenCalledWith(CODE, "joey@example.com", "hunter2222", "Joey Pang");
      expect(session.signUpWithPassword).not.toHaveBeenCalled();
    });

    it("sends the normalised code even if they never left the field", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: true, value: {} });
      setup();
      await openCreate();
      await fillAndSubmit({ code: "ea 4f7k2x9m" });
      await waitFor(() => expect(session.signUpWithAccessCode).toHaveBeenCalled());
      expect(session.signUpWithAccessCode.mock.calls[0][0]).toBe(CODE);
    });

    it("falls back to the part of the address before the @ for a name", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: true, value: {} });
      setup();
      await openCreate();
      await fillAndSubmit();
      await waitFor(() => expect(session.signUpWithAccessCode).toHaveBeenCalled());
      expect(session.signUpWithAccessCode.mock.calls[0][3]).toBe("joey");
    });

    it("tells the provider before navigating, as the other sign-ins do", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: true, value: {} });
      setup();
      await openCreate();
      await fillAndSubmit();
      await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
      expect(context.refresh.mock.invocationCallOrder[0]).toBeLessThan(replace.mock.invocationCallOrder[0]);
    });

    it("does not ask for a method hint after a failed sign-up", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: false, failure: { kind: "invalid-credentials" } });
      session.fetchMethodHint.mockResolvedValue("google");
      setup();
      await openCreate();
      await fillAndSubmit();
      await screen.findByRole("alert");
      expect(session.fetchMethodHint).not.toHaveBeenCalled();
    });
  });

  describe("when it is refused", () => {
    it("says the code is not valid, inline, and marks the code field rather than the email and password", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: false, failure: { kind: "invalid-code" } });
      setup();
      await openCreate();
      await fillAndSubmit();
      expect(await screen.findByRole("alert")).toHaveTextContent(/early-access code isn't valid/);
      expect(screen.getByLabelText("Early access code")).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByLabelText("Email")).not.toHaveAttribute("aria-invalid", "true");
      expect(screen.getByLabelText("Password")).not.toHaveAttribute("aria-invalid", "true");
    });

    it("gives the same answer for something that is not a code, without asking the server", async () => {
      setup();
      await openCreate();
      await fillAndSubmit({ code: "nope" });
      expect(await screen.findByRole("alert")).toHaveTextContent(/early-access code isn't valid/);
      expect(session.signUpWithAccessCode).not.toHaveBeenCalled();
    });

    it("gives the same answer for an empty code", async () => {
      setup();
      await openCreate();
      await fillAndSubmit({ code: "" });
      expect(await screen.findByRole("alert")).toHaveTextContent(/early-access code isn't valid/);
      expect(session.signUpWithAccessCode).not.toHaveBeenCalled();
    });

    it("says so when the email is already taken, and keeps what they typed", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: false, failure: { kind: "email-taken" } });
      setup();
      await openCreate();
      await fillAndSubmit();
      expect(await screen.findByRole("alert")).toHaveTextContent(/already an account/i);
      expect(screen.getByLabelText("Early access code")).toHaveValue(CODE);
      expect(screen.getByLabelText("Email")).toHaveValue("joey@example.com");
    });

    it("states the password requirement when the password is too weak", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: false, failure: { kind: "weak-password", minimumLength: 8 } });
      setup();
      await openCreate();
      await fillAndSubmit();
      expect(await screen.findByRole("alert")).toHaveTextContent("Passwords need at least 8 characters.");
    });

    it("says so plainly when sign-up needs a connection", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: false, failure: { kind: "offline" } });
      setup();
      await openCreate();
      await fillAndSubmit();
      expect(await screen.findByRole("alert")).toHaveTextContent(/offline/i);
    });

    it("sends someone whose account was made but whose session was not to Sign in, with their address kept", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: false, failure: { kind: "account-created" } });
      setup();
      await openCreate();
      await fillAndSubmit();
      expect(await screen.findByRole("alert")).toHaveTextContent(/account was created/);
      // Sign-in mode now: the code field is gone and the submit button says so.
      expect(screen.queryByLabelText("Early access code")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
      expect(screen.getByLabelText("Email")).toHaveValue("joey@example.com");
    });

    it("clears the error when they switch mode", async () => {
      session.signUpWithAccessCode.mockResolvedValue({ ok: false, failure: { kind: "invalid-code" } });
      setup();
      await openCreate();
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
