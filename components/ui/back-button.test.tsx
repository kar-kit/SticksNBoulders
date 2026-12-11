import { render, screen } from "@testing-library/react";
import { BackButton } from "./back-button";

describe("the shared back button", () => {
  it("is a labelled link to Me by default, 44px square", () => {
    render(<BackButton />);
    const link = screen.getByRole("link", { name: "Back to Me" });
    expect(link).toHaveAttribute("href", "/me");
    expect(link).toHaveClass("size-11");
  });

  it("takes another destination and label", () => {
    render(<BackButton href="/today" label="Back to Home" />);
    expect(screen.getByRole("link", { name: "Back to Home" })).toHaveAttribute("href", "/today");
  });

  it("has a visible focus ring and the athlete press state", () => {
    render(<BackButton />);
    const link = screen.getByRole("link");
    expect(link.className).toContain("focus-visible:outline-2");
    expect(link.className).toContain("athlete:tap");
  });
});
