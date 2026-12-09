import { escapeHtml, hasLineBreak, headerValue, plain } from "./escape";

describe("escapeHtml", () => {
  it("escapes the characters that open a tag or leave an attribute", () => {
    expect(escapeHtml(`<img src=x onerror="a('b')">&\``)).toBe(
      "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;&#96;",
    );
  });

  it("drops control characters and line separators", () => {
    expect(escapeHtml("a\u0000b\u0008c\u001fd\u007fe\u2028f\u2029g")).toBe("abcdefg");
  });

  it("leaves ordinary text, tabs and newlines alone", () => {
    expect(escapeHtml("Ruairi, 6 to 15 athletes\tand\nmore")).toBe("Ruairi, 6 to 15 athletes\tand\nmore");
  });
});

describe("plain", () => {
  it("strips control characters and nothing else", () => {
    expect(plain("a<b>&c\u0000\u001b")).toBe("a<b>&c");
  });
});

describe("headerValue", () => {
  it("flattens a value to one line with no brackets, so nothing can start a second header", () => {
    expect(headerValue("Hello\r\nBcc: evil@x.co")).toBe("Hello Bcc: evil@x.co");
    expect(headerValue("<script>x</script>")).toBe("scriptx/script");
    expect(headerValue("a\u2028b")).not.toMatch(/[\r\n\u2028]/);
  });
});

describe("hasLineBreak", () => {
  it("sees every kind of line break", () => {
    for (const bad of ["a\nb", "a\rb", "a\u2028b", "a\u2029b"]) expect(hasLineBreak(bad)).toBe(true);
    expect(hasLineBreak("a b")).toBe(false);
  });
});
