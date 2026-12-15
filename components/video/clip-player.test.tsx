import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ClipPlayer } from "./clip-player";

/**
 * What the player does when its URL stops working.
 *
 * The URL is a five-minute ticket the stream route checks on every Range
 * request, so a coach who stays on a clip -- 0.5x, looping, stepping frames --
 * hits a 404 on the first request after expiry, and the element fires
 * `error`. The parent owns the URL, so this harness plays the parent: it holds
 * `src` and swaps in whatever `mint` returns.
 */

const FIRST = "/api/clip/file-1?t=first";
const DID_NOT_PLAY = "This clip didn't play. Try again.";
const COULD_NOT_LOAD = "Couldn't load this clip. Try again.";
const FORMAT = /format won't play/;
const WITHDRAWN = /withdrawn|uploading from their phone/;

function Player({ mint }: { mint: () => Promise<string | null> }) {
  const [src, setSrc] = useState(FIRST);
  return (
    <ClipPlayer
      src={src}
      clipId="clip-1"
      refreshSrc={async () => {
        const next = await mint();
        if (next) setSrc(next);
        return next !== null;
      }}
    />
  );
}

const videoIn = (container: HTMLElement) => container.querySelector("video") as HTMLVideoElement;

/**
 * jsdom has no media pipeline, so `HTMLMediaElement.error` is always null. A
 * real browser sets it to a MediaError before it fires `error`; this stands
 * one in the same way the tests below stub `currentTime`. `code` is the HTML
 * spec's number: 1 aborted, 2 network, 3 decode, 4 source not supported.
 */
function mediaFailing(element: HTMLVideoElement, code: number): HTMLVideoElement {
  Object.defineProperty(element, "error", { value: { code }, configurable: true });
  return element;
}

