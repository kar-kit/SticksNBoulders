// @vitest-environment node
import { createHmac } from "node:crypto";
import {
  MAX_TOKEN_LENGTH,
  UNSUBSCRIBE_KEYS_ENV,
  UNSUBSCRIBE_TTL_MS,
  parseUnsubscribeKeys,
  signUnsubscribeToken,
  unsubscribeKeysFromEnv,
  unsubscribeUrl,
  verifyUnsubscribeToken,
  type UnsubscribeKey,
} from "./unsubscribe-token";
import { PREF_KINDS } from "./prefs";

// Test secrets only. They are made up here, are not used anywhere else and sign nothing real.
const SECRET_A = "a".repeat(40);
const SECRET_B = "b".repeat(40);
const KEYS: UnsubscribeKey[] = [{ kid: "2", secret: SECRET_B }, { kid: "1", secret: SECRET_A }];
const NOW = new Date("2026-12-11T12:00:00Z");
const USER = "athlete_sam";

const sign = (over: Partial<Parameters<typeof signUnsubscribeToken>[0]> = {}) =>
  signUnsubscribeToken({ keys: KEYS, userId: USER, target: "weekly_summary", now: NOW, ...over });

/** A token signed by hand with an arbitrary payload, to test what the verifier does with a payload it should not trust. */
function forge(payload: object, secret = SECRET_B): string {
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const s = createHmac("sha256", secret).update(`snb-unsub-v1.${p}`).digest().toString("base64url");
  return `${p}.${s}`;
}
const claims = (token: string) => JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
const repack = (token: string, patch: object) => `${Buffer.from(JSON.stringify({ ...claims(token), ...patch })).toString("base64url")}.${token.split(".")[1]}`;

describe("parsing the key list", () => {
  it("reads kid:secret pairs in order, first signs", () => {
    expect(parseUnsubscribeKeys(`2:${SECRET_B},1:${SECRET_A}`)).toEqual(KEYS);
  });

  it("treats missing, empty and blank as no keys", () => {
    for (const raw of [undefined, null, "", "   "]) expect(parseUnsubscribeKeys(raw)).toEqual([]);
  });

  it("refuses a short secret, a bad id, a missing colon and a duplicate id, and never echoes the secret", () => {
    const bad = ["1:short", `bad id:${SECRET_A}`, `:${SECRET_A}`, SECRET_A, `1:${SECRET_A},1:${SECRET_B}`, `1:${"x".repeat(20)} ${"y".repeat(20)}`];
    for (const raw of bad) {
      let message = "";
      try {
        parseUnsubscribeKeys(raw);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, raw).toContain(UNSUBSCRIBE_KEYS_ENV);
      expect(message).not.toContain(SECRET_A);
      expect(message).not.toContain(SECRET_B);
    }
  });

  it("reads the list from the environment by name", () => {
    expect(unsubscribeKeysFromEnv({ [UNSUBSCRIBE_KEYS_ENV]: `7:${SECRET_A}` })).toEqual([{ kid: "7", secret: SECRET_A }]);
    expect(unsubscribeKeysFromEnv({})).toEqual([]);
  });
});

describe("signing and verifying", () => {
  it("round-trips the user, the target and the key id", () => {
    expect(verifyUnsubscribeToken(KEYS, sign(), NOW)).toEqual({ ok: true, userId: USER, target: "weekly_summary", kid: "2" });
  });

  it("signs every kind and the master switch", () => {
    for (const target of [...PREF_KINDS, "all"] as const) {
      expect(verifyUnsubscribeToken(KEYS, sign({ target }), NOW)).toMatchObject({ ok: true, target });
    }
  });

  it("is deterministic for the same inputs and different for a different target or user", () => {
    expect(sign()).toBe(sign());
    expect(sign({ target: "comment" })).not.toBe(sign());
    expect(sign({ userId: "athlete_alex" })).not.toBe(sign());
  });

  it("refuses to sign with no keys, a bad user id or an unknown target", () => {
    expect(() => signUnsubscribeToken({ keys: [], userId: USER, target: "all", now: NOW })).toThrow(UNSUBSCRIBE_KEYS_ENV);
    expect(() => sign({ userId: "a b" })).toThrow();
    expect(() => sign({ userId: "" })).toThrow();
    expect(() => sign({ target: "everything" as never })).toThrow();
  });

  it("is URL safe and well inside the length cap", () => {
    const token = sign({ userId: "u".repeat(36) });
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(token.length).toBeLessThan(MAX_TOKEN_LENGTH);
  });
});

