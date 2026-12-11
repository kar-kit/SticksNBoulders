import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PhotoSettings } from "./photo-settings";

vi.mock("@/lib/profile/avatar-store", () => ({
  AvatarUnavailable: class extends Error {},
  replaceMyAvatar: vi.fn(),
  removeMyAvatar: vi.fn(),
}));
const cache = vi.hoisted(() => ({ file: null as string | null }));
vi.mock("@/lib/profile/avatar-cache", () => ({
  useAvatarFile: () => cache.file,
  useAvatarUrl: () => null,
}));

beforeEach(() => {
  cache.file = null;
});
afterEach(cleanup);

describe("the photo, on Me (hero)", () => {
  it("is a large round picture that is itself the photo button, over the name and email", () => {
    render(<PhotoSettings variant="hero" userId="u1" name="Joey Pang" email="joey@example.com" />);
    const button = screen.getByRole("button", { name: "Add a photo" });
    expect(button).toHaveClass("rounded-full");
    expect(button.firstElementChild).toHaveClass("size-24", "overflow-hidden", "rounded-full");
    expect(screen.getByText("Joey Pang")).toBeInTheDocument();
    expect(screen.getByText("joey@example.com")).toBeInTheDocument();
  });

  it("opens the file chooser from the picture, and has no separate Photo row", async () => {
    const { container } = render(<PhotoSettings variant="hero" userId="u1" name="Joey Pang" />);
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const open = vi.spyOn(input, "click");
    await userEvent.click(screen.getByRole("button", { name: "Add a photo" }));
    expect(open).toHaveBeenCalled();
    expect(input).toHaveAttribute("accept", "image/*");
    expect(screen.queryByText("Photo")).toBeNull();
  });

  it("says Change photo and offers Remove photo once there is one", () => {
    cache.file = "file-1";
    render(<PhotoSettings variant="hero" userId="u1" name="Joey Pang" />);
    expect(screen.getByRole("button", { name: "Change photo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove photo" })).toBeInTheDocument();
  });
});

describe("the photo, on the welcome screen (row, unchanged)", () => {
  it("keeps the small picture with Add photo beside it", () => {
    render(<PhotoSettings userId="u1" name="Joey Pang" />);
    expect(screen.getByRole("button", { name: "Add photo" })).toBeInTheDocument();
    expect(screen.getByText("Photo")).toBeInTheDocument();
  });
});
