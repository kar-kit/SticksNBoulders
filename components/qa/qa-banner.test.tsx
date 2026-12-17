import { render, screen } from "@testing-library/react";
import { QaBanner } from "./qa-banner";

describe("QaBanner", () => {
  it("names the build by its short sha", () => {
    render(<QaBanner buildId="723b0af0e62e" />);
    expect(screen.getByRole("status")).toHaveTextContent("QA build 723b0af");
  });

  it("says unversioned when the build has no id", () => {
    render(<QaBanner buildId={undefined} />);
    expect(screen.getByRole("status")).toHaveTextContent("QA build unversioned");
  });

  it("takes no clicks and no layout space", () => {
    render(<QaBanner buildId="723b0af0e62e" />);
    const banner = screen.getByRole("status");
    expect(banner).toHaveClass("pointer-events-none", "fixed");
  });
});
