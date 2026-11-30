import { ACCESS_BODY_LENGTH, ACCESS_KEYSPACE, ACCESS_PREFIX, generateAccessCode, isAccessCode, normaliseAccessCode } from "./access-code";
import { CODE_ALPHABET, normaliseInviteCode } from "@/lib/coach/invite-code";

/** Cycles a fixed byte pattern, so a generated code is checkable by hand. */
const bytesOf = (...values: number[]) => {
  let at = 0;
  return (length: number) =>
    Uint8Array.from({ length }, () => {
      const value = values[at % values.length];
      at += 1;
      return value;
    });
};

describe("generating an access code", () => {
  it("prefixes it with EA- and follows it with eight characters", () => {
    const code = generateAccessCode();
    expect(code).toMatch(/^EA-[A-Z0-9]{8}$/);
    expect(code).toHaveLength(ACCESS_PREFIX.length + ACCESS_BODY_LENGTH);
  });

  it("uses no character anyone confuses for another", () => {
    const bodies = Array.from({ length: 300 }, () => generateAccessCode().slice(ACCESS_PREFIX.length));
    expect(bodies.join("")).not.toMatch(/[ILOU01]/);
  });

  it("draws from the invite code's alphabet, because it is the same one", () => {
    // Shared, not copied: the only way a fix to the alphabet reaches both.
    const body = generateAccessCode().slice(ACCESS_PREFIX.length);
    for (const character of body) expect(CODE_ALPHABET).toContain(character);
  });

  it("maps bytes through the alphabet, and drops the biased ones as invite codes do", () => {
    expect(generateAccessCode(bytesOf(0))).toBe("EA-22222222");
    expect(generateAccessCode(bytesOf(0, 1, 2, 3, 4, 5, 6, 7))).toBe("EA-23456789");
    // 240..255 would wrap onto the first sixteen characters more often. The
    // first byte contributes nothing and the second supplies the character.
    expect(generateAccessCode(bytesOf(250, 5))).toBe("EA-77777777");
  });

  it("is drawn fresh each time, not fixed", () => {
    const codes = new Set(Array.from({ length: 5 }, () => generateAccessCode()));
    expect(codes.size).toBeGreaterThan(1);
  });

  it("has the keyspace the rate limit is argued against", () => {
    expect(ACCESS_KEYSPACE).toBe(30 ** 8);
  });
});

describe("reading an access code somebody typed", () => {
  it.each([
    ["EA-4F7K2X9M", "the code exactly as shown"],
    ["ea-4f7k2x9m", "lower case"],
    ["ea 4f7k2x9m", "a space where the hyphen goes"],
    ["EA4F7K2X9M", "no separator"],
    ["  EA-4F7K 2X9M  ", "spaces inside and around"],
    ["4F7K2X9M", "no prefix at all"],
    ["ea.4f7k.2x9m", "other punctuation"],
  ])("treats %j (%s) as EA-4F7K2X9M", (typed) => {
    expect(normaliseAccessCode(typed)).toBe("EA-4F7K2X9M");
  });

  it("keeps a body that happens to start with the prefix letters", () => {
    // E and A are in the alphabet, so EA-EA234567 is a code the generator can
    // produce, and a bare "EA234567" must not lose its first two characters.
    expect(normaliseAccessCode("EA-EA234567")).toBe("EA-EA234567");
    expect(normaliseAccessCode("EA234567")).toBe("EA-EA234567");
  });

  it.each([
    ["", "empty"],
    ["EA-", "prefix only"],
    ["EA-4F7K2X9", "one character short"],
    ["EA-4F7K2X9MM", "one character long"],
    ["EA-4F7K2X0M", "a zero, which the alphabet excludes"],
    ["EA-4F7K2XIM", "an I"],
    ["EA-4F7K2XUM", "a U"],
    ["EA-4F7K2X9!", "a symbol that strips away and leaves it short"],
  ])("refuses %j (%s)", (typed) => {
    expect(normaliseAccessCode(typed)).toBeNull();
  });

  it("refuses something that is not a string rather than throwing", () => {
    expect(normaliseAccessCode(undefined as unknown as string)).toBeNull();
    expect(normaliseAccessCode(null as unknown as string)).toBeNull();
    expect(normaliseAccessCode(12345678 as unknown as string)).toBeNull();
  });

  it("is idempotent, so a code can be normalised on blur and again on submit", () => {
    const once = normaliseAccessCode("ea 4f7k2x9m")!;
    expect(normaliseAccessCode(once)).toBe(once);
    expect(isAccessCode(once)).toBe(true);
    expect(isAccessCode("ea 4f7k2x9m")).toBe(false);
  });

  it("does not let an access code into the invite box", () => {
    // A ten-character stripped body is not a five-character one, whatever the prefix.
    expect(normaliseInviteCode(generateAccessCode())).toBeNull();
  });

  it("reads a pasted invite code as a bare body that simply does not exist", () => {
    // "SNB-4F7K2" strips to eight alphabet characters, which is the shape of a
    // bare access code body. That is an inherent ambiguity of forgiving the
    // missing prefix, and a harmless one: the result is a well-formed code
    // nobody was ever issued, which the claim refuses like any other unknown.
    expect(normaliseAccessCode("SNB-4F7K2")).toBe("EA-SNB4F7K2");
  });
});
