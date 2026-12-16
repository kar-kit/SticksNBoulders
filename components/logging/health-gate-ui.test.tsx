import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HEALTH_GATE_COPY, HEALTH_VIDEO_OFF_LINE, HEALTH_VIDEO_OFF_MORE } from "@/lib/legal/health-gate-copy";

/**
 * What an athlete sees on each of the three features when health information
 * is off, and that nothing changes when it is on or the flag is off. The hook
 * is faked here; its own behaviour is health-gate-client.test.tsx.
 */

const ui = vi.hoisted(() => ({ current: { status: "open" } as { status: string; reason?: string } }));
vi.mock("@/lib/legal/health-gate-client", () => ({
  useHealthConsent: () => ui.current,
  isClosed: (u: { status: string }) => u.status === "closed",
}));
vi.mock("@/lib/video/upload", () => ({ attachClipToSet: vi.fn(async () => ({ ok: true })) }));

// The components fold the flag when they load, so it is set before they do.
vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
const { SetNoteField } = await import("./set-note-field");
const { AttachVideo } = await import("./attach-video");
const { ReplyBox } = await import("@/components/feedback/feedback-card");
const { SessionFieldsForm } = await import("@/app/(athlete)/history/[sessionId]/session-fields");

afterEach(cleanup);

describe("notes", () => {
  it("open: the note field is the field it always was", () => {
    ui.current = { status: "open" };
    render(<SetNoteField value="" onChange={() => {}} setLabel="Set 1" />);
    expect(screen.getByRole("textbox", { name: "Note on Set 1" })).toBeInTheDocument();
    expect(document.querySelector("[data-health-gate]")).toBeNull();
  });

  it.each(["withdrawn", "never", "outdated"] as const)("closed (%s): no field, and the reason in plain words", (reason) => {
    ui.current = { status: "closed", reason };
    render(<SetNoteField value="" onChange={() => {}} setLabel="Set 1" />);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(HEALTH_GATE_COPY.notes[reason]);
  });

  it("closed: the session notes field is replaced too, and saving the name sends the notes back unchanged", async () => {
    ui.current = { status: "closed", reason: "withdrawn" };
    const onSave = vi.fn();
    render(<SessionFieldsForm name="Heavy" notes="kept" fallbackTitle="Today" onSave={onSave} onCancel={() => {}} />);
    expect(screen.queryByPlaceholderText("How it went")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(HEALTH_GATE_COPY.notes.withdrawn);
    screen.getByRole("button", { name: "Save" }).click();
    expect(onSave).toHaveBeenCalledWith({ name: "Heavy", notes: "kept" });
  });
});

describe("video", () => {
  it("open: the camera is the camera it always was", () => {
    ui.current = { status: "open" };
    render(<AttachVideo setId="s1" athleteId="a1" />);
    expect(screen.getByRole("button", { name: "Add video" })).toBeEnabled();
  });

  it("closed: the button is disabled and says why, and the coach's ask is not shown as a popup", () => {
    ui.current = { status: "closed", reason: "withdrawn" };
    render(<AttachVideo setId="s1" athleteId="a1" ask="prompt" nudge />);
    expect(screen.getByRole("button", { name: HEALTH_GATE_COPY.videoOff })).toBeDisabled();
    // One short line, not the paragraph; the paragraph is one tap away.
    expect(screen.getByRole("status")).toHaveTextContent(HEALTH_VIDEO_OFF_LINE.withdrawn);
    expect(screen.getByRole("status")).not.toHaveTextContent(HEALTH_GATE_COPY.video.withdrawn);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closed with a clip this camera started: the held line says it sends when video is back on", async () => {
    ui.current = { status: "closed", reason: "withdrawn" };
    let finish: (result: { ok: false; reason: "pending"; message: string }) => void = () => {};
    const { attachClipToSet } = await import("@/lib/video/upload");
    vi.mocked(attachClipToSet).mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve as typeof finish)),
    );
    const { container } = render(<AttachVideo setId="s1" athleteId="a1" />);
    // The button is disabled while video is off, so the pick comes from the input.
    const input = container.querySelector("input[type=file]") as HTMLInputElement;
    await userEvent.setup().upload(input, new File(["x"], "squat.mp4", { type: "video/mp4" }));
    expect(await screen.findByText("1 clip waiting. It sends when you turn health information back on in Me.")).toBeInTheDocument();
    expect(screen.getByText(HEALTH_VIDEO_OFF_LINE.withdrawn)).toBeInTheDocument();
    finish({ ok: false, reason: "pending", message: "kept" });
  });

  it.each(["withdrawn", "never", "outdated"] as const)(
    "closed (%s): the full wording stays reachable behind the disclosure",
    (reason) => {
      ui.current = { status: "closed", reason };
      render(<AttachVideo setId="s1" athleteId="a1" />);
      const more = screen.getByText(HEALTH_VIDEO_OFF_MORE);
      expect(more.closest("details")).toHaveTextContent(HEALTH_GATE_COPY.video[reason]);
      expect(more.closest("details")).not.toHaveAttribute("open");
    },
  );
});


describe("the athlete's replies on a clip", () => {
  it("open: the reply box is the box it always was", () => {
    ui.current = { status: "open" };
    render(<ReplyBox label="Squat" onSend={async () => true} />);
    expect(screen.getByRole("textbox", { name: "Reply about Squat" })).toBeInTheDocument();
    expect(document.querySelector("[data-health-gate]")).toBeNull();
  });

  it.each(["withdrawn", "never", "outdated"] as const)("closed (%s): no box, and the reason in plain words", (reason) => {
    ui.current = { status: "closed", reason };
    render(<ReplyBox label="Squat" onSend={async () => true} />);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(HEALTH_GATE_COPY.replies[reason]);
  });
});

describe("with the flag unset (production) the same screens never show the closed state", () => {
  it("whatever the hook says", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "");
    const off = await import("./set-note-field");
    const camera = await import("./attach-video");
    const replies = await import("@/components/feedback/feedback-card");
    ui.current = { status: "closed", reason: "withdrawn" };
    render(<off.SetNoteField value="" onChange={() => {}} setLabel="Set 1" />);
    expect(screen.getByRole("textbox", { name: "Note on Set 1" })).toBeInTheDocument();
    cleanup();
    render(<camera.AttachVideo setId="s1" athleteId="a1" />);
    expect(screen.getByRole("button", { name: "Add video" })).toBeEnabled();
    cleanup();
    render(<replies.ReplyBox label="Squat" onSend={async () => true} />);
    expect(screen.getByRole("textbox", { name: "Reply about Squat" })).toBeInTheDocument();
    expect(document.querySelector("[data-health-gate]")).toBeNull();
  });
});
