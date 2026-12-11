import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { defaultEmailPrefs, mergeEmailPrefs, type EmailPrefsPatch } from "@/lib/email/prefs";

const store = vi.hoisted(() => ({
  stored: null as unknown,
  read: vi.fn(),
  save: vi.fn(),
}));

vi.mock("@/lib/email/prefs-client", () => ({
  readEmailPrefsClient: (...args: unknown[]) => store.read(...args),
  saveEmailPrefsClient: (...args: unknown[]) => store.save(...args),
}));

const { EmailSettings } = await import("./email-settings");

beforeEach(() => {
  store.read.mockReset();
  store.save.mockReset();
  store.read.mockResolvedValue(defaultEmailPrefs());
  // Echoes what the server would: the patch merged over the defaults.
  store.save.mockImplementation(async (patch: EmailPrefsPatch) => mergeEmailPrefs(defaultEmailPrefs(), patch));
});

describe("EmailSettings", () => {
  it("says where the emails go and which ones can never be switched off", async () => {
    render(<EmailSettings email="sam@example.com" isCoach={false} />);
    expect(await screen.findByRole("switch", { name: /Email notifications/ })).toBeInTheDocument();
    expect(screen.getByText(/sam@example\.com/)).toBeInTheDocument();
    expect(screen.getByText(/Password resets and account messages always send/)).toBeInTheDocument();
  });

  it("shows an athlete the athlete switches and the shared one, and no coach switch", async () => {
    render(<EmailSettings email="sam@example.com" isCoach={false} />);
    expect(await screen.findByRole("switch", { name: /Program changes/ })).toBeChecked();
    expect(screen.getByRole("switch", { name: /Coach comments/ })).toBeChecked();
    expect(screen.getByRole("switch", { name: /Weekly summary/ })).toBeChecked();
    expect(screen.getByRole("switch", { name: /Replies in a clip thread/ })).toBeChecked();
    expect(screen.queryByRole("switch", { name: /An athlete joins/ })).toBeNull();
    expect(screen.queryByRole("switch", { name: /Finished sessions/ })).toBeNull();
    expect(screen.queryByRole("switch", { name: /Clips to review/ })).toBeNull();
  });

  it("adds the coach switches for a coach", async () => {
    render(<EmailSettings email="rae@example.com" isCoach />);
    expect(await screen.findByRole("switch", { name: /An athlete joins/ })).toBeChecked();
    expect(screen.getByRole("switch", { name: /Finished sessions/ })).toBeChecked();
    expect(screen.getByRole("switch", { name: /Clips to review/ })).toBeChecked();
    expect(screen.getByRole("switch", { name: /Program changes/ })).toBeChecked();
  });

  it("reflects what is stored", async () => {
    store.read.mockResolvedValue(mergeEmailPrefs(defaultEmailPrefs(), { kinds: { weekly_summary: false } }));
    render(<EmailSettings email="sam@example.com" isCoach={false} />);
    expect(await screen.findByRole("switch", { name: /Weekly summary/ })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: /Coach comments/ })).toBeChecked();
  });

  it("saves only the switch that changed", async () => {
    render(<EmailSettings email="sam@example.com" isCoach={false} />);
    await userEvent.click(await screen.findByRole("switch", { name: /Weekly summary/ }));
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(store.save).toHaveBeenCalledWith({ kinds: { weekly_summary: false } });
    expect(screen.getByRole("switch", { name: /Weekly summary/ })).not.toBeChecked();
  });

  it("master off sends only the master switch, and disables the rest without changing them", async () => {
    render(<EmailSettings email="sam@example.com" isCoach={false} />);
    await userEvent.click(await screen.findByRole("switch", { name: /Email notifications/ }));
    expect(store.save).toHaveBeenCalledWith({ on: false });
    const comment = screen.getByRole("switch", { name: /Coach comments/ });
    expect(comment).toBeDisabled();
    expect(comment).toBeChecked();
    // And back on restores the earlier choices.
    await userEvent.click(screen.getByRole("switch", { name: /Email notifications/ }));
    expect(store.save).toHaveBeenLastCalledWith({ on: true });
    expect(screen.getByRole("switch", { name: /Coach comments/ })).toBeEnabled();
  });

  it("puts a switch back and says so when saving fails", async () => {
    store.save.mockRejectedValue(new Error("503"));
    render(<EmailSettings email="sam@example.com" isCoach={false} />);
    const weekly = await screen.findByRole("switch", { name: /Weekly summary/ });
    await userEvent.click(weekly);
    expect(await screen.findByRole("status")).toHaveTextContent(/Couldn.t save that/);
    await waitFor(() => expect(weekly).toBeChecked());
  });

  it("says it could not load, and shows no switch that would pretend to work", async () => {
    store.read.mockRejectedValue(new Error("500"));
    render(<EmailSettings email="sam@example.com" isCoach={false} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn.t load your email settings/);
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("is the target of the footer link in every email: the section has the id email", async () => {
    const { container } = render(<EmailSettings email="sam@example.com" isCoach={false} />);
    await screen.findByRole("switch", { name: /Email notifications/ });
    expect(container.querySelector("section#email")).not.toBeNull();
  });

  it("reads the stored state exactly once on mount", async () => {
    render(<EmailSettings email="sam@example.com" isCoach />);
    await screen.findByRole("switch", { name: /Email notifications/ });
    expect(store.read).toHaveBeenCalledTimes(1);
  });
});