beforeEach(() => {
  // jsdom has no media pipeline; play() is only observed, never run.
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a ticket that expires while the clip is open", () => {
  it("asks for a fresh URL and keeps playing, rather than calling the clip broken", async () => {
    const mint = vi.fn(async () => "/api/clip/file-1?t=second");
    const { container } = render(<Player mint={mint} />);

    fireEvent.error(videoIn(container));

    await waitFor(() => expect(videoIn(container)).toHaveAttribute("src", "/api/clip/file-1?t=second"));
    expect(mint).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(DID_NOT_PLAY)).not.toBeInTheDocument();
  });

  it("does not read the first error's code, which an expired ticket makes a 404 and so code 4", async () => {
    const { container } = render(<Player mint={async () => "/api/clip/file-1?t=second"} />);

    fireEvent.error(mediaFailing(videoIn(container), 4));

    await waitFor(() => expect(videoIn(container)).toHaveAttribute("src", "/api/clip/file-1?t=second"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("lands back on the same moment, still playing", async () => {
    const { container } = render(<Player mint={async () => "/api/clip/file-1?t=second"} />);
    const element = videoIn(container);
    // Twelve seconds in and playing when the range request failed.
    Object.defineProperty(element, "currentTime", { value: 12, writable: true, configurable: true });
    Object.defineProperty(element, "paused", { value: false, configurable: true });

    fireEvent.error(element);
    await waitFor(() => expect(element).toHaveAttribute("src", "/api/clip/file-1?t=second"));
    element.currentTime = 0; // What a reload does.
    fireEvent.loadedMetadata(element);

    expect(element.currentTime).toBe(12);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
  });

  /**
   * Retry once, then believe it. A fresh ticket that fails before loading is
   * not expiry, and re-minting in a loop would hammer the route for a clip
   * that will not come.
   */
  it("gives up when the fresh URL fails too, without asking again", async () => {
    const mint = vi.fn(async () => "/api/clip/file-1?t=second");
    const { container } = render(<Player mint={mint} />);

    fireEvent.error(videoIn(container));
    await waitFor(() => expect(videoIn(container)).toHaveAttribute("src", "/api/clip/file-1?t=second"));
    fireEvent.error(videoIn(container));

    expect(await screen.findByText(DID_NOT_PLAY)).toBeInTheDocument();
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it("says the network line, with Retry, when the first error was a network error and no fresh URL can be had", async () => {
    const { container } = render(<Player mint={async () => null} />);
    fireEvent.error(mediaFailing(videoIn(container), 2));
    expect(await screen.findByText(COULD_NOT_LOAD)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("keeps a first code 4 neutral when no fresh URL can be had, because a 404 is code 4 too", async () => {
    const { container } = render(<Player mint={async () => null} />);
    fireEvent.error(mediaFailing(videoIn(container), 4));
    expect(await screen.findByText(DID_NOT_PLAY)).toBeInTheDocument();
    expect(screen.queryByText(FORMAT)).not.toBeInTheDocument();
  });

  it("refreshes again on the next expiry, once the fresh URL has played", async () => {
    const mint = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce("/api/clip/file-1?t=second")
      .mockResolvedValueOnce("/api/clip/file-1?t=third");
    const { container } = render(<Player mint={mint} />);

    fireEvent.error(videoIn(container));
    await waitFor(() => expect(videoIn(container)).toHaveAttribute("src", "/api/clip/file-1?t=second"));
    fireEvent.loadedMetadata(videoIn(container));

    // Another five minutes on the same clip.
    fireEvent.error(videoIn(container));
    await waitFor(() => expect(videoIn(container)).toHaveAttribute("src", "/api/clip/file-1?t=third"));
    expect(screen.queryByText(DID_NOT_PLAY)).not.toBeInTheDocument();
  });

  it("says the neutral line, with Retry, when no fresh URL can be had", async () => {
    const { container } = render(<Player mint={async () => null} />);
    fireEvent.error(videoIn(container));
    expect(await screen.findByText(DID_NOT_PLAY)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});

describe("what a coach is told when the clip gives up (U4)", () => {
  // No refreshSrc, so the first error is the final one and is classified.
  const failWith = async (code: number | null) => {
    const view = render(<ClipPlayer src={FIRST} clipId="c" />);
    fireEvent.error(code === null ? videoIn(view.container) : mediaFailing(videoIn(view.container), code));
    return view;
  };

  it("says the network line, with a Retry, for MEDIA_ERR_NETWORK", async () => {
    await failWith(2);
    expect(await screen.findByText(COULD_NOT_LOAD)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it.each([
    ["aborted", 1],
    ["decode", 3],
    ["source not supported", 4],
    ["an unknown code", 9],
    ["no error object, as in jsdom", null],
  ])("says the neutral line, with a Retry, for %s, and never a cause", async (_name, code) => {
    await failWith(code);
    expect(await screen.findByText(DID_NOT_PLAY)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText(FORMAT)).not.toBeInTheDocument();
    expect(screen.queryByText(WITHDRAWN)).not.toBeInTheDocument();
  });

  it("makes Retry a 44 px target, not the 36 px the other coach controls drop to on desktop", async () => {
    await failWith(2);
    expect(await screen.findByRole("button", { name: "Retry" })).toHaveClass("min-h-11", "min-w-11");
  });

  it("starts the clip again as a new element when Retry is pressed", async () => {
    const { container } = await failWith(2);
    const first = container.querySelector("video");
    expect(first).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));

    const second = videoIn(container);
    expect(second).toHaveAttribute("src", FIRST);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("asks for a fresh ticket on the first error after Retry, because the old one may be what died", async () => {
    const mint = vi.fn(async () => "/api/clip/file-1?t=second");
    const { container } = render(<Player mint={mint} />);
    // Fail for good: a first error that refreshes, then a second that is final.
    fireEvent.error(videoIn(container));
    await waitFor(() => expect(videoIn(container)).toHaveAttribute("src", "/api/clip/file-1?t=second"));
    fireEvent.error(mediaFailing(videoIn(container), 2));
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(mint).toHaveBeenCalledTimes(1);

    fireEvent.error(videoIn(container));

    await waitFor(() => expect(mint).toHaveBeenCalledTimes(2));
  });

  it("gives the failure line no Retry when the parent could not mint a URL and offered none", () => {
    render(<ClipPlayer src={null} clipId="c" unavailable="Nothing to show." />);
    expect(screen.getByText("Nothing to show.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("gives it a Retry that calls the parent when the parent offers one", () => {
    const onRetryUnavailable = vi.fn();
    render(<ClipPlayer src={null} clipId="c" unavailable="Nothing to show." onRetryUnavailable={onRetryUnavailable} />);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetryUnavailable).toHaveBeenCalledTimes(1);
  });
});

describe("shared by both sides (F13)", () => {
  it("takes the athlete's own words whatever the error, with no Retry and no class", async () => {
    for (const code of [2, 4, null]) {
      const athlete = render(<ClipPlayer src={FIRST} clipId="c" failedMessage="Yours would not play." />);
      const element = videoIn(athlete.container);
      fireEvent.error(code === null ? element : mediaFailing(element, code));
      expect(await screen.findByText("Yours would not play.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      athlete.unmount();
    }
  });

  it("carries motion only behind each shell's variant, so neither side's leaks into the other", () => {
    const { container } = render(<ClipPlayer src={FIRST} clipId="c" />);
    const MOTION = /^(animate-|motion-safe:|transition-control$|press$|press-wide$|tap$)/;
    const bare = [...container.querySelectorAll<HTMLElement>("*")].flatMap((el) =>
      (el.getAttribute("class") ?? "").split(/\s+/).filter((token) => MOTION.test(token)),
    );
    expect(bare).toEqual([]);
    const loop = screen.getByRole("button", { name: "Loop" });
    // The coach's press, exactly as before, inside .coach-scale; the athlete's tap inside .athlete-motion.
    expect(loop.className).toContain("coach:press");
    expect(loop.className).toContain("coach:transition-control");
    expect(loop.className).toContain("athlete:tap");
  });
});
