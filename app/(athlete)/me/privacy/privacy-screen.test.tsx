import { cleanup, render, screen } from "@testing-library/react";
import { CONTACT_EMAIL } from "@/lib/marketing/config";
import { PrivacyScreen } from "./privacy-screen";

vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({
    state: { status: "signed-in", user: { id: "u1", name: "Joey", email: "joey@example.com" } },
  }),
}));
vi.mock("@/components/export/export-log", () => ({
  ExportLog: ({ labelled }: { labelled?: boolean }) => <p>{`export:labelled=${labelled}`}</p>,
}));

afterEach(cleanup);

describe("Me, Privacy and data", () => {
  it("offers the export without a second DATA heading, and Email support at the address used elsewhere", () => {
    render(<PrivacyScreen />);
    expect(screen.getByRole("heading", { level: 1, name: "Privacy and data" })).toBeInTheDocument();
    expect(screen.getByText("export:labelled=false")).toBeInTheDocument();
    const support = screen.getByRole("link", { name: /Email support/ });
    expect(support.getAttribute("href")).toMatch(new RegExp(`^mailto:${CONTACT_EMAIL.replace(".", "\\.")}`));
  });

  it("has no Guides row, because there is no guides route", () => {
    render(<PrivacyScreen />);
    expect(screen.queryByRole("link", { name: /Guides/ })).toBeNull();
  });

  it("does not load the consent block with the consent flow off", () => {
    render(<PrivacyScreen />);
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
