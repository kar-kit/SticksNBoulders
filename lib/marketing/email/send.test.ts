import { RESEND_ENDPOINT, SEND_TIMEOUT_MS, createResendMailer, type OutgoingEmail } from "./send";

const MAIL: OutgoingEmail = {
  from: "Sticks N Boulders <hello@mail.example.co.uk>",
  to: "coach@example.com",
  subject: "Subject",
  html: "<p>Hi</p>",
  text: "Hi",
  replyTo: "joey@example.com",
  headers: { "List-Unsubscribe": "<mailto:joey@example.com>" },
  idempotencyKey: "ea-reply-ea_abc-1",
};

function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond();
  };
  return { calls, fetchImpl };
}

describe("createResendMailer", () => {
  it("posts one JSON request to Resend with the key, an idempotency key and no tracking fields", async () => {
    const { calls, fetchImpl } = fakeFetch(() => new Response(JSON.stringify({ id: "msg_1" }), { status: 200 }));
    const result = await createResendMailer({ apiKey: "re_test", fetchImpl })(MAIL);

    expect(result).toEqual({ ok: true, id: "msg_1" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(RESEND_ENDPOINT);
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer re_test");
    expect(headers["Idempotency-Key"]).toBe("ea-reply-ea_abc-1");
    expect(headers["User-Agent"]).toMatch(/^snb-early-access/);
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toEqual({
      from: MAIL.from,
      to: ["coach@example.com"],
      subject: "Subject",
      html: "<p>Hi</p>",
      text: "Hi",
      reply_to: "joey@example.com",
      headers: { "List-Unsubscribe": "<mailto:joey@example.com>" },
    });
    expect(Object.keys(body).join()).not.toMatch(/track|open|click|tag/i);
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0].init.redirect).toBe("error");
  });

  it("reports a refusal as a class, and never the provider's message", async () => {
    const { fetchImpl } = fakeFetch(
      () => new Response(JSON.stringify({ message: "The to address coach@example.com is invalid" }), { status: 422 }),
    );
    const result = await createResendMailer({ apiKey: "k", fetchImpl })(MAIL);
    expect(result).toEqual({ ok: false, error: "http-422" });
    expect(JSON.stringify(result)).not.toContain("coach@example.com");
  });

  it("adds the provider's error NAME as detail, so a reused idempotency key can be told from a concurrent request", async () => {
    const body = JSON.stringify({ name: "invalid_idempotent_request", message: "Same key, different payload for coach@example.com", statusCode: 409 });
    const { fetchImpl } = fakeFetch(() => new Response(body, { status: 409 }));
    const result = await createResendMailer({ apiKey: "re_test", fetchImpl })(MAIL);
    expect(result).toEqual({ ok: false, error: "http-409", detail: "invalid_idempotent_request" });
    expect(JSON.stringify(result)).not.toContain("coach@example.com");
  });

  it("drops a detail that is not a short lowercase name, and survives an unreadable error body", async () => {
    for (const text of [JSON.stringify({ name: "Contains Spaces And coach@example.com" }), JSON.stringify({ name: 42 }), "<html>bad gateway</html>", ""]) {
      const { fetchImpl } = fakeFetch(() => new Response(text, { status: 502 }));
      expect(await createResendMailer({ apiKey: "re_test", fetchImpl })(MAIL)).toEqual({ ok: false, error: "http-502" });
    }
  });

  it("reports a time-out and a network failure as classes", async () => {
    const timeout = createResendMailer({
      apiKey: "k",
      fetchImpl: async () => {
        throw Object.assign(new Error("took too long for coach@example.com"), { name: "TimeoutError" });
      },
    });
    expect(await timeout(MAIL)).toEqual({ ok: false, error: "timeout" });
    const down = createResendMailer({
      apiKey: "k",
      fetchImpl: async () => {
        throw new Error("ECONNRESET coach@example.com");
      },
    });
    expect(await down(MAIL)).toEqual({ ok: false, error: "network" });
  });

  it("counts an accepted send with an unreadable body as sent", async () => {
    const { fetchImpl } = fakeFetch(() => new Response("not json", { status: 200 }));
    expect(await createResendMailer({ apiKey: "k", fetchImpl })(MAIL)).toEqual({ ok: true, id: null });
  });

  it("refuses a line break in any header value before anything is sent", async () => {
    const { calls, fetchImpl } = fakeFetch(() => new Response("{}", { status: 200 }));
    const mailer = createResendMailer({ apiKey: "k", fetchImpl });
    for (const bad of [
      { ...MAIL, subject: "Hi\r\nBcc: x@y.co" },
      { ...MAIL, from: "A <a@b.co>\nBcc: x@y.co" },
      { ...MAIL, replyTo: "a@b.co\r\nX: y" },
      { ...MAIL, headers: { "X-A": "b\r\nX-C: d" } },
      { ...MAIL, idempotencyKey: "a\nb" },
    ]) {
      expect(await mailer(bad)).toEqual({ ok: false, error: "bad-header" });
    }
    expect(calls).toEqual([]);
  });

  it("has a time limit short enough for a request to wait on", () => {
    expect(SEND_TIMEOUT_MS).toBeLessThanOrEqual(8000);
  });
});
