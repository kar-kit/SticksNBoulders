import {
  FORMAT_MESSAGE,
  NETWORK_MESSAGE,
  NEUTRAL_MESSAGE,
  clipFailureView,
  mediaFailureOf,
  type MediaFailure,
} from "./clip-failure";

/**
 * The numbers are the HTML spec's MediaError constants, written out because
 * jsdom has no `MediaError` global to read them from and neither does SSR.
 */
describe("mediaFailureOf", () => {
  const cases: [string, { code?: unknown } | null | undefined, MediaFailure][] = [
    ["1 MEDIA_ERR_ABORTED", { code: 1 }, "other"],
    ["2 MEDIA_ERR_NETWORK", { code: 2 }, "network"],
    ["3 MEDIA_ERR_DECODE", { code: 3 }, "other"],
    ["4 MEDIA_ERR_SRC_NOT_SUPPORTED", { code: 4 }, "unsupported"],
    ["0, which no browser sends", { code: 0 }, "other"],
    ["5, a code from the future", { code: 5 }, "other"],
    ["a code that is not a number", { code: "2" }, "other"],
    ["a null code", { code: null }, "other"],
    ["an error with no code", {}, "other"],
    ["a null error, which is all jsdom ever has", null, "other"],
    ["a missing error", undefined, "other"],
  ];

  it.each(cases)("%s", (_name, error, expected) => {
    expect(mediaFailureOf(error)).toBe(expected);
  });
});

describe("clipFailureView", () => {
  it("says the network line, with Retry, for a network failure", () => {
    expect(clipFailureView("network")).toEqual({ message: NETWORK_MESSAGE, retry: true });
    expect(NETWORK_MESSAGE).toBe("Couldn't load this clip. Try again.");
  });

  it("says the neutral line, with Retry, for anything it cannot classify", () => {
    expect(clipFailureView("other")).toEqual({ message: NEUTRAL_MESSAGE, retry: true });
  });

  it("does not blame the format on code 4 alone, because a 404 is code 4 too", () => {
    expect(clipFailureView("unsupported")).toEqual({ message: NEUTRAL_MESSAGE, retry: true });
    expect(clipFailureView("unsupported", false)).toEqual({ message: NEUTRAL_MESSAGE, retry: true });
  });

  it("blames the format only when the caller has proved it, and then offers no Retry", () => {
    expect(clipFailureView("unsupported", true)).toEqual({ message: FORMAT_MESSAGE, retry: false });
    expect(FORMAT_MESSAGE).toBe("This clip's format won't play in this browser.");
  });

  it("never lets a proven format flag turn a network failure into a format failure", () => {
    expect(clipFailureView("network", true)).toEqual({ message: NETWORK_MESSAGE, retry: true });
    expect(clipFailureView("other", true)).toEqual({ message: NEUTRAL_MESSAGE, retry: true });
  });

  it("names no cause in any line a coach can see", () => {
    for (const failure of ["network", "unsupported", "other"] as const) {
      const { message } = clipFailureView(failure);
      expect(message).not.toMatch(/athlete|withdr|access|upload|phone|consent|permission|[\u2013\u2014]/i);
    }
  });
});
