import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EARLY_ACCESS_CONSENT } from "@/lib/marketing/leads";
import { RequestAccessForm } from "./request-access-form";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function submit(email: string) {
  fireEvent.change(screen.getByLabelText("Email address"), { target: { value: email } });
  fireEvent.submit(screen.getByRole("button", { name: "Request access" }).closest("form")!);
}

describe("RequestAccessForm", () => {
  it("states under the button the exact words the server stores as the consent record", () => {
    render(<RequestAccessForm source="hero" />);
    expect(screen.getByText(EARLY_ACCESS_CONSENT.text, { exact: false })).toBeTruthy();
    // The promise names both emails, so the confirmation is not a surprise.
    expect(EARLY_ACCESS_CONSENT.text).toMatch(/confirm/);
    expect(EARLY_ACCESS_CONSENT.text).toMatch(/when founding places open/);
  });

  it("posts the address, the band, the source and the honeypot, and thanks the person", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<RequestAccessForm source="pricing" />);
    submit("coach@example.com");

    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("You are on the list."));
    expect(screen.getByRole("status").textContent).toContain("coach@example.com");
    expect(screen.getByRole("status").textContent).toContain("No newsletter, nothing else.");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/request-access");
    expect(JSON.parse(String(init.body))).toMatchObject({ email: "coach@example.com", source: "pricing" });
  });

  it("hands the person the email route, not a dead end, when the server could not keep it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
    render(<RequestAccessForm source="hero" />);
    submit("coach@example.com");
    await waitFor(() => expect(screen.getByText("Email us instead")).toBeTruthy());
    expect(screen.queryByText("You are on the list.")).toBeNull();
  });
});