describe("tamper", () => {
  it("rejects a changed user, target or expiry because the signature no longer matches", () => {
    const token = sign();
    for (const patch of [{ u: "athlete_alex" }, { t: "all" }, { e: claims(token).e + 10 }]) {
      expect(verifyUnsubscribeToken(KEYS, repack(token, patch), NOW), JSON.stringify(patch)).toEqual({ ok: false, reason: "bad-signature" });
    }
  });

  it("rejects a flipped signature, a truncated signature and a swapped payload", () => {
    const token = sign();
    const [payload, signature] = token.split(".");
    const flipped = `${payload}.${signature.slice(0, -1)}${signature.endsWith("A") ? "B" : "A"}`;
    expect(verifyUnsubscribeToken(KEYS, flipped, NOW)).toEqual({ ok: false, reason: "bad-signature" });
    expect(verifyUnsubscribeToken(KEYS, `${payload}.${signature.slice(0, 10)}`, NOW)).toEqual({ ok: false, reason: "bad-signature" });
    expect(verifyUnsubscribeToken(KEYS, `${sign({ userId: "athlete_alex" }).split(".")[0]}.${signature}`, NOW)).toEqual({ ok: false, reason: "bad-signature" });
  });

  it("rejects a token signed with another secret, even under a key id we hold", () => {
    expect(verifyUnsubscribeToken(KEYS, forge({ v: 1, u: USER, t: "all", k: "2", e: 4_000_000_000 }, "c".repeat(40)), NOW)).toEqual({ ok: false, reason: "bad-signature" });
  });

  it("checks the signature before it believes the payload, so a forged expiry in the past reads as a bad signature, not expired", () => {
    const token = repack(sign(), { e: 1 });
    expect(verifyUnsubscribeToken(KEYS, token, NOW)).toEqual({ ok: false, reason: "bad-signature" });
  });

  it("rejects a correctly signed payload that names a target or user it should not", () => {
    const base = { v: 1, u: USER, t: "weekly_summary", k: "2", e: 4_000_000_000 };
    for (const bad of [{ t: "marketing" }, { t: 5 }, { u: "a b" }, { u: "" }, { u: "x".repeat(80) }, { e: "soon" }, { v: 2 }]) {
      expect(verifyUnsubscribeToken(KEYS, forge({ ...base, ...bad }), NOW), JSON.stringify(bad)).toMatchObject({ ok: false });
    }
  });

  it("rejects non-strings, empty, oversized and shapeless input without throwing", () => {
    for (const token of [undefined, null, 5, {}, [], "", "x".repeat(MAX_TOKEN_LENGTH + 1), "nodot", "a.b.c", "a b.c", "...", "%%%.%%%", `${Buffer.from("[]").toString("base64url")}.AAAA`, `${Buffer.from("null").toString("base64url")}.AAAA`, `${Buffer.from("not json").toString("base64url")}.AAAA`]) {
      expect(verifyUnsubscribeToken(KEYS, token, NOW), String(token)).toMatchObject({ ok: false });
    }
  });
});

describe("wrong kind", () => {
  it("binds one target: a token for the weekly summary names the weekly summary and nothing else", () => {
    const verdict = verifyUnsubscribeToken(KEYS, sign({ target: "weekly_summary" }), NOW);
    expect(verdict).toMatchObject({ ok: true, target: "weekly_summary" });
    // Swapping the target for another kind breaks the signature (see tamper), so the caller can trust `target` as given.
    expect(verifyUnsubscribeToken(KEYS, repack(sign({ target: "weekly_summary" }), { t: "comment" }), NOW)).toEqual({ ok: false, reason: "bad-signature" });
  });
});

describe("expiry", () => {
  it("is valid up to the expiry second and refused from it", () => {
    const token = sign({ ttlMs: 60_000 });
    expect(verifyUnsubscribeToken(KEYS, token, new Date(NOW.getTime() + 59_999))).toMatchObject({ ok: true });
    expect(verifyUnsubscribeToken(KEYS, token, new Date(NOW.getTime() + 60_000))).toEqual({ ok: false, reason: "expired" });
    expect(verifyUnsubscribeToken(KEYS, token, new Date(NOW.getTime() + 86_400_000))).toEqual({ ok: false, reason: "expired" });
  });

  it("lasts a year by default", () => {
    const token = sign();
    expect(UNSUBSCRIBE_TTL_MS).toBe(365 * 86_400_000);
    expect(verifyUnsubscribeToken(KEYS, token, new Date(NOW.getTime() + UNSUBSCRIBE_TTL_MS - 2000))).toMatchObject({ ok: true });
    expect(verifyUnsubscribeToken(KEYS, token, new Date(NOW.getTime() + UNSUBSCRIBE_TTL_MS + 2000))).toMatchObject({ ok: false, reason: "expired" });
  });
});

describe("replay", () => {
  it("verifies the same way every time, so the route has to make the write idempotent (it does: app/unsubscribe/route.test.ts)", () => {
    const token = sign();
    const first = verifyUnsubscribeToken(KEYS, token, NOW);
    for (let i = 0; i < 3; i += 1) expect(verifyUnsubscribeToken(KEYS, token, NOW)).toEqual(first);
  });
});

describe("rotation by key id", () => {
  it("signs with the first key and verifies with any, so an older token survives a rotation", () => {
    const old = signUnsubscribeToken({ keys: [{ kid: "1", secret: SECRET_A }], userId: USER, target: "all", now: NOW });
    expect(claims(old).k).toBe("1");
    expect(claims(sign()).k).toBe("2");
    expect(verifyUnsubscribeToken(KEYS, old, NOW)).toMatchObject({ ok: true, kid: "1" });
  });

  it("refuses a token whose key id is no longer configured, which is how a leaked secret is killed", () => {
    const old = signUnsubscribeToken({ keys: [{ kid: "1", secret: SECRET_A }], userId: USER, target: "all", now: NOW });
    expect(verifyUnsubscribeToken([{ kid: "2", secret: SECRET_B }], old, NOW)).toEqual({ ok: false, reason: "unknown-key" });
  });

  it("refuses everything when no key is configured", () => {
    expect(verifyUnsubscribeToken([], sign(), NOW)).toEqual({ ok: false, reason: "no-keys" });
  });
});

describe("the address", () => {
  it("is the site's own /unsubscribe with the token as the only query part", () => {
    const token = sign();
    expect(unsubscribeUrl("https://www.sticksnboulders.co.uk", token)).toBe(`https://www.sticksnboulders.co.uk/unsubscribe?t=${token}`);
    expect(unsubscribeUrl("https://www.sticksnboulders.co.uk/", token)).toBe(`https://www.sticksnboulders.co.uk/unsubscribe?t=${token}`);
  });
});
